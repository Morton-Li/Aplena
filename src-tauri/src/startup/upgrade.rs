use std::{io, path::Path};

use semver::Version;
use serde::{Deserialize, Serialize};

use super::StartupFailure;
use crate::{
    infrastructure::{inspect_ledger, latest_schema_version},
    release_path::{PathError, Releases},
};

const MARKER: &str = "aplena-opened-version.json";

#[derive(Deserialize, Serialize, PartialEq)]
pub(super) struct OpenedVersion {
    version: String,
    schema: i64,
}

// Releases before version tracking can only be distinguished by their
// verified migration history. Select the last release sharing that schema,
// otherwise launching that release would never clear the upgrade prompt.
fn legacy_version(schema: i64) -> Option<Version> {
    let (minor, patch) = match schema {
        1 => (0, 0),
        2 => (1, 1),
        3 => (1, 2),
        4 => (1, 3),
        5 => (2, 1),
        6 => (2, 2),
        7 | 8 => (2, 3),
        9 => (2, 4),
        10 => (2, 7),
        11 => (3, 0),
        _ => return None,
    };
    Some(Version::new(1, minor, patch))
}

pub(super) async fn preflight(
    database: &Path,
    installed: &Version,
    tags: &str,
) -> Result<Option<OpenedVersion>, StartupFailure> {
    let schema = inspect_ledger(database)
        .await
        .map_err(StartupFailure::database)?;
    // Local development and smoke builds do not represent a shipped release.
    if installed.major == 0 {
        return Ok(None);
    }
    let marker = OpenedVersion {
        version: installed.to_string(),
        schema: latest_schema_version(),
    };
    let Some(schema) = schema else {
        return Ok(Some(marker));
    };
    let invalid = || StartupFailure::new("upgrade_check", "STARTUP_VERSION_UNKNOWN");
    let previous = match std::fs::read(database.with_file_name(MARKER)) {
        Ok(bytes) => {
            let last: OpenedVersion = serde_json::from_slice(&bytes).map_err(|_| invalid())?;
            if last.schema == schema {
                if last == marker {
                    return Ok(None);
                }
                Version::parse(&last.version).map_err(|_| invalid())?
            } else {
                // A restored ledger may not belong to this sidecar.
                legacy_version(schema).ok_or_else(invalid)?
            }
        }
        Err(error) if error.kind() == io::ErrorKind::NotFound => {
            legacy_version(schema).ok_or_else(invalid)?
        }
        Err(_) => return Err(StartupFailure::storage()),
    };
    let releases = Releases::from_tags(tags);
    match releases.required_before(&previous, installed) {
        Ok(None) => Ok(Some(marker)),
        Ok(Some(required)) => Err(StartupFailure {
            stage: "upgrade_check",
            code: "STARTUP_INTERMEDIATE_VERSION_REQUIRED",
            required_version: Some(required.to_string()),
        }),
        Err(PathError::Downgrade) => Err(StartupFailure::new(
            "upgrade_check",
            "STARTUP_VERSION_TOO_OLD",
        )),
        Err(PathError::MissingSeries) => Err(invalid()),
    }
}

