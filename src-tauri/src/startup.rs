mod upgrade;

use std::{io::Write, path::Path};

use serde::Serialize;
use tauri::{AppHandle, Manager, State};
use tokio::sync::Mutex;

use crate::{
    application::FinanceService,
    application_updates::SoftwareUpdateService,
    infrastructure::{StoreError, open_database},
};

/// Only allowlisted metadata belongs in diagnostics. Never serialize source
/// errors: SQLite, filesystem and signature errors can include user paths/data.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct SafeDiagnostic {
    pub id: String,
    pub occurred_at: String,
    pub stage: String,
    pub error_code: String,
    pub app_version: String,
    pub platform: String,
    pub architecture: String,
    pub supported_schema: i64,
}

impl SafeDiagnostic {
    pub(crate) fn new(stage: &str, code: &str, version: &str) -> Self {
        Self {
            id: uuid::Uuid::new_v4().to_string(),
            occurred_at: chrono::Utc::now().to_rfc3339(),
            stage: stage.to_owned(),
            error_code: code.to_owned(),
            app_version: version.to_owned(),
            platform: std::env::consts::OS.to_owned(),
            architecture: std::env::consts::ARCH.to_owned(),
            supported_schema: crate::infrastructure::latest_schema_version(),
        }
    }
}

/// Keep only the latest diagnostic; atomic replacement avoids partial writes
/// and following an existing destination symlink. This never touches the DB.
pub(crate) fn persist_diagnostic(directory: &Path, diagnostic: &SafeDiagnostic) -> bool {
    let save = || -> Result<(), Box<dyn std::error::Error>> {
        let mut file = tempfile::NamedTempFile::new_in(directory)?;
        serde_json::to_writer_pretty(&mut file, diagnostic)?;
        file.write_all(b"\n")?;
        file.as_file().sync_all()?;
        file.persist(directory.join("aplena-diagnostic.json"))?;
        Ok(())
    };
    save().is_ok()
}

#[derive(Debug, Clone, Serialize, Default)]
pub struct NativeStartupStatus {
    pub ready: bool,
    pub diagnostic: Option<SafeDiagnostic>,
    pub diagnostic_saved: bool,
    // For the local recovery screen only; never include this in diagnostics.
    pub data_location: Option<String>,
    pub required_version: Option<String>,
}

#[derive(Default)]
pub struct NativeStartupService {
    status: Mutex<NativeStartupStatus>,
}

fn database_failure_code(error: &StoreError) -> &'static str {
    match error {
        StoreError::FutureSchema => "DATABASE_SCHEMA_TOO_NEW",
        StoreError::Migration(_) => "DATABASE_MIGRATION_FAILED",
        StoreError::StoragePermissions(_) => "DATABASE_STORAGE_PERMISSIONS_FAILED",
        _ => "DATABASE_OPEN_FAILED",
    }
}

#[derive(Debug)]
struct StartupFailure {
    stage: &'static str,
    code: &'static str,
    required_version: Option<String>,
}

impl StartupFailure {
    fn new(stage: &'static str, code: &'static str) -> Self {
        Self {
            stage,
            code,
            required_version: None,
        }
    }

    fn storage() -> Self {
        Self::new("data_directory", "DATABASE_STORAGE_PERMISSIONS_FAILED")
    }

    fn database(error: StoreError) -> Self {
        Self::new("database_open", database_failure_code(&error))
    }
}

async fn prepare_services(
    directory: &Path,
    version: &semver::Version,
    tags: &str,
) -> Result<(FinanceService, SoftwareUpdateService), StartupFailure> {
    std::fs::create_dir_all(directory).map_err(|_| StartupFailure::storage())?;
    let database = directory.join("aplena.sqlite3");
    let marker = upgrade::preflight(&database, version, tags).await?;
    let store = open_database(&database)
        .await
        .map_err(StartupFailure::database)?;
    let updates = SoftwareUpdateService::new(store.clone());
    let finance = FinanceService::new(store).map_err(|_| {
        StartupFailure::new(
            "financial_service",
            "FINANCIAL_SERVICE_INITIALIZATION_FAILED",
        )
    })?;
    if let Some(marker) = marker {
        marker
            .save(directory)
            .map_err(|_| StartupFailure::storage())?;
    }
    finance.initialize_on_startup().await;
    Ok((finance, updates))
}

pub(crate) async fn initialize(app: &AppHandle) -> NativeStartupStatus {
    let service = app.state::<NativeStartupService>();
    // Hold the gate through initialization so double clicks cannot register
    // competing stores, run migrations twice, or replace an active service.
    let mut status = service.status.lock().await;
    if status.ready {
        return status.clone();
    }
    let directory = crate::app_data_dir(app).ok();
    let result = match &directory {
        Some(directory) => {
            prepare_services(
                directory,
                &app.package_info().version,
                option_env!("APLENA_RELEASE_TAGS").unwrap_or_default(),
            )
            .await
        }
        None => Err(StartupFailure::new(
            "data_directory",
            "STARTUP_DATA_LOCATION_INVALID",
        )),
    };
    match result {
        Ok((finance, updates)) => {
            app.manage(finance);
            app.manage(updates);
            *status = NativeStartupStatus {
                ready: true,
                ..NativeStartupStatus::default()
            };
            let app = app.clone();
            tauri::async_runtime::spawn_blocking(move || {
                crate::application_updates::cleanup_stale_update_backups(&app);
            });
        }
        Err(StartupFailure {
            stage,
            code,
            required_version,
        }) => {
            let diagnostic =
                SafeDiagnostic::new(stage, code, &app.package_info().version.to_string());
            let diagnostic_saved = directory
                .as_ref()
                .is_some_and(|directory| persist_diagnostic(directory, &diagnostic));
            *status = NativeStartupStatus {
                ready: false,
                diagnostic: Some(diagnostic),
                diagnostic_saved,
                data_location: directory.map(|directory| directory.display().to_string()),
                required_version,
            };
        }
    }
    status.clone()
}

