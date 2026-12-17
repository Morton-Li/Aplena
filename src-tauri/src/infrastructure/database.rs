use std::{
    ffi::OsString,
    path::{Path, PathBuf},
    str::FromStr,
    time::Duration,
};

use sqlx::{
    Connection, SqliteConnection,
    migrate::{MigrateError, Migrator},
    sqlite::{SqliteConnectOptions, SqliteJournalMode, SqlitePoolOptions, SqliteSynchronous},
};

use super::{Store, StoreError};

static MIGRATOR: Migrator = sqlx::migrate!("./migrations");

pub(crate) fn latest_schema_version() -> i64 {
    MIGRATOR
        .iter()
        .map(|migration| migration.version)
        .max()
        .unwrap_or(0)
}

/// Inspect the original ledger before opening a writable pool. In particular,
/// never let a missing migration table turn an existing ledger into a new one.
pub(crate) async fn inspect_ledger(path: &Path) -> Result<Option<i64>, StoreError> {
    if !path.try_exists().map_err(StoreError::StoragePermissions)? {
        return Ok(None);
    }
    let options = SqliteConnectOptions::new()
        .filename(path)
        .read_only(true)
        .create_if_missing(false);
    let mut connection = SqliteConnection::connect_with(&options).await?;
    let has_history: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE type='table' AND name='_sqlx_migrations')",
    )
    .fetch_one(&mut connection)
    .await?;
    let history: Vec<(i64, i64, Vec<u8>)> = if has_history {
        sqlx::query_as("SELECT version, success, checksum FROM _sqlx_migrations ORDER BY version")
            .fetch_all(&mut connection)
            .await?
    } else {
        Vec::new()
    };
    let Some((version, _, _)) = history.last() else {
        let populated: bool = sqlx::query_scalar(
            "SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%' AND name != '_sqlx_migrations')",
        ).fetch_one(&mut connection).await?;
        return if populated {
            Err(MigrateError::VersionMissing(1).into())
        } else {
            Ok(None)
        };
    };
    if *version > latest_schema_version() {
        return Err(StoreError::FutureSchema);
    }
    let mut expected = MIGRATOR.iter();
    for (number, success, checksum) in &history {
        if *success != 1 {
            return Err(MigrateError::Dirty(*number).into());
        }
        let migration = expected
            .next()
            .ok_or(MigrateError::VersionMissing(*number))?;
        if *number != migration.version || checksum.as_slice() != migration.checksum.as_ref() {
            return Err(MigrateError::VersionMismatch(*number).into());
        }
    }
    Ok(Some(*version))
}

pub async fn open_database(path: &Path) -> Result<Store, StoreError> {
    let pool = open_pool(path, true).await?;
    let applied_version = applied_schema_version(&pool).await?;
    let latest_version = latest_schema_version();
    if applied_version > latest_version {
        pool.close().await;
        return Err(StoreError::FutureSchema);
    }

    if let Err(error) = MIGRATOR.run(&pool).await {
        pool.close().await;
        return Err(StoreError::Migration(error));
    }
    Ok(Store::new(pool))
}

async fn applied_schema_version(pool: &sqlx::SqlitePool) -> Result<i64, StoreError> {
    let migration_table_exists: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM sqlite_schema WHERE type = 'table' AND name = '_sqlx_migrations'",
    )
    .fetch_one(pool)
    .await?;
    if migration_table_exists == 0 {
        return Ok(0);
    }
    Ok(sqlx::query_scalar::<_, Option<i64>>(
        "SELECT MAX(version) FROM _sqlx_migrations WHERE success = 1",
    )
    .fetch_one(pool)
    .await?
    .unwrap_or(0))
}

async fn open_pool(path: &Path, create_if_missing: bool) -> Result<sqlx::SqlitePool, StoreError> {
    if let Some(parent) = path.parent() {
        set_private_directory_permissions(parent).map_err(StoreError::StoragePermissions)?;
    }
    let options = SqliteConnectOptions::from_str(&format!("sqlite://{}", path.display()))?
        .create_if_missing(create_if_missing)
        .foreign_keys(true)
        .journal_mode(SqliteJournalMode::Wal)
        .synchronous(SqliteSynchronous::Normal)
        .busy_timeout(Duration::from_secs(5));
    let pool = SqlitePoolOptions::new()
        .max_connections(5)
        .connect_with(options)
        .await?;
    set_private_database_permissions(path).map_err(StoreError::StoragePermissions)?;
    Ok(pool)
}

#[cfg(test)]
pub async fn open_memory_database() -> Result<Store, StoreError> {
    let options = SqliteConnectOptions::from_str("sqlite::memory:")?
        .foreign_keys(true)
        .busy_timeout(Duration::from_secs(5));
    let pool: sqlx::SqlitePool = SqlitePoolOptions::new()
        .max_connections(1)
        .connect_with(options)
        .await?;
    MIGRATOR.run(&pool).await?;
    Ok(Store::new(pool))
}

#[cfg(unix)]
fn set_private_directory_permissions(path: &Path) -> std::io::Result<()> {
    use std::os::unix::fs::PermissionsExt;
    std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o700))
}

#[cfg(not(unix))]
fn set_private_directory_permissions(_path: &Path) -> std::io::Result<()> {
    Ok(())
}

#[cfg(unix)]
fn set_private_database_permissions(path: &Path) -> std::io::Result<()> {
    use std::os::unix::fs::PermissionsExt;

    for candidate in [
        path.to_path_buf(),
        sqlite_sidecar_path(path, "-wal"),
        sqlite_sidecar_path(path, "-shm"),
    ] {
        if candidate.try_exists()? {
            std::fs::set_permissions(candidate, std::fs::Permissions::from_mode(0o600))?;
        }
    }
    Ok(())
}

#[cfg(not(unix))]
fn set_private_database_permissions(_path: &Path) -> std::io::Result<()> {
    Ok(())
}

fn sqlite_sidecar_path(path: &Path, suffix: &str) -> PathBuf {
    let mut value = OsString::from(path.as_os_str());
    value.push(suffix);
    value.into()
}

#[cfg(all(test, unix))]
mod tests {
    use super::{open_database, sqlite_sidecar_path};
    use std::os::unix::fs::PermissionsExt;

    #[tokio::test]
    async fn database_and_wal_sidecars_are_private() {
        let fixture = tempfile::tempdir().expect("fixture");
        let database = fixture.path().join("aplena.sqlite3");
        let store = open_database(&database).await.expect("database");

        for path in [
            database.clone(),
            sqlite_sidecar_path(&database, "-wal"),
            sqlite_sidecar_path(&database, "-shm"),
        ] {
            let mode = std::fs::metadata(path)
                .expect("database file")
                .permissions()
                .mode();
            assert_eq!(mode & 0o777, 0o600);
        }

        store.close().await;
    }
}