impl OpenedVersion {
    pub(super) fn save(&self, directory: &Path) -> io::Result<()> {
        let mut file = tempfile::NamedTempFile::new_in(directory)?;
        serde_json::to_writer(&mut file, self)?;
        file.as_file().sync_all()?;
        file.persist(directory.join(MARKER))?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::startup::prepare_services;
    use sqlx::{Connection, SqliteConnection, sqlite::SqliteConnectOptions};

    const TAGS: &str = "v1.0.0,v1.1.3,v1.2.7,v1.3.0,v1.3.1,v1.3.4,v1.4.0,v1.4.2";

    async fn database_at(path: &Path, version: i64) -> SqliteConnection {
        let mut db = SqliteConnection::connect_with(
            &SqliteConnectOptions::new()
                .filename(path)
                .create_if_missing(true),
        )
        .await
        .unwrap();
        sqlx::migrate!("./migrations")
            .run_to(version, &mut db)
            .await
            .unwrap();
        db
    }

    #[tokio::test]
    async fn blocked_old_ledger_stays_byte_identical_then_opens_after_the_required_release() {
        let fixture = tempfile::tempdir().unwrap();
        let directory = fixture.path();
        let path = directory.join("aplena.sqlite3");
        let mut db = database_at(&path, 5).await;
        sqlx::raw_sql(include_str!(
            "../../tests/fixtures/schema5_budget_specials.sql"
        ))
        .execute(&mut db)
        .await
        .unwrap();
        db.close().await.unwrap();
        let before = std::fs::read(&path).unwrap();
        let installed = Version::new(1, 3, 1);
        for _ in 0..2 {
            let failed = prepare_services(directory, &installed, TAGS)
                .await
                .err()
                .unwrap();
            assert_eq!(failed.code, "STARTUP_INTERMEDIATE_VERSION_REQUIRED");
            assert_eq!(failed.required_version.as_deref(), Some("1.2.7"));
            assert!(!directory.join(MARKER).exists());
            assert_eq!(std::fs::read(&path).unwrap(), before);
            assert_eq!(inspect_ledger(&path).await.unwrap(), Some(5));
        }

        // The historical 1.2.7 app applies through schema 10 and writes no sidecar.
        database_at(&path, 10).await.close().await.unwrap();
        prepare_services(directory, &installed, TAGS).await.unwrap();
        assert_eq!(inspect_ledger(&path).await.unwrap(), Some(11));
        let mut db = SqliteConnection::connect_with(
            &SqliteConnectOptions::new().filename(&path).read_only(true),
        )
        .await
        .unwrap();
        let amounts: Vec<i64> =
            sqlx::query_scalar("SELECT amount_scaled FROM actual_entries ORDER BY id")
                .fetch_all(&mut db)
                .await
                .unwrap();
        assert_eq!(amounts, vec![9008, 800, 1500]);
    }

    #[tokio::test]
    async fn same_schema_different_patches_are_distinguished_without_contacting_github() {
        let fixture = tempfile::tempdir().unwrap();
        let directory = fixture.path();
        let path = directory.join("aplena.sqlite3");
        let marker = directory.join(MARKER);
        let first = Version::new(1, 3, 1);
        let tip = Version::new(1, 3, 4);
        let next = Version::new(1, 4, 0);
        prepare_services(directory, &first, "").await.unwrap();
        let bytes = std::fs::read(&marker).unwrap();
        let failed = prepare_services(directory, &next, TAGS)
            .await
            .err()
            .unwrap();
        assert_eq!(failed.required_version.as_deref(), Some("1.3.4"));
        assert_eq!(std::fs::read(&marker).unwrap(), bytes);
        assert_eq!(inspect_ledger(&path).await.unwrap(), Some(11));
        prepare_services(directory, &tip, "").await.unwrap();
        prepare_services(directory, &next, TAGS).await.unwrap();
        prepare_services(directory, &next, "").await.unwrap();
        assert_eq!(
            prepare_services(directory, &first, TAGS)
                .await
                .err()
                .unwrap()
                .code,
            "STARTUP_VERSION_TOO_OLD"
        );
        std::fs::write(&marker, b"damaged").unwrap();
        assert_eq!(
            prepare_services(directory, &next, TAGS)
                .await
                .err()
                .unwrap()
                .code,
            "STARTUP_VERSION_UNKNOWN"
        );
    }

    #[tokio::test]
    async fn untracked_ledgers_use_the_verified_historical_prefix() {
        for (schema, required) in [
            (1, "1.1.3"),
            (2, "1.1.3"),
            (3, "1.1.3"),
            (4, "1.2.7"),
            (9, "1.2.7"),
            (10, "1.3.4"),
            (11, "1.3.4"),
        ] {
            let fixture = tempfile::tempdir().unwrap();
            let path = fixture.path().join("aplena.sqlite3");
            database_at(&path, schema).await.close().await.unwrap();
            let error = preflight(&path, &Version::new(1, 4, 0), TAGS)
                .await
                .err()
                .unwrap();
            assert_eq!(error.required_version.as_deref(), Some(required));
            assert_eq!(inspect_ledger(&path).await.unwrap(), Some(schema));
        }
    }

    #[tokio::test]
    async fn incomplete_or_dirty_history_never_offers_an_older_installer() {
        for statement in [
            "DELETE FROM _sqlx_migrations WHERE version=2",
            "UPDATE _sqlx_migrations SET checksum=X'00' WHERE version=1",
            "UPDATE _sqlx_migrations SET success=0 WHERE version=5",
            "DROP TABLE _sqlx_migrations",
        ] {
            let fixture = tempfile::tempdir().unwrap();
            let path = fixture.path().join("aplena.sqlite3");
            let mut db = database_at(&path, 5).await;
            sqlx::query(statement).execute(&mut db).await.unwrap();
            db.close().await.unwrap();
            let before = std::fs::read(&path).unwrap();
            let error = preflight(&path, &Version::new(1, 4, 1), TAGS)
                .await
                .err()
                .unwrap();
            assert_eq!(error.code, "DATABASE_MIGRATION_FAILED");
            assert!(error.required_version.is_none());
            assert_eq!(std::fs::read(&path).unwrap(), before);
        }
    }
}