#[tauri::command]
pub async fn get_native_startup_status(
    service: State<'_, NativeStartupService>,
) -> Result<NativeStartupStatus, String> {
    Ok(service.status.lock().await.clone())
}

#[tauri::command]
pub async fn retry_native_startup(app: AppHandle) -> Result<NativeStartupStatus, String> {
    Ok(initialize(&app).await)
}

/// The webview cannot supply the destination or launch an arbitrary application.
#[tauri::command]
pub async fn open_required_release(service: State<'_, NativeStartupService>) -> Result<(), String> {
    let version = service
        .status
        .lock()
        .await
        .required_version
        .clone()
        .ok_or_else(|| "NO_REQUIRED_RELEASE".to_owned())?;
    #[cfg(target_os = "macos")]
    if std::process::Command::new("/usr/bin/open")
        .arg(format!(
            "https://github.com/Morton-Li/Aplena/releases/tag/v{version}"
        ))
        .status()
        .is_ok_and(|status| status.success())
    {
        return Ok(());
    }
    #[cfg(not(target_os = "macos"))]
    let _ = version;
    Err("RELEASE_PAGE_UNAVAILABLE".to_owned())
}

#[tauri::command]
pub async fn exit_after_startup_failure(app: AppHandle) -> Result<(), String> {
    // Release the gate before requesting process exit. If a retry won the
    // race and opened the ledger, the failed-startup action must not close it.
    let ready = {
        let service = app.state::<NativeStartupService>();
        let status = service.status.lock().await;
        status.ready
    };
    if ready {
        return Err("STARTUP_ALREADY_READY".to_owned());
    }
    app.exit(0);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use sqlx::Connection;

    #[tokio::test]
    async fn incompatible_database_is_preserved_and_failure_can_be_retried() {
        let fixture = tempfile::tempdir().unwrap();
        let path = fixture.path().join("aplena.sqlite3");
        let store = open_database(&path).await.unwrap();
        let latest = crate::infrastructure::latest_schema_version();
        sqlx::query("INSERT INTO _sqlx_migrations (version,description,installed_on,success,checksum,execution_time) VALUES (?, 'future', CURRENT_TIMESTAMP, 1, X'00', 0)")
            .bind(latest + 1).execute(store.pool()).await.unwrap();
        store.close().await;
        let current = semver::Version::new(1, 3, 1);
        let failed = prepare_services(fixture.path(), &current, "").await;
        assert!(matches!(
            failed,
            Err(StartupFailure {
                stage: "database_open",
                code: "DATABASE_SCHEMA_TOO_NEW",
                ..
            })
        ));
        // A retry still refuses the same DB; it neither resets nor downgrades it.
        assert!(
            prepare_services(fixture.path(), &current, "")
                .await
                .is_err()
        );
        let mut connection =
            sqlx::SqliteConnection::connect(&format!("sqlite://{}", path.display()))
                .await
                .unwrap();
        let version: i64 = sqlx::query_scalar("SELECT MAX(version) FROM _sqlx_migrations")
            .fetch_one(&mut connection)
            .await
            .unwrap();
        assert_eq!(version, latest + 1);
    }

    #[tokio::test]
    async fn retry_can_open_database_after_location_is_repaired() {
        let fixture = tempfile::tempdir().unwrap();
        let location = fixture.path().join("data");
        std::fs::write(&location, b"blocking file").unwrap();
        let current = semver::Version::new(1, 3, 1);
        assert!(prepare_services(&location, &current, "").await.is_err());
        std::fs::remove_file(&location).unwrap();
        assert!(prepare_services(&location, &current, "").await.is_ok());
    }

    #[test]
    fn diagnostic_contains_only_safe_metadata_and_replaces_previous_record() {
        let fixture = tempfile::tempdir().unwrap();
        let first = SafeDiagnostic::new("database_open", "DATABASE_OPEN_FAILED", "1.2.3");
        assert!(persist_diagnostic(fixture.path(), &first));
        let next = SafeDiagnostic::new("update_install", "UPDATE_STORAGE_UNAVAILABLE", "1.2.3");
        assert!(persist_diagnostic(fixture.path(), &next));
        let content =
            std::fs::read_to_string(fixture.path().join("aplena-diagnostic.json")).unwrap();
        assert_eq!(
            serde_json::from_str::<serde_json::Value>(&content).unwrap(),
            serde_json::to_value(&next).unwrap()
        );
        assert!(!content.contains(fixture.path().to_str().unwrap()));
        assert!(!content.contains(&first.id));
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(
                std::fs::metadata(fixture.path().join("aplena-diagnostic.json"))
                    .unwrap()
                    .permissions()
                    .mode()
                    & 0o777,
                0o600
            );
        }
    }
}
