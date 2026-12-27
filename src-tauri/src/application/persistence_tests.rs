use chrono::{Datelike, Local};
use pfcm_domain::{
    Amount, CalendarDate, Category, CurrencyCode, PlanItem, RecognitionMode, Settings, YearMonth,
};
use sqlx::{
    Row,
    sqlite::{SqliteConnectOptions, SqlitePoolOptions},
};
use std::str::FromStr;
use uuid::Uuid;

use crate::infrastructure::{StoreError, open_database, open_memory_database};

use super::{
    automatic::AutomaticPolicyInputDto,
    dto::{
        ActualEntryInputDto, DeleteManualMonthlyItemInputDto, ExchangeRateUpsertDto,
        InitializeMonthInputDto, ManualMonthlyItemInputDto, PlanItemInputDto, RateOverrideDto,
        ReferenceRateImportDto, ReferenceRateObservationDto, SettingsInputDto,
    },
    service::FinanceService,
};

async fn test_service() -> FinanceService {
    let service = FinanceService::new(open_memory_database().await.unwrap()).unwrap();
    service
        .save_settings(SettingsInputDto {
            base_currency: "CNY".to_owned(),
            auto_update_exchange_rates: false,
        })
        .await
        .unwrap();
    service
}

fn current_month() -> YearMonth {
    let now = Local::now();
    YearMonth::new(now.year(), u8::try_from(now.month()).unwrap()).unwrap()
}

#[allow(clippy::too_many_arguments)]
fn plan(
    name: &str,
    category: &str,
    amount: &str,
    currency: &str,
    period_months: u32,
    mode: &str,
    start: YearMonth,
    end: Option<YearMonth>,
) -> PlanItemInputDto {
    PlanItemInputDto {
        id: None,
        name: name.to_owned(),
        category: category.to_owned(),
        planned_amount: amount.to_owned(),
        currency: currency.to_owned(),
        period_months,
        start_date: format!("{start}-01"),
        end_date: end.map(|month| format!("{month}-01")),
        recognition_mode: mode.to_owned(),
        note: None,
    }
}

fn init(month: YearMonth) -> InitializeMonthInputDto {
    InitializeMonthInputDto {
        month: month.to_string(),
        confirmed: true,
        rate_overrides: Vec::new(),
    }
}

#[derive(Debug, PartialEq, Eq)]
struct SchemaSnapshot {
    objects: Vec<(String, String, String, String)>,
    tables: Vec<String>,
    columns: Vec<String>,
    foreign_keys: Vec<String>,
    indexes: Vec<String>,
    index_columns: Vec<String>,
}

async fn schema_snapshot(pool: &sqlx::SqlitePool) -> SchemaSnapshot {
    let objects = sqlx::query(
        "SELECT type, name, tbl_name, sql FROM sqlite_schema \
         WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%' AND name != '_sqlx_migrations' \
         ORDER BY type, name",
    )
    .fetch_all(pool)
    .await
    .unwrap()
    .into_iter()
    .map(|row| {
        let sql: String = row.get("sql");
        (
            row.get("type"),
            row.get("name"),
            row.get("tbl_name"),
            sql.chars()
                .filter(|character| !character.is_whitespace())
                .collect(),
        )
    })
    .collect();

    async fn text_rows(pool: &sqlx::SqlitePool, query: &'static str) -> Vec<String> {
        sqlx::query_scalar(query).fetch_all(pool).await.unwrap()
    }

    let tables = text_rows(
        pool,
        "SELECT name || '|' || strict || '|' || wr FROM pragma_table_list \
         WHERE schema = 'main' AND name NOT LIKE 'sqlite_%' AND name != '_sqlx_migrations' \
         ORDER BY name",
    )
    .await;
    let columns = text_rows(
        pool,
        "SELECT m.name || '|' || p.cid || '|' || p.name || '|' || p.type || '|' || \
         p.[notnull] || '|' || COALESCE(p.dflt_value, '<NULL>') || '|' || p.pk || '|' || p.hidden \
         FROM sqlite_schema AS m, pragma_table_xinfo(m.name) AS p \
         WHERE m.type = 'table' AND m.name NOT LIKE 'sqlite_%' AND m.name != '_sqlx_migrations' \
         ORDER BY m.name, p.cid",
    )
    .await;
    let foreign_keys = text_rows(
        pool,
        "SELECT m.name || '|' || f.id || '|' || f.seq || '|' || f.[table] || '|' || \
         f.[from] || '|' || f.[to] || '|' || f.on_update || '|' || f.on_delete || '|' || f.match \
         FROM sqlite_schema AS m, pragma_foreign_key_list(m.name) AS f \
         WHERE m.type = 'table' AND m.name NOT LIKE 'sqlite_%' AND m.name != '_sqlx_migrations' \
         ORDER BY m.name, f.id, f.seq",
    )
    .await;
    let indexes = text_rows(
        pool,
        "SELECT m.name || '|' || i.name || '|' || i.[unique] || '|' || i.origin || '|' || \
         i.partial FROM sqlite_schema AS m, pragma_index_list(m.name) AS i \
         WHERE m.type = 'table' AND m.name NOT LIKE 'sqlite_%' AND m.name != '_sqlx_migrations' \
         ORDER BY m.name, i.name",
    )
    .await;
    let index_columns = text_rows(
        pool,
        "SELECT m.name || '|' || i.name || '|' || x.seqno || '|' || x.cid || '|' || \
         COALESCE(x.name, '<NULL>') || '|' || x.[desc] || '|' || x.coll || '|' || x.[key] \
         FROM sqlite_schema AS m, pragma_index_list(m.name) AS i, pragma_index_xinfo(i.name) AS x \
         WHERE m.type = 'table' AND m.name NOT LIKE 'sqlite_%' AND m.name != '_sqlx_migrations' \
         ORDER BY m.name, i.name, x.seqno",
    )
    .await;

    SchemaSnapshot {
        objects,
        tables,
        columns,
        foreign_keys,
        indexes,
        index_columns,
    }
}

#[tokio::test]
async fn migration_creates_only_strict_core_tables_constraints_and_indexes() {
    let store = open_memory_database().await.unwrap();
    let foreign_keys: i64 = sqlx::query_scalar("PRAGMA foreign_keys")
        .fetch_one(store.pool())
        .await
        .unwrap();
    assert_eq!(foreign_keys, 1);

    let migration_history: Vec<(i64, String, i64)> = sqlx::query_as(
        "SELECT version, description, success FROM _sqlx_migrations ORDER BY version",
    )
    .fetch_all(store.pool())
    .await
    .unwrap();
    assert_eq!(
        migration_history,
        vec![
            (1, "initial release".to_owned(), 1),
            (2, "remove monthly item status".to_owned(), 1),
            (3, "remove next month goal".to_owned(), 1),
            (4, "add automatic rate refresh".to_owned(), 1),
            (5, "add software update preferences".to_owned(), 1),
            (6, "budget specials".to_owned(), 1),
            (7, "loans".to_owned(), 1),
            (8, "loan advances".to_owned(), 1),
            (9, "exchange rate derivations".to_owned(), 1),
            (10, "loan interest".to_owned(), 1),
            (11, "loan balances".to_owned(), 1),
        ]
    );

    let tables = sqlx::query("PRAGMA table_list")
        .fetch_all(store.pool())
        .await
        .unwrap();
    let business_tables = tables
        .iter()
        .filter_map(|row| {
            let name: String = row.try_get("name").ok()?;
            matches!(
                name.as_str(),
                "settings" | "exchange_rates" | "plan_items" | "monthly_items" | "actual_entries"
            )
            .then(|| (name, row.try_get::<i64, _>("strict").unwrap()))
        })
        .collect::<Vec<_>>();
    assert_eq!(business_tables.len(), 5);
    assert!(business_tables.iter().all(|(_, strict)| *strict == 1));
    let update_preferences_strict: i64 = sqlx::query_scalar(
        "SELECT strict FROM pragma_table_list WHERE schema = 'main' \
         AND name = 'software_update_preferences'",
    )
    .fetch_one(store.pool())
    .await
    .unwrap();
    assert_eq!(update_preferences_strict, 1);

    let names: Vec<String> =
        sqlx::query_scalar("SELECT name FROM sqlite_schema WHERE type = 'table' ORDER BY name")
            .fetch_all(store.pool())
            .await
            .unwrap();
    for forbidden in [
        "monthly_reports",
        "dashboard",
        "trends",
        "category_summaries",
        "capacity_results",
    ] {
        assert!(!names.iter().any(|name| name == forbidden));
    }

    let indexes: Vec<String> = sqlx::query_scalar(
        "SELECT name FROM sqlite_schema WHERE type = 'index' AND name LIKE 'idx_%'",
    )
    .fetch_all(store.pool())
    .await
    .unwrap();
    assert!(indexes.contains(&"idx_plan_items_active_dates".to_owned()));
    assert!(indexes.contains(&"idx_monthly_items_month_category_flow".to_owned()));

    let monthly_columns: Vec<String> =
        sqlx::query_scalar("SELECT name FROM pragma_table_info('monthly_items')")
            .fetch_all(store.pool())
            .await
            .unwrap();
    assert!(
        !monthly_columns
            .iter()
            .any(|name| name == "actual_confirmed_at")
    );
    let status_triggers: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM sqlite_schema WHERE type = 'trigger' AND name LIKE 'actual_entry_reopens_%'",
    )
    .fetch_one(store.pool())
    .await
    .unwrap();
    assert_eq!(status_triggers, 0);

    let strict_error = sqlx::query(
        "INSERT INTO exchange_rates (currency_code, rate_scaled, updated_at) \
         VALUES ('USD', 'not-an-integer', '2026-01-01T00:00:00Z')",
    )
    .execute(store.pool())
    .await
    .unwrap_err();
    assert!(strict_error.to_string().contains("INTEGER"));

    let foreign_key_error = sqlx::query(
        "INSERT INTO plan_items (id, name, category, planned_amount_scaled, currency_code, \
         period_months, recognition_mode, start_date, end_date, note, created_at, updated_at) \
         VALUES ('00000000-0000-0000-0000-000000000001', '无汇率项目', 'ESSENTIAL_EXPENSE', \
         10000, 'USD', 1, 'AMORTIZED', '2026-01-01', NULL, NULL, \
         '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')",
    )
    .execute(store.pool())
    .await
    .unwrap_err();
    assert!(foreign_key_error.to_string().contains("FOREIGN KEY"));
}

#[tokio::test]
async fn current_schema_matches_the_frozen_pre_release_schema_after_public_migrations() {
    let baseline = open_memory_database().await.unwrap();
    let options = SqliteConnectOptions::from_str("sqlite::memory:")
        .unwrap()
        .foreign_keys(true);
    let pre_release = SqlitePoolOptions::new()
        .max_connections(1)
        .connect_with(options)
        .await
        .unwrap();
    sqlx::raw_sql(include_str!(
        "../../tests/fixtures/pre_release_final_schema.sql"
    ))
    .execute(&pre_release)
    .await
    .unwrap();
    sqlx::raw_sql(include_str!(
        "../../migrations/0002_remove_monthly_item_status.sql"
    ))
    .execute(&pre_release)
    .await
    .unwrap();
    sqlx::raw_sql(include_str!(
        "../../migrations/0003_remove_next_month_goal.sql"
    ))
    .execute(&pre_release)
    .await
    .unwrap();
    sqlx::raw_sql(include_str!(
        "../../migrations/0004_add_automatic_rate_refresh.sql"
    ))
    .execute(&pre_release)
    .await
    .unwrap();
    sqlx::raw_sql(include_str!(
        "../../migrations/0005_add_software_update_preferences.sql"
    ))
    .execute(&pre_release)
    .await
    .unwrap();
    sqlx::raw_sql(include_str!("../../migrations/0006_budget_specials.sql"))
        .execute(&pre_release)
        .await
        .unwrap();

    sqlx::raw_sql(include_str!("../../migrations/0007_loans.sql"))
        .execute(&pre_release)
        .await
        .unwrap();
    sqlx::raw_sql(include_str!("../../migrations/0008_loan_advances.sql"))
        .execute(&pre_release)
        .await
        .unwrap();
    sqlx::raw_sql(include_str!(
        "../../migrations/0009_exchange_rate_derivations.sql"
    ))
    .execute(&pre_release)
    .await
    .unwrap();

    sqlx::raw_sql(include_str!("../../migrations/0010_loan_interest.sql"))
        .execute(&pre_release)
        .await
        .unwrap();
    sqlx::raw_sql(include_str!("../../migrations/0011_loan_balances.sql"))
        .execute(&pre_release)
        .await
        .unwrap();

    assert_eq!(
        schema_snapshot(baseline.pool()).await,
        schema_snapshot(&pre_release).await
    );
}

#[tokio::test]
async fn automatic_rate_refresh_migration_preserves_existing_settings() {
    let options = SqliteConnectOptions::from_str("sqlite::memory:")
        .unwrap()
        .foreign_keys(true);
    let pool = SqlitePoolOptions::new()
        .max_connections(1)
        .connect_with(options)
        .await
        .unwrap();
    sqlx::raw_sql(include_str!("../../migrations/0001_initial_release.sql"))
        .execute(&pool)
        .await
        .unwrap();
    sqlx::query(
        "INSERT INTO exchange_rates (currency_code, rate_scaled, source, observed_on, updated_at) \
         VALUES ('CNY', 100000000, 'BASE_CURRENCY', '2026-09-01', '2026-09-01T00:00:00Z')",
    )
    .execute(&pool)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO settings (id, base_currency_code, created_at, updated_at) \
         VALUES (1, 'CNY', '2026-09-01T00:00:00Z', '2026-09-01T00:00:00Z')",
    )
    .execute(&pool)
    .await
    .unwrap();
    sqlx::raw_sql(include_str!(
        "../../migrations/0004_add_automatic_rate_refresh.sql"
    ))
    .execute(&pool)
    .await
    .unwrap();

    let stored: (String, i64) = sqlx::query_as(
        "SELECT base_currency_code, auto_update_exchange_rates FROM settings WHERE id = 1",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(stored, ("CNY".to_owned(), 0));
}

#[tokio::test]
async fn software_update_preferences_migration_preserves_financial_settings_and_defaults_enabled() {
    let options = SqliteConnectOptions::from_str("sqlite::memory:")
        .unwrap()
        .foreign_keys(true);
    let pool = SqlitePoolOptions::new()
        .max_connections(1)
        .connect_with(options)
        .await
        .unwrap();
    for migration in [
        include_str!("../../migrations/0001_initial_release.sql"),
        include_str!("../../migrations/0002_remove_monthly_item_status.sql"),
        include_str!("../../migrations/0003_remove_next_month_goal.sql"),
        include_str!("../../migrations/0004_add_automatic_rate_refresh.sql"),
    ] {
        sqlx::raw_sql(migration).execute(&pool).await.unwrap();
    }
    sqlx::query(
        "INSERT INTO exchange_rates (currency_code, rate_scaled, source, observed_on, updated_at) \
         VALUES ('CNY', 100000000, 'BASE_CURRENCY', '2026-09-01', '2026-09-01T00:00:00Z')",
    )
    .execute(&pool)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO settings (id, base_currency_code, auto_update_exchange_rates, created_at, updated_at) \
         VALUES (1, 'CNY', 1, '2026-09-01T00:00:00Z', '2026-09-01T00:00:00Z')",
    )
    .execute(&pool)
    .await
    .unwrap();

    sqlx::raw_sql(include_str!(
        "../../migrations/0005_add_software_update_preferences.sql"
    ))
    .execute(&pool)
    .await
    .unwrap();

    let settings: (String, i64, String) = sqlx::query_as(
        "SELECT base_currency_code, auto_update_exchange_rates, updated_at FROM settings WHERE id = 1",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(
        settings,
        ("CNY".to_owned(), 1, "2026-09-01T00:00:00Z".to_owned())
    );
    let preferences: (i64, Option<String>, Option<String>) = sqlx::query_as(
        "SELECT auto_check_updates, last_checked_at, last_check_status \
         FROM software_update_preferences WHERE id = 1",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(preferences, (1, None, None));
}

#[tokio::test]
async fn budget_specials_migration_preserves_schema_five_facts_and_defaults_automatic_off() {
    let options = SqliteConnectOptions::from_str("sqlite::memory:")
        .unwrap()
        .foreign_keys(true);
    let pool = SqlitePoolOptions::new()
        .max_connections(1)
        .connect_with(options)
        .await
        .unwrap();
    for migration in [
        include_str!("../../migrations/0001_initial_release.sql"),
        include_str!("../../migrations/0002_remove_monthly_item_status.sql"),
        include_str!("../../migrations/0003_remove_next_month_goal.sql"),
        include_str!("../../migrations/0004_add_automatic_rate_refresh.sql"),
        include_str!("../../migrations/0005_add_software_update_preferences.sql"),
    ] {
        sqlx::raw_sql(migration).execute(&pool).await.unwrap();
    }
    sqlx::raw_sql(include_str!(
        "../../tests/fixtures/schema5_budget_specials.sql"
    ))
    .execute(&pool)
    .await
    .unwrap();

    let financial_queries = [
        "SELECT json_array(id, base_currency_code, created_at, updated_at, auto_update_exchange_rates) FROM settings ORDER BY id",
        "SELECT json_array(currency_code, rate_scaled, updated_at, source, observed_on) FROM exchange_rates ORDER BY currency_code",
        "SELECT json_array(id, name, category, planned_amount_scaled, currency_code, period_months, recognition_mode, start_date, end_date, note, created_at, updated_at) FROM plan_items ORDER BY id",
        "SELECT json_array(id, source_plan_item_id, month, snapshot_name, category, flow_type, recognition_mode, item_source, scheduled_date, planned_amount_scaled, currency_code, note, created_at, updated_at, item_origin) FROM monthly_items ORDER BY id",
        "SELECT json_array(id, monthly_item_id, occurred_on, effect, amount_scaled, source_amount_scaled, source_currency_code, exchange_rate_scaled, exchange_rate_source, exchange_rate_observed_on, origin, note, created_at, updated_at) FROM actual_entries ORDER BY id",
    ];
    let mut before = Vec::new();
    for query in financial_queries {
        before.push(
            sqlx::query_scalar::<_, String>(query)
                .fetch_all(&pool)
                .await
                .unwrap(),
        );
    }
    let mut transaction = pool.begin().await.unwrap();
    sqlx::raw_sql(include_str!("../../migrations/0006_budget_specials.sql"))
        .execute(&mut *transaction)
        .await
        .unwrap();
    transaction.commit().await.unwrap();
    for (index, query) in financial_queries.into_iter().enumerate() {
        let after: Vec<String> = sqlx::query_scalar(query).fetch_all(&pool).await.unwrap();
        assert_eq!(before[index], after);
    }

    let unknown_sources: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM monthly_items WHERE source_special_project_id IS NOT NULL \
         OR source_special_allocation_id IS NOT NULL",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(unknown_sources, 0);
    let policies: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM automatic_entry_policies")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(policies, 0);
    let new_strict_tables: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM pragma_table_list WHERE schema = 'main' AND strict = 1 \
         AND name IN ('special_projects', 'special_allocations', 'automatic_entry_policies', \
           'automatic_policy_versions', 'automatic_occurrences')",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(new_strict_tables, 5);
    assert!(
        sqlx::query("PRAGMA foreign_key_check")
            .fetch_all(&pool)
            .await
            .unwrap()
            .is_empty()
    );

    for migration in [
        include_str!("../../migrations/0007_loans.sql"),
        include_str!("../../migrations/0008_loan_advances.sql"),
        include_str!("../../migrations/0009_exchange_rate_derivations.sql"),
        include_str!("../../migrations/0010_loan_interest.sql"),
        include_str!("../../migrations/0011_loan_balances.sql"),
    ] {
        sqlx::raw_sql(migration).execute(&pool).await.unwrap();
    }
    for (index, query) in financial_queries.into_iter().enumerate() {
        let after: Vec<String> = sqlx::query_scalar(query).fetch_all(&pool).await.unwrap();
        assert_eq!(before[index], after);
    }

    let store = crate::infrastructure::Store::new(pool);
    let january = YearMonth::new(2026, 1).unwrap();
    let monthly = store.list_monthly_items(january).await.unwrap();
    assert_eq!(monthly.len(), 2);
    let entries = store
        .list_actual_entries(Uuid::parse_str("00000000-0000-0000-0000-000000000201").unwrap())
        .await
        .unwrap();
    assert_eq!(entries.len(), 2);
    assert!(
        entries
            .iter()
            .all(|entry| entry.value.detail_group().is_none())
    );
    assert!(
        entries
            .iter()
            .all(|entry| entry.exchange_snapshot.derivation.is_none())
    );
    assert_eq!(
        monthly
            .iter()
            .find(|item| item.value.id().to_string() == "00000000-0000-0000-0000-000000000201")
            .unwrap()
            .value
            .actual_amount()
            .unwrap()
            .decimal_string(),
        "82.08"
    );
}

#[tokio::test]
async fn special_only_future_allocations_are_previewed_and_frozen_once_in_projection() {
    let service = test_service().await;
    let store = service.test_store().await;
    let next = current_month().next_month().unwrap();
    let project_id = Uuid::new_v4().to_string();
    let allocation_id = Uuid::new_v4().to_string();
    let mut transaction = store.pool().begin().await.unwrap();
    sqlx::query(
        "INSERT INTO special_projects (id, name, total_budget_scaled, currency_code, created_at, updated_at) \
         VALUES (?, '迁居专项', 100000, 'CNY', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')",
    )
    .bind(&project_id)
    .execute(&mut *transaction)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO special_allocations (id, project_id, month, category, amount_scaled, created_at, updated_at) \
         VALUES (?, ?, ?, 'ESSENTIAL_EXPENSE', 12345, '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')",
    )
    .bind(&allocation_id)
    .bind(&project_id)
    .bind(next.database_anchor())
    .execute(&mut *transaction)
    .await
    .unwrap();
    transaction.commit().await.unwrap();

    let preview = service.preview_month(init(next)).await.unwrap();
    assert_eq!(preview.candidate_count, 1);
    assert_eq!(preview.existing_count, 0);
    let initialized = service.initialize_month(init(next)).await.unwrap();
    assert_eq!(initialized.created_count, 1);
    let preview = service.preview_month(init(next)).await.unwrap();
    assert_eq!(preview.candidate_count, 0);
    assert_eq!(preview.existing_count, 1);
    assert_eq!(
        service
            .initialize_month(init(next))
            .await
            .unwrap()
            .created_count,
        0
    );
    let items = service.list_monthly_items(next.to_string()).await.unwrap();
    assert_eq!(items.len(), 1);
    assert_eq!(
        items[0].source_special_project_id.as_deref(),
        Some(project_id.as_str())
    );
    assert_eq!(
        items[0].source_special_allocation_id.as_deref(),
        Some(allocation_id.as_str())
    );
    assert_eq!(items[0].planned_amount, "123.45");
    let projection = service.budget_projection().await.unwrap();
    assert_eq!(projection.recurring_expenses, "0.00");
    assert_eq!(projection.special_expenses, "123.45");
    assert_eq!(projection.essential_expenses, "123.45");
    assert_eq!(projection.projected_expenses, "123.45");
    assert_eq!(projection.projected_savings, "-123.45");
}

async fn synthetic_special_allocation(
    store: &crate::infrastructure::Store,
    month: YearMonth,
    amount_scaled: i64,
) -> String {
    let project_id = Uuid::new_v4().to_string();
    let mut transaction = store.pool().begin().await.unwrap();
    sqlx::query(
        "INSERT INTO special_projects (id, name, total_budget_scaled, currency_code, created_at, updated_at) \
         VALUES (?, '合成跨月专项', 1000000, 'CNY', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')",
    )
    .bind(&project_id)
    .execute(&mut *transaction)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO special_allocations (id, project_id, month, category, amount_scaled, created_at, updated_at) \
         VALUES (?, ?, ?, 'ESSENTIAL_EXPENSE', ?, '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')",
    )
    .bind(Uuid::new_v4().to_string())
    .bind(&project_id)
    .bind(month.database_anchor())
    .bind(amount_scaled)
    .execute(&mut *transaction)
    .await
    .unwrap();
    transaction.commit().await.unwrap();
    project_id
}

#[tokio::test]
async fn injected_running_month_context_materializes_normal_and_special_without_catchup() {
    let service = test_service().await;
    let store = service.test_store().await;
    let september = YearMonth::new(2026, 9).unwrap();
    let october = YearMonth::new(2026, 10).unwrap();
    let november = YearMonth::new(2026, 11).unwrap();
    let mut original = plan(
        "跨月必要支出",
        "ESSENTIAL_EXPENSE",
        "1200",
        "CNY",
        1,
        "AMORTIZED",
        september,
        None,
    );
    let rule = service.create_plan_item(original.clone()).await.unwrap();
    let project_id = synthetic_special_allocation(&store, november, 30000).await;
    {
        let _operation = service.operation_gate.write().await;
        service
            .ensure_current_month_context_at_unlocked(CalendarDate::from_str("2026-10-15").unwrap())
            .await
            .unwrap();
    }
    assert_eq!(store.count_monthly_items(october).await.unwrap(), 1);
    assert_eq!(store.count_monthly_items(september).await.unwrap(), 0);
    assert_eq!(store.count_monthly_items(november).await.unwrap(), 0);
    original.id = Some(rule.id);
    original.planned_amount = "1800".to_owned();
    service.update_plan_item(original).await.unwrap();
    service
        .create_plan_item(plan(
            "本月新规则",
            "DISCRETIONARY_BUDGET",
            "500",
            "CNY",
            1,
            "AMORTIZED",
            october,
            None,
        ))
        .await
        .unwrap();
    {
        let _operation = service.operation_gate.write().await;
        service
            .ensure_current_month_context_at_unlocked(CalendarDate::from_str("2026-10-20").unwrap())
            .await
            .unwrap();
    }
    let october_items = service
        .list_monthly_items(october.to_string())
        .await
        .unwrap();
    assert_eq!(october_items.len(), 1);
    assert_eq!(october_items[0].planned_amount, "1200.00");
    {
        let _operation = service.operation_gate.write().await;
        service
            .ensure_current_month_context_at_unlocked(CalendarDate::from_str("2026-11-03").unwrap())
            .await
            .unwrap();
    }
    let first = service
        .list_monthly_items(november.to_string())
        .await
        .unwrap();
    assert_eq!(first.len(), 3);
    assert!(
        first
            .iter()
            .any(|item| item.planned_amount == "1800.00" && item.item_source == "PLANNED")
    );
    assert!(
        first
            .iter()
            .any(
                |item| item.source_special_project_id.as_deref() == Some(project_id.as_str())
                    && item.planned_amount == "300.00"
            )
    );
    let status = service.startup_status.read().await.clone();
    assert_eq!(status.current_month, "2026-11");
    assert!(status.error.is_none());
    let initialized = status.initialization.unwrap();
    assert_eq!(initialized.created_count, 3);
    assert!(initialized.warnings.is_empty());
    {
        let _operation = service.operation_gate.write().await;
        service
            .ensure_current_month_context_at_unlocked(CalendarDate::from_str("2026-11-05").unwrap())
            .await
            .unwrap();
    }
    assert_eq!(
        first,
        service
            .list_monthly_items(november.to_string())
            .await
            .unwrap()
    );
    assert_eq!(store.count_monthly_items(september).await.unwrap(), 0);
    assert_eq!(
        store
            .count_monthly_items(YearMonth::new(2026, 12).unwrap())
            .await
            .unwrap(),
        0
    );
}

#[tokio::test]
async fn missing_normal_context_rate_keeps_specials_and_auto_failures_visible_then_recovers() {
    let service = test_service().await;
    let store = service.test_store().await;
    let november = YearMonth::new(2026, 11).unwrap();
    service
        .upsert_exchange_rate(ExchangeRateUpsertDto {
            currency: "USD".to_owned(),
            rate: "7".to_owned(),
        })
        .await
        .unwrap();
    let rule = service
        .create_plan_item(plan(
            "合成美元自动规则",
            "ESSENTIAL_EXPENSE",
            "100",
            "USD",
            1,
            "AMORTIZED",
            YearMonth::new(2026, 1).unwrap(),
            None,
        ))
        .await
        .unwrap();
    service
        .create_plan_item(plan(
            "合成人民币规则",
            "DISCRETIONARY_BUDGET",
            "500",
            "CNY",
            1,
            "AMORTIZED",
            YearMonth::new(2026, 1).unwrap(),
            None,
        ))
        .await
        .unwrap();
    synthetic_special_allocation(&store, november, 30000).await;
    {
        let _operation = service.operation_gate.write().await;
        service
            .save_automatic_entry_policy_at_unlocked(
                AutomaticPolicyInputDto {
                    plan_item_id: rule.id.clone(),
                    enabled: true,
                    first_date: Some("2026-11-01".to_owned()),
                },
                CalendarDate::from_str("2026-10-15").unwrap(),
            )
            .await
            .unwrap();
    }
    // Deliberately remove a referenced rate only inside this isolated memory fixture.
    sqlx::query("PRAGMA foreign_keys = OFF")
        .execute(store.pool())
        .await
        .unwrap();
    sqlx::query("DELETE FROM exchange_rates WHERE currency_code = 'USD'")
        .execute(store.pool())
        .await
        .unwrap();
    sqlx::query("PRAGMA foreign_keys = ON")
        .execute(store.pool())
        .await
        .unwrap();
    let projection_error = service.budget_projection().await.unwrap_err();
    assert_eq!(projection_error.error_code, "MISSING_EXCHANGE_RATE");
    assert_eq!(
        projection_error.params["targetMonth"],
        service
            .current_month()
            .unwrap()
            .next_month()
            .unwrap()
            .to_string()
    );
    let today = CalendarDate::from_str("2026-11-04").unwrap();
    let failed = {
        let _operation = service.operation_gate.write().await;
        service
            .ensure_current_month_context_at_unlocked(today)
            .await
            .unwrap();
        service
            .check_automatic_entries_at_unlocked(today)
            .await
            .unwrap()
    };
    assert_eq!(failed.failed_count, 1);
    let occurrence_id = failed.occurrences[0].id.clone();
    assert_eq!(failed.occurrences[0].state, "FAILED");
    let before = service
        .list_monthly_items(november.to_string())
        .await
        .unwrap();
    assert_eq!(before.len(), 1);
    assert_eq!(before[0].item_origin, "SPECIAL_PROJECT");
    let status = service.startup_status.read().await.clone();
    assert_eq!(status.current_month, "2026-11");
    assert_eq!(status.error.unwrap().error_code, "MISSING_EXCHANGE_RATE");
    store
        .upsert_exchange_rate(
            &pfcm_domain::ExchangeRate::from_str(
                CurrencyCode::new("USD").unwrap(),
                CurrencyCode::new("CNY").unwrap(),
                "7",
            )
            .unwrap(),
            "MANUAL",
            Some(CalendarDate::from_str("2026-11-03").unwrap()),
            "2026-11-03T00:00:00Z",
        )
        .await
        .unwrap();
    let restored = {
        let _operation = service.operation_gate.write().await;
        service
            .ensure_current_month_context_at_unlocked(today)
            .await
            .unwrap();
        service
            .check_automatic_entries_at_unlocked(today)
            .await
            .unwrap()
    };
    assert_eq!(restored.failed_count, 0);
    assert_eq!(restored.created_count, 1);
    assert_eq!(restored.occurrences[0].id, occurrence_id);
    assert_eq!(restored.occurrences[0].state, "POSTED");
    let after = service
        .list_monthly_items(november.to_string())
        .await
        .unwrap();
    assert_eq!(after.len(), 3);
    assert!(
        after
            .iter()
            .any(|item| item.id == before[0].id && item.planned_amount == "300.00")
    );
    assert!(after.iter().any(
        |item| item.source_plan_item_id.as_deref() == Some(rule.id.as_str())
            && item.planned_amount == "700.00"
            && item.actual_amount.as_deref() == Some("700.00")
    ));
    assert!(service.startup_status.read().await.error.is_none());
}

#[tokio::test]
async fn pre_release_database_is_refused_without_modification() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("pre-release.sqlite3");
    let options = SqliteConnectOptions::from_str(&format!("sqlite://{}", path.display()))
        .unwrap()
        .create_if_missing(true)
        .foreign_keys(true);
    let pre_release = SqlitePoolOptions::new()
        .max_connections(1)
        .connect_with(options)
        .await
        .unwrap();
    sqlx::raw_sql(include_str!(
        "../../tests/fixtures/pre_release_final_schema.sql"
    ))
    .execute(&pre_release)
    .await
    .unwrap();
    sqlx::query(
        "CREATE TABLE _sqlx_migrations (version BIGINT PRIMARY KEY, description TEXT NOT NULL, \
         installed_on TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, success BOOLEAN NOT NULL, \
         checksum BLOB NOT NULL, execution_time BIGINT NOT NULL)",
    )
    .execute(&pre_release)
    .await
    .unwrap();
    for version in 1..=6 {
        sqlx::query("INSERT INTO _sqlx_migrations (version, description, success, checksum, execution_time) VALUES (?, 'pre-release', TRUE, X'00', 0)")
            .bind(version)
            .execute(&pre_release)
            .await
            .unwrap();
    }
    sqlx::query("CREATE TABLE preservation_marker (value TEXT NOT NULL)")
        .execute(&pre_release)
        .await
        .unwrap();
    sqlx::query("INSERT INTO preservation_marker VALUES ('unchanged')")
        .execute(&pre_release)
        .await
        .unwrap();
    pre_release.close().await;

    let result = open_database(&path).await;
    // Public schema 6 and the old six-step pre-release chain now share a maximum
    // version number. Their migration identities still cannot be mixed.
    assert!(matches!(
        result,
        Err(StoreError::Migration(
            sqlx::migrate::MigrateError::VersionMismatch(1)
        ))
    ));

    let verification = sqlx::SqlitePool::connect(&format!("sqlite://{}", path.display()))
        .await
        .unwrap();
    let marker: String = sqlx::query_scalar("SELECT value FROM preservation_marker")
        .fetch_one(&verification)
        .await
        .unwrap();
    let applied_version: i64 =
        sqlx::query_scalar("SELECT MAX(version) FROM _sqlx_migrations WHERE success = TRUE")
            .fetch_one(&verification)
            .await
            .unwrap();
    assert_eq!(marker, "unchanged");
    assert_eq!(applied_version, 6);
}

#[tokio::test]
async fn future_schema_database_is_refused_without_modification() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("future.sqlite3");
    let pool = SqlitePoolOptions::new()
        .connect_with(
            SqliteConnectOptions::from_str(&format!("sqlite://{}", path.display()))
                .unwrap()
                .create_if_missing(true),
        )
        .await
        .unwrap();
    sqlx::query(
        "CREATE TABLE _sqlx_migrations (version BIGINT PRIMARY KEY, success BOOLEAN NOT NULL)",
    )
    .execute(&pool)
    .await
    .unwrap();
    let future_version = sqlx::migrate!("./migrations")
        .iter()
        .map(|migration| migration.version)
        .max()
        .unwrap()
        + 1;
    sqlx::query("INSERT INTO _sqlx_migrations (version, success) VALUES (?, TRUE)")
        .bind(future_version)
        .execute(&pool)
        .await
        .unwrap();
    pool.close().await;
    assert!(matches!(
        open_database(&path).await,
        Err(StoreError::FutureSchema)
    ));
    let verification = sqlx::SqlitePool::connect(&format!("sqlite://{}", path.display()))
        .await
        .unwrap();
    assert_eq!(
        sqlx::query_scalar::<_, i64>("SELECT version FROM _sqlx_migrations")
            .fetch_one(&verification)
            .await
            .unwrap(),
        future_version
    );
    assert_eq!(
        sqlx::query_scalar::<_, i64>("SELECT COUNT(*) FROM sqlite_schema WHERE type = 'table'")
            .fetch_one(&verification)
            .await
            .unwrap(),
        1
    );
}

#[tokio::test]
async fn migration_reopens_existing_database_without_losing_data_and_uses_wal() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("existing.sqlite3");
    let store = open_database(&path).await.unwrap();
    store
        .create_settings(
            &Settings::new(CurrencyCode::new("CNY").unwrap()).unwrap(),
            "2026-01-01T00:00:00Z",
        )
        .await
        .unwrap();
    let journal_mode: String = sqlx::query_scalar("PRAGMA journal_mode")
        .fetch_one(store.pool())
        .await
        .unwrap();
    assert_eq!(journal_mode.to_ascii_lowercase(), "wal");
    store.pool().close().await;

    let reopened = open_database(&path).await.unwrap();
    assert_eq!(
        reopened
            .get_settings()
            .await
            .unwrap()
            .unwrap()
            .value
            .base_currency()
            .as_str(),
        "CNY"
    );
}

#[tokio::test]
async fn startup_automatically_initializes_only_the_current_natural_month() {
    let store = open_memory_database().await.unwrap();
    let current = current_month();
    store
        .create_settings(
            &Settings::new(CurrencyCode::new("CNY").unwrap()).unwrap(),
            "2026-01-01T00:00:00Z",
        )
        .await
        .unwrap();
    store
        .insert_plan_item(
            &PlanItem::new(
                Uuid::new_v4(),
                "启动时计划",
                Category::FixedIncome,
                Amount::from_str("10000").unwrap(),
                CurrencyCode::new("CNY").unwrap(),
                1,
                current.first_date(),
                None,
                RecognitionMode::Amortized,
                None,
            )
            .unwrap(),
            "2026-01-01T00:00:00Z",
        )
        .await
        .unwrap();
    let service = FinanceService::new(store).unwrap();

    service.initialize_on_startup().await;

    let status = service.startup_status().await;
    assert_eq!(status.current_month, current.to_string());
    assert_eq!(status.initialization.unwrap().created_count, 1);
    assert!(status.error.is_none());
    assert_eq!(
        service.list_existing_months().await.unwrap(),
        vec![current.to_string()]
    );
}

#[tokio::test]
async fn startup_creates_default_cny_settings_idempotently() {
    let service = FinanceService::new(open_memory_database().await.unwrap()).unwrap();

    service.initialize_on_startup().await;
    service.initialize_on_startup().await;

    let settings = service.get_settings().await.unwrap().unwrap();
    assert_eq!(settings.base_currency, "CNY");
    assert!(!settings.auto_update_exchange_rates);
    assert!(service.startup_status().await.error.is_none());

    let store = service.test_store().await;
    let settings_count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM settings")
        .fetch_one(store.pool())
        .await
        .unwrap();
    let base_rate: i64 =
        sqlx::query_scalar("SELECT rate_scaled FROM exchange_rates WHERE currency_code = 'CNY'")
            .fetch_one(store.pool())
            .await
            .unwrap();
    assert_eq!(settings_count, 1);
    assert_eq!(base_rate, 100_000_000);
    let goal_table_count: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM sqlite_schema WHERE type = 'table' AND name = 'next_month_goal'",
    )
    .fetch_one(store.pool())
    .await
    .unwrap();
    assert_eq!(goal_table_count, 0);
}

#[tokio::test]
async fn automatic_rate_refresh_preference_is_persisted() {
    let service = FinanceService::new(open_memory_database().await.unwrap()).unwrap();
    let saved = service
        .save_settings(SettingsInputDto {
            base_currency: "CNY".to_owned(),
            auto_update_exchange_rates: true,
        })
        .await
        .unwrap();

    assert!(saved.auto_update_exchange_rates);
    assert!(
        service
            .get_settings()
            .await
            .unwrap()
            .unwrap()
            .auto_update_exchange_rates
    );
}

async fn saved_rate(service: &FinanceService, currency: &str, rate: &str) {
    service
        .upsert_exchange_rate(ExchangeRateUpsertDto {
            currency: currency.to_owned(),
            rate: rate.to_owned(),
        })
        .await
        .unwrap();
}

fn settings_input(base: &str, auto_update: bool) -> SettingsInputDto {
    SettingsInputDto {
        base_currency: base.to_owned(),
        auto_update_exchange_rates: auto_update,
    }
}

#[tokio::test]
async fn base_currency_change_rebases_rates_and_future_rule_projection_without_deleting_references()
{
    let service = test_service().await;
    saved_rate(&service, "USD", "7.2").await;
    saved_rate(&service, "EUR", "8").await;
    let next = current_month().next_month().unwrap();
    for (name, category, amount, currency) in [
        ("未来工资", "FIXED_INCOME", "720", "CNY"),
        ("未来美元支出", "ESSENTIAL_EXPENSE", "10", "USD"),
        ("未来欧元支出", "ESSENTIAL_EXPENSE", "9", "EUR"),
    ] {
        service
            .create_plan_item(plan(
                name,
                category,
                amount,
                currency,
                1,
                "AMORTIZED",
                next,
                None,
            ))
            .await
            .unwrap();
    }
    let store = service.test_store().await;
    sqlx::query("UPDATE exchange_rates SET source = 'ECB_REFERENCE', observed_on = '2026-10-30' WHERE currency_code != 'CNY'")
        .execute(store.pool()).await.unwrap();

    let settings = service
        .save_settings(settings_input("USD", true))
        .await
        .unwrap();
    assert_eq!(settings.base_currency, "USD");
    let rates = service.list_exchange_rates().await.unwrap();
    for (currency, expected) in [
        ("CNY", "0.13888889"),
        ("USD", "1.00000000"),
        ("EUR", "1.11111111"),
    ] {
        let rate = rates.iter().find(|rate| rate.currency == currency).unwrap();
        assert_eq!(rate.base_currency, "USD");
        assert_eq!(rate.rate, expected);
        assert_eq!(rate.plan_reference_count, 1);
        if currency == "USD" {
            assert!(rate.is_base_currency);
            assert_eq!(rate.source, "BASE_CURRENCY");
        } else {
            assert!(!rate.is_base_currency);
            assert_eq!(rate.source, "MANUAL");
            assert_eq!(rate.observed_on, None);
        }
    }
    let projection = service.budget_projection().await.unwrap();
    assert_eq!(projection.projected_income, "100.00");
    assert_eq!(projection.projected_expenses, "20.00");
    let initialized = service.initialize_month(init(next)).await.unwrap();
    assert_eq!(initialized.created_count, 3);
    let items = service.list_monthly_items(next.to_string()).await.unwrap();
    assert!(items.iter().all(|item| item.currency == "USD"));
    assert_eq!(
        items
            .iter()
            .find(|item| item.item_name == "未来欧元支出")
            .unwrap()
            .planned_amount,
        "10.00"
    );
}

#[tokio::test]
async fn manual_actual_requires_matching_saved_derivation_and_keeps_the_snapshot() {
    let service = test_service().await;
    saved_rate(&service, "USD", "7.2").await;
    saved_rate(&service, "EUR", "8").await;
    service
        .save_settings(settings_input("USD", false))
        .await
        .unwrap();
    let rates = service.list_exchange_rates().await.unwrap();
    let rate = rates.iter().find(|rate| rate.currency == "EUR").unwrap();
    let month = current_month();
    let item = service
        .create_manual_monthly_item(ManualMonthlyItemInputDto {
            month: month.to_string(),
            category: "ESSENTIAL_EXPENSE".to_owned(),
            name: "Foreign purchase".to_owned(),
            note: None,
        })
        .await
        .unwrap();
    let input = ActualEntryInputDto {
        id: None,
        monthly_item_id: item.id.clone(),
        occurred_on: month.first_date().to_string(),
        effect: "INCREASE".to_owned(),
        amount: "9.00".to_owned(),
        currency: "EUR".to_owned(),
        exchange_rate: rate.rate.clone(),
        exchange_rate_source: "MANUAL".to_owned(),
        exchange_rate_observed_on: rate.rebased_on.clone().unwrap(),
        exchange_rate_rebased_from_currency: rate.rebased_from_currency.clone(),
        exchange_rate_rebased_on: rate.rebased_on.clone(),
        note: None,
        detail_group: None,
    };
    let entry = service.create_actual_entry(input.clone()).await.unwrap();
    assert_eq!(entry.amount, "10.00");
    assert_eq!(
        entry.exchange_rate_rebased_from_currency,
        rate.rebased_from_currency
    );
    assert_eq!(entry.exchange_rate_rebased_on, rate.rebased_on);

    saved_rate(&service, "EUR", "2").await;
    let error = service.create_actual_entry(input).await.unwrap_err();
    assert_eq!(error.error_code, "REBASED_EXCHANGE_RATE_CHANGED");
    assert_eq!(
        service.list_actual_entries(item.id).await.unwrap(),
        vec![entry]
    );
}

#[tokio::test]
async fn base_currency_change_requires_a_rate_even_in_an_empty_ledger_then_allows_the_switch() {
    let service = test_service().await;
    let settings_before = service.get_settings().await.unwrap();
    let rates_before = service.list_exchange_rates().await.unwrap();
    let error = service
        .save_settings(settings_input("EUR", true))
        .await
        .unwrap_err();
    assert_eq!(error.error_code, "MISSING_EXCHANGE_RATE");
    assert_eq!(
        error.params.get("currency").map(String::as_str),
        Some("EUR")
    );
    assert_eq!(service.get_settings().await.unwrap(), settings_before);
    assert_eq!(service.list_exchange_rates().await.unwrap(), rates_before);

    saved_rate(&service, "EUR", "8").await;
    service
        .save_settings(settings_input("EUR", true))
        .await
        .unwrap();
    let rates = service.list_exchange_rates().await.unwrap();
    assert_eq!(
        rates
            .iter()
            .find(|rate| rate.currency == "CNY")
            .unwrap()
            .rate,
        "0.12500000"
    );
    assert_eq!(
        service.get_settings().await.unwrap().unwrap().base_currency,
        "EUR"
    );
}

#[tokio::test]
async fn base_currency_change_requires_replacing_a_legacy_base_rate() {
    let service = test_service().await;
    let store = service.test_store().await;
    // v1.2.3 inserted the new base at one and left the former base row untouched.
    sqlx::raw_sql(
        "INSERT INTO exchange_rates (currency_code, rate_scaled, source, observed_on, updated_at) \
         VALUES ('USD', 100000000, 'BASE_CURRENCY', '2026-10-08', '2026-10-08T00:00:00Z'); \
         UPDATE settings SET base_currency_code = 'USD' WHERE id = 1;",
    )
    .execute(store.pool())
    .await
    .unwrap();
    saved_rate(&service, "EUR", "1.10").await;
    let settings_before = service.get_settings().await.unwrap();
    let rates_before = service.list_exchange_rates().await.unwrap();

    for target in ["CNY", "EUR"] {
        let error = service
            .save_settings(settings_input(target, true))
            .await
            .unwrap_err();
        assert_eq!(error.error_code, "LEGACY_BASE_RATE_REQUIRES_UPDATE");
        assert_eq!(
            error.params.get("currency").map(String::as_str),
            Some("CNY")
        );
        assert_eq!(service.get_settings().await.unwrap(), settings_before);
        assert_eq!(service.list_exchange_rates().await.unwrap(), rates_before);
    }

    saved_rate(&service, "CNY", "0.14").await;
    let settings = service
        .save_settings(settings_input("CNY", true))
        .await
        .unwrap();
    assert_eq!(settings.base_currency, "CNY");
    let rates = service.list_exchange_rates().await.unwrap();
    let euro = rates.iter().find(|rate| rate.currency == "EUR").unwrap();
    assert_eq!(euro.rate, "7.85714286");
    assert_eq!(euro.rebased_from_currency.as_deref(), Some("USD"));
}

#[tokio::test]
async fn base_currency_change_to_unknown_currency_preserves_existing_foreign_rates() {
    let service = test_service().await;
    saved_rate(&service, "USD", "7.2").await;
    let before = service.list_exchange_rates().await.unwrap();
    assert_eq!(
        service
            .save_settings(settings_input("EUR", true))
            .await
            .unwrap_err()
            .error_code,
        "MISSING_EXCHANGE_RATE"
    );
    assert_eq!(service.list_exchange_rates().await.unwrap(), before);
    assert_eq!(
        service.get_settings().await.unwrap().unwrap().base_currency,
        "CNY"
    );
}

#[tokio::test]
async fn same_base_preference_update_keeps_all_rate_values_and_metadata_unchanged() {
    let service = test_service().await;
    saved_rate(&service, "USD", "7.2").await;
    let rates = service.list_exchange_rates().await.unwrap();
    let settings = service
        .save_settings(settings_input("CNY", true))
        .await
        .unwrap();
    assert!(settings.auto_update_exchange_rates);
    assert_eq!(service.list_exchange_rates().await.unwrap(), rates);
}

#[tokio::test]
async fn base_currency_change_rejects_overflow_and_rounded_zero_atomically() {
    for (target_rate, other_rate, code) in [
        (
            "0.00000001",
            "92233720368.54775807",
            "EXCHANGE_RATE_OUT_OF_RANGE",
        ),
        ("10000000000", "0.00000001", "INVALID_EXCHANGE_RATE"),
    ] {
        let service = test_service().await;
        saved_rate(&service, "USD", target_rate).await;
        saved_rate(&service, "JPY", other_rate).await;
        let rates = service.list_exchange_rates().await.unwrap();
        let settings = service.get_settings().await.unwrap();
        assert_eq!(
            service
                .save_settings(settings_input("USD", true))
                .await
                .unwrap_err()
                .error_code,
            code
        );
        assert_eq!(service.get_settings().await.unwrap(), settings);
        assert_eq!(service.list_exchange_rates().await.unwrap(), rates);
    }
}

#[tokio::test]
async fn base_currency_change_rolls_back_rates_and_settings_after_a_late_database_failure() {
    let service = test_service().await;
    saved_rate(&service, "USD", "7.2").await;
    let rates = service.list_exchange_rates().await.unwrap();
    let settings = service.get_settings().await.unwrap();
    let store = service.test_store().await;
    sqlx::query("CREATE TRIGGER reject_rebased_rate BEFORE UPDATE ON exchange_rates WHEN OLD.currency_code = 'CNY' BEGIN SELECT RAISE(ABORT, 'synthetic write failure'); END")
        .execute(store.pool()).await.unwrap();
    assert_eq!(
        service
            .save_settings(settings_input("USD", true))
            .await
            .unwrap_err()
            .error_code,
        "DATABASE_CONSTRAINT_FAILED"
    );
    assert_eq!(service.get_settings().await.unwrap(), settings);
    assert_eq!(service.list_exchange_rates().await.unwrap(), rates);
}

#[tokio::test]
async fn software_update_preferences_are_persisted_without_overwriting_financial_settings() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("software-update-preferences.sqlite3");
    let store = open_database(&path).await.unwrap();
    let defaults = store.get_software_update_preferences().await.unwrap();
    assert!(defaults.auto_check_updates);
    assert!(defaults.last_checked_at.is_none());
    assert!(defaults.last_check_status.is_none());

    let disabled = store
        .set_software_update_auto_check(false, "2026-09-07T01:00:00Z")
        .await
        .unwrap();
    assert!(!disabled.auto_check_updates);
    assert_eq!(disabled.updated_at, "2026-09-07T01:00:00Z");
    let checked = store
        .record_software_update_check("UP_TO_DATE", "2026-09-07T01:02:00Z")
        .await
        .unwrap();
    assert!(!checked.auto_check_updates);
    assert_eq!(
        checked.last_checked_at.as_deref(),
        Some("2026-09-07T01:02:00Z")
    );
    assert_eq!(checked.last_check_status.as_deref(), Some("UP_TO_DATE"));

    store
        .create_settings(
            &Settings::with_auto_update_exchange_rates(CurrencyCode::new("CNY").unwrap(), true)
                .unwrap(),
            "2026-09-07T01:03:00Z",
        )
        .await
        .unwrap();
    store.close().await;

    let reopened = open_database(&path).await.unwrap();
    let preferences = reopened.get_software_update_preferences().await.unwrap();
    assert!(!preferences.auto_check_updates);
    assert_eq!(
        preferences.last_checked_at.as_deref(),
        Some("2026-09-07T01:02:00Z")
    );
    assert_eq!(preferences.last_check_status.as_deref(), Some("UP_TO_DATE"));
    let settings = reopened.get_settings().await.unwrap().unwrap();
    assert_eq!(settings.value.base_currency().as_str(), "CNY");
    assert!(settings.value.auto_update_exchange_rates());
}

#[tokio::test]
async fn software_update_check_status_rejects_unknown_values_without_changing_last_check() {
    let store = open_memory_database().await.unwrap();
    let error = store
        .record_software_update_check("UNSAFE_STATUS", "2026-09-07T01:00:00Z")
        .await
        .unwrap_err();
    assert!(matches!(error, StoreError::Database(_)));

    let preferences = store.get_software_update_preferences().await.unwrap();
    assert!(preferences.last_checked_at.is_none());
    assert!(preferences.last_check_status.is_none());
}

#[tokio::test]
async fn rule_changes_stay_forward_looking_and_do_not_mutate_current_snapshots() {
    let service = test_service().await;
    let current = current_month();
    let created = service
        .create_plan_item(plan(
            "下月工资",
            "FIXED_INCOME",
            "30000",
            "CNY",
            1,
            "AMORTIZED",
            current,
            None,
        ))
        .await
        .unwrap();

    assert_eq!(
        service
            .list_monthly_items(current.to_string())
            .await
            .unwrap()
            .len(),
        0,
        "saving a rule must not initialize the current month"
    );

    service.initialize_month(init(current)).await.unwrap();
    let before = service
        .list_monthly_items(current.to_string())
        .await
        .unwrap();
    let mut updated = plan(
        "下月工资",
        "FIXED_INCOME",
        "32000",
        "CNY",
        1,
        "AMORTIZED",
        current,
        None,
    );
    updated.id = Some(created.id.clone());
    service.update_plan_item(updated).await.unwrap();
    let after = service
        .list_monthly_items(current.to_string())
        .await
        .unwrap();
    assert_eq!(before, after);
    assert_eq!(
        after[0].source_plan_item_id.as_deref(),
        Some(created.id.as_str())
    );
}

#[tokio::test]
async fn plan_names_are_normalized_unique_and_currency_is_validated() {
    let service = test_service().await;
    let current = current_month();
    service
        .create_plan_item(plan(
            "  ＣｈａｔＧＰＴ  ",
            "FIXED_COMMITMENT_EXPENSE",
            "20",
            "CNY",
            1,
            "AMORTIZED",
            current,
            None,
        ))
        .await
        .unwrap();
    let duplicate = service
        .create_plan_item(plan(
            "ChatGPT",
            "FIXED_COMMITMENT_EXPENSE",
            "30",
            "CNY",
            1,
            "AMORTIZED",
            current,
            None,
        ))
        .await
        .unwrap_err();
    assert_eq!(duplicate.error_code, "DUPLICATE_PLAN_ITEM_NAME");

    let missing = service
        .create_plan_item(plan(
            "美元服务",
            "FIXED_COMMITMENT_EXPENSE",
            "10",
            "USD",
            1,
            "AMORTIZED",
            current,
            None,
        ))
        .await
        .unwrap_err();
    assert_eq!(missing.error_code, "MISSING_EXCHANGE_RATE");
}

#[tokio::test]
async fn direct_plan_saves_check_converted_amounts_before_writing() {
    let service = FinanceService::with_clock(
        open_memory_database().await.unwrap(),
        std::sync::Arc::new(super::clock::FixedClock("2026-11-30".parse().unwrap())),
    )
    .unwrap();
    service
        .save_settings(settings_input("CNY", false))
        .await
        .unwrap();
    saved_rate(&service, "USD", "7").await;
    let mut input = plan(
        "年费",
        "ESSENTIAL_EXPENSE",
        "20000000000000000",
        "USD",
        12,
        "PAYMENT",
        "2026-12".parse().unwrap(),
        None,
    );
    // The amortized share fits but the payment due in December does not.
    let error = service.create_plan_item(input.clone()).await.unwrap_err();
    assert_eq!(error.error_code, "AMOUNT_OUT_OF_RANGE");
    assert!(service.list_plan_items().await.unwrap().is_empty());

    input.recognition_mode = "AMORTIZED".into();
    let saved = service.create_plan_item(input.clone()).await.unwrap();
    input.id = Some(saved.id.clone());
    input.period_months = 1;
    let error = service.update_plan_item(input).await.unwrap_err();
    assert_eq!(error.error_code, "AMOUNT_OUT_OF_RANGE");
    assert_eq!(service.list_plan_items().await.unwrap(), vec![saved]);
}

#[tokio::test]
async fn initialization_is_idempotent_concurrency_safe_and_requires_noncurrent_confirmation() {
    let service = test_service().await;
    let current = current_month();
    service
        .create_plan_item(plan(
            "工资",
            "FIXED_INCOME",
            "30000",
            "CNY",
            1,
            "AMORTIZED",
            current,
            None,
        ))
        .await
        .unwrap();

    let first = service.initialize_month(init(current)).await.unwrap();
    assert_eq!(first.created_count, 1);
    let repeated = service.initialize_month(init(current)).await.unwrap();
    assert_eq!(repeated.created_count, 0);
    assert_eq!(repeated.skipped_existing_count, 1);

    let future = current.next_month().unwrap();
    let not_confirmed = service
        .initialize_month(InitializeMonthInputDto {
            month: future.to_string(),
            confirmed: false,
            rate_overrides: Vec::new(),
        })
        .await
        .unwrap_err();
    assert_eq!(
        not_confirmed.error_code,
        "MONTH_INITIALIZATION_CONFIRMATION_REQUIRED"
    );

    let left = service.clone();
    let right = service.clone();
    let (left_result, right_result) = tokio::join!(
        left.initialize_month(init(future)),
        right.initialize_month(init(future))
    );
    let left_result = left_result.unwrap();
    let right_result = right_result.unwrap();
    assert_eq!(left_result.created_count + right_result.created_count, 1);
    assert_eq!(
        service
            .list_monthly_items(future.to_string())
            .await
            .unwrap()
            .len(),
        1
    );
}

#[tokio::test]
async fn promotion_rechecks_rule_identity_and_preserves_actual_direction_and_cleared_note() {
    let store = open_memory_database().await.unwrap();
    let at = |date: &str| {
        FinanceService::with_clock(
            store.clone(),
            std::sync::Arc::new(super::clock::FixedClock(date.parse().unwrap())),
        )
        .unwrap()
    };
    let november = at("2026-11-30");
    november.initialize_on_startup().await;
    let month = "2026-12".parse().unwrap();
    let mut rule = plan(
        "月付",
        "ESSENTIAL_EXPENSE",
        "80",
        "CNY",
        1,
        "PAYMENT",
        month,
        None,
    );
    rule.note = Some("规则备注".to_owned());
    let saved = november.create_plan_item(rule.clone()).await.unwrap();
    rule.id = Some(saved.id.clone());
    let policy = |first_date: &str| AutomaticPolicyInputDto {
        plan_item_id: saved.id.clone(),
        enabled: true,
        first_date: Some(first_date.to_owned()),
    };
    november
        .save_automatic_entry_policy(policy("2026-12-01"))
        .await
        .unwrap();

    // The December occurrence is frozen, while moving the live rule to
    // January leaves no matching December plan during this first check.
    let december = at("2026-12-01");
    rule.start_date = "2027-01-01".to_owned();
    december.update_plan_item(rule.clone()).await.unwrap();
    december
        .save_automatic_entry_policy(policy("2027-01-01"))
        .await
        .unwrap();
    assert_eq!(
        december
            .check_automatic_entries()
            .await
            .unwrap()
            .created_count,
        1
    );
    let before = december
        .list_monthly_items(month.to_string())
        .await
        .unwrap()
        .remove(0);
    assert_eq!(before.item_source, "ACTUAL_ONLY");
    assert!(!before.has_plan_baseline);
    assert!(before.can_add_entry);
    assert_eq!(before.variance_amount, None);
    assert_eq!(before.note.as_deref(), Some("规则备注"));
    december
        .update_monthly_note(super::dto::MonthlyNoteInputDto {
            id: before.id.clone(),
            note: None,
        })
        .await
        .unwrap();

    rule.start_date = "2026-12-01".to_owned();
    december.update_plan_item(rule.clone()).await.unwrap();
    assert_eq!(
        december
            .preview_month(init(month))
            .await
            .unwrap()
            .candidate_count,
        1
    );
    december
        .create_plan_item(plan(
            "其他预算",
            "ESSENTIAL_EXPENSE",
            "15",
            "CNY",
            1,
            "AMORTIZED",
            month,
            None,
        ))
        .await
        .unwrap();
    for category in ["FIXED_INCOME", "DISCRETIONARY_BUDGET"] {
        rule.category = category.to_owned();
        december.update_plan_item(rule.clone()).await.unwrap();
        let error = december.initialize_month(init(month)).await.unwrap_err();
        assert_eq!(error.error_code, "MONTHLY_SNAPSHOT_CONFLICT");
        assert_eq!(error.params.get("name"), Some(&rule.name));
        let preview = december.preview_month(init(month)).await.unwrap();
        assert_eq!(
            preview
                .items
                .iter()
                .find(|item| item.source_plan_item_id == saved.id)
                .unwrap()
                .status,
            "CONFLICT"
        );
        assert_eq!(preview.candidate_count, 1);
        let report = december.month_analytics(month.to_string()).await.unwrap();
        assert_eq!(report.planned_item_count, 0);
        assert!(!report.projects[0].has_plan_baseline);
        assert_eq!(report.projects[0].variance_amount, None);
        assert!(report.important_variances.is_empty());
        assert_eq!(report.net_balance.actual_to_date.as_deref(), Some("-80.00"));
    }
    rule.category = "ESSENTIAL_EXPENSE".to_owned();
    december.update_plan_item(rule).await.unwrap();
    assert_eq!(
        december
            .initialize_month(init(month))
            .await
            .unwrap()
            .created_count,
        2
    );
    assert_eq!(
        december
            .initialize_month(init(month))
            .await
            .unwrap()
            .created_count,
        0
    );
    let after = december
        .list_monthly_items(month.to_string())
        .await
        .unwrap()
        .into_iter()
        .find(|item| item.id == before.id)
        .unwrap();
    assert_eq!(after.item_source, "PLANNED");
    assert_eq!(after.note, None);
    assert_eq!(after.flow_type, "EXPENSE");
    assert_eq!(after.actual_amount, before.actual_amount);
    assert_eq!(
        december
            .month_analytics(month.to_string())
            .await
            .unwrap()
            .net_balance
            .actual_to_date
            .as_deref(),
        Some("-80.00")
    );
}

#[tokio::test]
async fn actual_only_item_promotes_in_place_keeps_entries_and_deleted_plan_rejects_new_entries() {
    let service = test_service().await;
    let current = current_month();
    let next = current.next_month().unwrap();
    let created = service
        .create_plan_item(plan(
            "年付后续退款",
            "ESSENTIAL_EXPENSE",
            "1200",
            "CNY",
            12,
            "PAYMENT",
            current,
            None,
        ))
        .await
        .unwrap();
    // Seed an existing container to retain coverage for automatic and legacy data.
    let store = service.current_store().await;
    let rule = store
        .get_plan_item(Uuid::parse_str(&created.id).unwrap())
        .await
        .unwrap();
    let container = pfcm_domain::MonthlyItem::actual_only(
        Uuid::new_v4(),
        &rule.value,
        next,
        CurrencyCode::new("CNY").unwrap(),
    );
    store
        .insert_monthly_item(&container, "2026-01-01T00:00:00Z")
        .await
        .unwrap();
    let actual_only = service
        .list_monthly_items(next.to_string())
        .await
        .unwrap()
        .remove(0);
    assert_eq!(actual_only.item_source, "ACTUAL_ONLY");
    assert_eq!(actual_only.planned_amount, "0.00");
    assert_eq!(actual_only.scheduled_date, None);
    service
        .create_actual_entry(ActualEntryInputDto {
            id: None,
            monthly_item_id: actual_only.id.clone(),
            occurred_on: format!("{next}-01"),
            effect: "DECREASE".to_owned(),
            amount: "25.00".to_owned(),
            currency: "CNY".to_owned(),
            exchange_rate: "1.00000000".to_owned(),
            exchange_rate_source: "BASE_CURRENCY".to_owned(),
            exchange_rate_observed_on: format!("{next}-01"),
            exchange_rate_rebased_from_currency: None,
            exchange_rate_rebased_on: None,
            note: Some("迟到退款".to_owned()),
            detail_group: None,
        })
        .await
        .unwrap();

    service
        .update_plan_item(PlanItemInputDto {
            id: Some(created.id.clone()),
            name: created.name.clone(),
            category: created.category.clone(),
            planned_amount: created.planned_amount.clone(),
            currency: created.currency.clone(),
            period_months: 1,
            start_date: created.start_date.clone(),
            end_date: None,
            recognition_mode: "PAYMENT".to_owned(),
            note: None,
        })
        .await
        .unwrap();
    let promoted = service.initialize_month(init(next)).await.unwrap();
    assert_eq!(promoted.created_count, 1);
    let item = service
        .list_monthly_items(next.to_string())
        .await
        .unwrap()
        .remove(0);
    assert_eq!(item.id, actual_only.id);
    assert_eq!(item.item_source, "PLANNED");
    assert_eq!(item.planned_amount, "1200.00");
    assert!(item.scheduled_date.is_some());
    assert_eq!(item.actual_amount.as_deref(), Some("-25.00"));
    assert_eq!(
        service
            .list_actual_entries(item.id.clone())
            .await
            .unwrap()
            .len(),
        1
    );
    let repeated = service.initialize_month(init(next)).await.unwrap();
    assert_eq!(repeated.created_count, 0);
    assert_eq!(repeated.skipped_existing_count, 1);

    service.delete_plan_item(created.id).await.unwrap();
    let orphan = service
        .list_monthly_items(next.to_string())
        .await
        .unwrap()
        .remove(0);
    assert!(orphan.has_plan_baseline);
    assert!(!orphan.can_add_entry);
    let error = service
        .create_actual_entry(ActualEntryInputDto {
            id: None,
            monthly_item_id: item.id,
            occurred_on: format!("{next}-02"),
            effect: "INCREASE".to_owned(),
            amount: "1.00".to_owned(),
            currency: "CNY".to_owned(),
            exchange_rate: "1.00000000".to_owned(),
            exchange_rate_source: "BASE_CURRENCY".to_owned(),
            exchange_rate_observed_on: format!("{next}-02"),
            exchange_rate_rebased_from_currency: None,
            exchange_rate_rebased_on: None,
            note: None,
            detail_group: None,
        })
        .await
        .unwrap_err();
    assert_eq!(error.error_code, "DELETED_PLAN_CANNOT_ACCEPT_ENTRY");
}

#[tokio::test]
async fn manual_monthly_item_accepts_actual_entries_without_a_plan() {
    let service = test_service().await;
    let current = current_month();
    let item = service
        .create_manual_monthly_item(ManualMonthlyItemInputDto {
            name: "  本月房租  ".to_owned(),
            month: current.to_string(),
            category: "ESSENTIAL_EXPENSE".to_owned(),
            note: None,
        })
        .await
        .unwrap();

    assert_eq!(item.source_plan_item_id, None);
    assert_eq!(item.item_name, "本月房租");
    assert!(!item.has_plan_baseline);
    assert!(item.can_add_entry);
    assert_eq!(item.item_source, "ACTUAL_ONLY");
    assert_eq!(item.item_origin, "MANUAL");
    assert_eq!(item.variance_effect, "UNKNOWN");

    let entry = service
        .create_actual_entry(ActualEntryInputDto {
            id: None,
            monthly_item_id: item.id.clone(),
            occurred_on: format!("{current}-02"),
            effect: "INCREASE".to_owned(),
            amount: "3200.00".to_owned(),
            currency: "CNY".to_owned(),
            exchange_rate: "1.00000000".to_owned(),
            exchange_rate_source: "BASE_CURRENCY".to_owned(),
            exchange_rate_observed_on: format!("{current}-02"),
            exchange_rate_rebased_from_currency: None,
            exchange_rate_rebased_on: None,
            note: Some("月租".to_owned()),
            detail_group: None,
        })
        .await
        .unwrap();

    let refreshed = service
        .list_monthly_items(current.to_string())
        .await
        .unwrap()
        .into_iter()
        .find(|candidate| candidate.id == item.id)
        .unwrap();
    assert_eq!(refreshed.actual_amount.as_deref(), Some("3200.00"));
    assert_eq!(refreshed.variance_amount, None);
    assert_eq!(refreshed.variance_effect, "UNKNOWN");

    service
        .delete_manual_monthly_item(DeleteManualMonthlyItemInputDto {
            id: item.id.clone(),
        })
        .await
        .unwrap();
    assert!(
        service
            .list_monthly_items(current.to_string())
            .await
            .unwrap()
            .iter()
            .all(|candidate| candidate.id != item.id)
    );
    assert!(
        service
            .list_actual_entries(item.id)
            .await
            .unwrap()
            .is_empty()
    );
    let stored_entry_count: i64 = {
        let store = service.test_store().await;
        sqlx::query_scalar("SELECT COUNT(*) FROM actual_entries WHERE id = ?")
            .bind(entry.id)
            .fetch_one(store.pool())
            .await
            .unwrap()
    };
    assert_eq!(stored_entry_count, 0);
}

#[tokio::test]
async fn official_cross_rates_and_actual_entry_snapshots_stay_fixed_and_atomic() {
    let service = test_service().await;
    let current = current_month();
    let observations = vec![
        ReferenceRateObservationDto {
            currency: "CNY".to_owned(),
            euro_rate: "7.8251".to_owned(),
            observed_on: "2026-08-28".to_owned(),
        },
        ReferenceRateObservationDto {
            currency: "USD".to_owned(),
            euro_rate: "1.1643".to_owned(),
            observed_on: "2026-08-28".to_owned(),
        },
    ];
    let imported = service
        .import_reference_rates(ReferenceRateImportDto {
            observations: observations.clone(),
            currencies: vec!["USD".to_owned()],
        })
        .await
        .unwrap();
    let usd = imported.iter().find(|rate| rate.currency == "USD").unwrap();
    assert_eq!(usd.rate, "6.72086232");
    assert_eq!(usd.source, "ECB_REFERENCE");
    assert_eq!(usd.observed_on.as_deref(), Some("2026-08-28"));

    let item = service
        .create_manual_monthly_item(ManualMonthlyItemInputDto {
            name: "美元费用".to_owned(),
            month: current.to_string(),
            category: "ESSENTIAL_EXPENSE".to_owned(),
            note: None,
        })
        .await
        .unwrap();
    let created = service
        .create_actual_entry(ActualEntryInputDto {
            id: None,
            monthly_item_id: item.id.clone(),
            occurred_on: format!("{current}-18"),
            effect: "INCREASE".to_owned(),
            amount: "100.00".to_owned(),
            currency: "USD".to_owned(),
            exchange_rate: usd.rate.clone(),
            exchange_rate_source: usd.source.clone(),
            exchange_rate_observed_on: usd.observed_on.clone().unwrap(),
            exchange_rate_rebased_from_currency: None,
            exchange_rate_rebased_on: None,
            note: None,
            detail_group: None,
        })
        .await
        .unwrap();
    assert_eq!(created.source_amount, "100.00");
    assert_eq!(created.source_currency, "USD");
    assert_eq!(created.amount, "672.09");
    assert_eq!(created.exchange_rate, "6.72086232");
    assert_eq!(created.exchange_rate_source, "ECB_REFERENCE");

    service
        .import_reference_rates(ReferenceRateImportDto {
            observations: vec![
                ReferenceRateObservationDto {
                    currency: "CNY".to_owned(),
                    euro_rate: "8".to_owned(),
                    observed_on: "2026-08-29".to_owned(),
                },
                ReferenceRateObservationDto {
                    currency: "USD".to_owned(),
                    euro_rate: "2".to_owned(),
                    observed_on: "2026-08-29".to_owned(),
                },
            ],
            currencies: vec!["USD".to_owned()],
        })
        .await
        .unwrap();
    let unchanged = service
        .list_actual_entries(item.id.clone())
        .await
        .unwrap()
        .remove(0);
    assert_eq!(unchanged.amount, "672.09");
    assert_eq!(unchanged.exchange_rate, "6.72086232");
    assert_eq!(unchanged.exchange_rate_observed_on, "2026-08-28");

    let edited = service
        .update_actual_entry(ActualEntryInputDto {
            id: Some(created.id.clone()),
            monthly_item_id: item.id.clone(),
            occurred_on: format!("{current}-19"),
            effect: "INCREASE".to_owned(),
            amount: "200.00".to_owned(),
            currency: "EUR".to_owned(),
            exchange_rate: "99".to_owned(),
            exchange_rate_source: "MANUAL".to_owned(),
            exchange_rate_observed_on: "2026-08-29".to_owned(),
            exchange_rate_rebased_from_currency: None,
            exchange_rate_rebased_on: None,
            note: Some("编辑金额但保留基准".to_owned()),
            detail_group: None,
        })
        .await
        .unwrap();
    assert_eq!(edited.source_amount, "200.00");
    assert_eq!(edited.source_currency, "USD");
    assert_eq!(edited.amount, "1344.17");
    assert_eq!(edited.exchange_rate, "6.72086232");
    assert_eq!(edited.exchange_rate_source, "ECB_REFERENCE");
    assert_eq!(edited.exchange_rate_observed_on, "2026-08-28");

    service
        .delete_exchange_rate("USD".to_owned())
        .await
        .unwrap_err();
    let rates_before_failure = service.list_exchange_rates().await.unwrap();
    let usd_before_failure = rates_before_failure
        .iter()
        .find(|rate| rate.currency == "USD")
        .unwrap()
        .rate
        .clone();
    service
        .import_reference_rates(ReferenceRateImportDto {
            observations,
            currencies: vec!["USD".to_owned(), "ZZZ".to_owned()],
        })
        .await
        .unwrap_err();
    let rates_after_failure = service.list_exchange_rates().await.unwrap();
    assert_eq!(
        rates_after_failure
            .iter()
            .find(|rate| rate.currency == "USD")
            .unwrap()
            .rate,
        usd_before_failure
    );
}

#[tokio::test]
async fn preview_is_read_only_and_temporary_backfill_rate_is_not_persisted() {
    let service = test_service().await;
    service
        .upsert_exchange_rate(ExchangeRateUpsertDto {
            currency: "USD".to_owned(),
            rate: "7.25000000".to_owned(),
        })
        .await
        .unwrap();
    let historical = YearMonth::new(2024, 1).unwrap();
    service
        .create_plan_item(plan(
            "历史美元订阅",
            "FIXED_COMMITMENT_EXPENSE",
            "10",
            "USD",
            1,
            "AMORTIZED",
            historical,
            Some(historical),
        ))
        .await
        .unwrap();
    let request = InitializeMonthInputDto {
        month: historical.to_string(),
        confirmed: true,
        rate_overrides: vec![RateOverrideDto {
            currency: "USD".to_owned(),
            rate: "6.50000000".to_owned(),
        }],
    };
    let preview = service.preview_month(request.clone()).await.unwrap();
    assert_eq!(preview.direction, "HISTORICAL");
    assert_eq!(preview.candidate_count, 1);
    assert!(
        service
            .list_monthly_items(historical.to_string())
            .await
            .unwrap()
            .is_empty()
    );

    service.initialize_month(request).await.unwrap();
    let snapshots = service
        .list_monthly_items(historical.to_string())
        .await
        .unwrap();
    assert_eq!(snapshots[0].planned_amount, "65.00");
    let rates = service.list_exchange_rates().await.unwrap();
    assert_eq!(
        rates
            .iter()
            .find(|rate| rate.currency == "USD")
            .unwrap()
            .rate,
        "7.25000000"
    );
}

#[tokio::test]
async fn missing_rate_rolls_back_the_entire_month() {
    let service = test_service().await;
    service
        .upsert_exchange_rate(ExchangeRateUpsertDto {
            currency: "USD".to_owned(),
            rate: "7.00000000".to_owned(),
        })
        .await
        .unwrap();
    let historical = YearMonth::new(2023, 5).unwrap();
    for (name, currency) in [("人民币项目", "CNY"), ("美元项目", "USD")] {
        service
            .create_plan_item(plan(
                name,
                "ESSENTIAL_EXPENSE",
                "100",
                currency,
                1,
                "AMORTIZED",
                historical,
                Some(historical),
            ))
            .await
            .unwrap();
    }

    let test_store = service.test_store().await;
    sqlx::query("PRAGMA foreign_keys = OFF")
        .execute(test_store.pool())
        .await
        .unwrap();
    sqlx::query("DELETE FROM exchange_rates WHERE currency_code = 'USD'")
        .execute(test_store.pool())
        .await
        .unwrap();
    sqlx::query("PRAGMA foreign_keys = ON")
        .execute(test_store.pool())
        .await
        .unwrap();

    let error = service
        .initialize_month(init(historical))
        .await
        .unwrap_err();
    assert_eq!(error.error_code, "MISSING_EXCHANGE_RATE");
    assert!(
        service
            .list_monthly_items(historical.to_string())
            .await
            .unwrap()
            .is_empty()
    );
}

#[tokio::test]
async fn payment_and_amortized_schedules_cover_periods_boundaries_and_cross_years() {
    let service = test_service().await;
    let start = YearMonth::new(2025, 11).unwrap();
    let end = YearMonth::new(2026, 12).unwrap();
    for (name, period) in [("月付", 1), ("季付", 3), ("半年付", 6), ("年付", 12)] {
        service
            .create_plan_item(plan(
                name,
                "ESSENTIAL_EXPENSE",
                "1200",
                "CNY",
                period,
                "PAYMENT",
                start,
                Some(end),
            ))
            .await
            .unwrap();
    }
    service
        .create_plan_item(plan(
            "均摊",
            "FIXED_COMMITMENT_EXPENSE",
            "1200",
            "CNY",
            12,
            "AMORTIZED",
            start,
            Some(end),
        ))
        .await
        .unwrap();
    let one_time = YearMonth::new(2024, 4).unwrap();
    service
        .create_plan_item(plan(
            "一次性",
            "DISCRETIONARY_BUDGET",
            "500",
            "CNY",
            1,
            "PAYMENT",
            one_time,
            Some(one_time),
        ))
        .await
        .unwrap();

    service.initialize_month(init(start)).await.unwrap();
    assert_eq!(
        service
            .list_monthly_items(start.to_string())
            .await
            .unwrap()
            .len(),
        5
    );
    let december = YearMonth::new(2025, 12).unwrap();
    service.initialize_month(init(december)).await.unwrap();
    let december_items = service
        .list_monthly_items(december.to_string())
        .await
        .unwrap();
    assert_eq!(december_items.len(), 2);
    assert!(december_items.iter().any(|item| item.item_name == "月付"));
    assert!(december_items.iter().any(|item| item.item_name == "均摊"));
    assert_eq!(
        december_items
            .iter()
            .find(|item| item.item_name == "均摊")
            .unwrap()
            .planned_amount,
        "100.00"
    );

    let quarterly = YearMonth::new(2026, 2).unwrap();
    service.initialize_month(init(quarterly)).await.unwrap();
    let quarterly_names = service
        .list_monthly_items(quarterly.to_string())
        .await
        .unwrap()
        .into_iter()
        .map(|item| item.item_name)
        .collect::<Vec<_>>();
    assert!(quarterly_names.contains(&"季付".to_owned()));
    assert!(!quarterly_names.contains(&"半年付".to_owned()));

    let cross_year_annual = YearMonth::new(2026, 11).unwrap();
    service
        .initialize_month(init(cross_year_annual))
        .await
        .unwrap();
    let annual_names = service
        .list_monthly_items(cross_year_annual.to_string())
        .await
        .unwrap()
        .into_iter()
        .map(|item| item.item_name)
        .collect::<Vec<_>>();
    assert!(annual_names.contains(&"年付".to_owned()));

    service.initialize_month(init(one_time)).await.unwrap();
    assert_eq!(
        service
            .list_monthly_items(one_time.to_string())
            .await
            .unwrap()
            .len(),
        1
    );
    let after_one_time = one_time.next_month().unwrap();
    service
        .initialize_month(init(after_one_time))
        .await
        .unwrap();
    assert!(
        service
            .list_monthly_items(after_one_time.to_string())
            .await
            .unwrap()
            .is_empty()
    );
}

#[tokio::test]
async fn plan_rate_changes_and_deletion_never_rewrite_history() {
    let service = test_service().await;
    service
        .upsert_exchange_rate(ExchangeRateUpsertDto {
            currency: "USD".to_owned(),
            rate: "7.00000000".to_owned(),
        })
        .await
        .unwrap();
    let historical = YearMonth::new(2022, 1).unwrap();
    let created = service
        .create_plan_item(plan(
            "旧名称",
            "FIXED_COMMITMENT_EXPENSE",
            "12",
            "USD",
            12,
            "AMORTIZED",
            historical,
            Some(historical),
        ))
        .await
        .unwrap();
    service.initialize_month(init(historical)).await.unwrap();

    let mut changed = plan(
        "新名称",
        "DISCRETIONARY_BUDGET",
        "1200",
        "USD",
        1,
        "PAYMENT",
        historical,
        Some(historical),
    );
    changed.id = Some(created.id.clone());
    service.update_plan_item(changed).await.unwrap();
    service
        .upsert_exchange_rate(ExchangeRateUpsertDto {
            currency: "USD".to_owned(),
            rate: "8.00000000".to_owned(),
        })
        .await
        .unwrap();
    service.initialize_month(init(historical)).await.unwrap();
    let before_delete = service
        .list_monthly_items(historical.to_string())
        .await
        .unwrap();
    assert_eq!(before_delete.len(), 1);
    assert_eq!(before_delete[0].item_name, "旧名称");
    assert_eq!(before_delete[0].category, "FIXED_COMMITMENT_EXPENSE");
    assert_eq!(before_delete[0].recognition_mode, "AMORTIZED");
    assert_eq!(before_delete[0].planned_amount, "7.00");
    assert_eq!(
        service.list_plan_items().await.unwrap()[0].history_month_count,
        1
    );

    let deleted = service.delete_plan_item(created.id).await.unwrap();
    assert_eq!(deleted.detached_monthly_items, 1);
    let after_delete = service
        .list_monthly_items(historical.to_string())
        .await
        .unwrap();
    assert_eq!(after_delete[0].source_plan_item_id, None);
    assert_eq!(after_delete[0].planned_amount, "7.00");
}

#[tokio::test]
async fn actual_entries_aggregate_without_status_and_base_currency_lock_remains_safe() {
    let service = test_service().await;
    let current = current_month();
    service
        .create_plan_item(plan(
            "电费",
            "ESSENTIAL_EXPENSE",
            "300",
            "CNY",
            1,
            "AMORTIZED",
            current,
            None,
        ))
        .await
        .unwrap();
    service.initialize_month(init(current)).await.unwrap();
    let item = service
        .list_monthly_items(current.to_string())
        .await
        .unwrap()
        .remove(0);
    assert_eq!(item.actual_amount, None);
    assert_eq!(item.variance_amount, None);
    let protected_plan_item = service
        .delete_manual_monthly_item(DeleteManualMonthlyItemInputDto {
            id: item.id.clone(),
        })
        .await
        .unwrap_err();
    assert_eq!(protected_plan_item.error_code, "NOT_FOUND");
    let before_actual = service.month_analytics(current.to_string()).await.unwrap();
    assert_eq!(before_actual.expense.actual_to_date, None);

    let expense_entry = service
        .create_actual_entry(ActualEntryInputDto {
            id: None,
            monthly_item_id: item.id.clone(),
            occurred_on: format!("{current}-15"),
            effect: "INCREASE".to_owned(),
            amount: "427.00".to_owned(),
            currency: "CNY".to_owned(),
            exchange_rate: "1.00000000".to_owned(),
            exchange_rate_source: "BASE_CURRENCY".to_owned(),
            exchange_rate_observed_on: format!("{current}-15"),
            exchange_rate_rebased_from_currency: None,
            exchange_rate_rebased_on: None,
            note: None,
            detail_group: None,
        })
        .await
        .unwrap();
    let with_expense = service
        .list_monthly_items(current.to_string())
        .await
        .unwrap()
        .remove(0);
    assert_eq!(with_expense.actual_amount.as_deref(), Some("427.00"));
    let refund_entry = service
        .create_actual_entry(ActualEntryInputDto {
            id: None,
            monthly_item_id: item.id.clone(),
            occurred_on: format!("{current}-16"),
            effect: "DECREASE".to_owned(),
            amount: "500.00".to_owned(),
            currency: "CNY".to_owned(),
            exchange_rate: "1.00000000".to_owned(),
            exchange_rate_source: "BASE_CURRENCY".to_owned(),
            exchange_rate_observed_on: format!("{current}-16"),
            exchange_rate_rebased_from_currency: None,
            exchange_rate_rebased_on: None,
            note: Some("退款超过本月支出".to_owned()),
            detail_group: None,
        })
        .await
        .unwrap();
    let negative = service
        .list_monthly_items(current.to_string())
        .await
        .unwrap()
        .remove(0);
    assert_eq!(negative.actual_amount.as_deref(), Some("-73.00"));
    let wrong_month = current.next_month().unwrap();
    let wrong_date = service
        .update_actual_entry(ActualEntryInputDto {
            id: Some(refund_entry.id.clone()),
            monthly_item_id: item.id.clone(),
            occurred_on: format!("{wrong_month}-01"),
            effect: "DECREASE".to_owned(),
            amount: "400.00".to_owned(),
            currency: "CNY".to_owned(),
            exchange_rate: "1.00000000".to_owned(),
            exchange_rate_source: "BASE_CURRENCY".to_owned(),
            exchange_rate_observed_on: format!("{wrong_month}-01"),
            exchange_rate_rebased_from_currency: None,
            exchange_rate_rebased_on: None,
            note: Some("调整退款".to_owned()),
            detail_group: None,
        })
        .await
        .unwrap_err();
    assert_eq!(wrong_date.error_code, "ACTUAL_ENTRY_DATE_OUTSIDE_MONTH");

    let updated = service
        .update_actual_entry(ActualEntryInputDto {
            id: Some(refund_entry.id.clone()),
            monthly_item_id: item.id.clone(),
            occurred_on: format!("{current}-17"),
            effect: "DECREASE".to_owned(),
            amount: "400.00".to_owned(),
            currency: "CNY".to_owned(),
            exchange_rate: "1.00000000".to_owned(),
            exchange_rate_source: "BASE_CURRENCY".to_owned(),
            exchange_rate_observed_on: format!("{current}-17"),
            exchange_rate_rebased_from_currency: None,
            exchange_rate_rebased_on: None,
            note: Some("调整退款".to_owned()),
            detail_group: None,
        })
        .await
        .unwrap();
    assert_eq!(updated.amount, "400.00");
    assert_eq!(updated.note.as_deref(), Some("调整退款"));
    let after_edit = service
        .list_monthly_items(current.to_string())
        .await
        .unwrap()
        .remove(0);
    assert_eq!(after_edit.actual_amount.as_deref(), Some("27.00"));
    service.delete_actual_entry(refund_entry.id).await.unwrap();
    let after_delete = service
        .list_monthly_items(current.to_string())
        .await
        .unwrap()
        .remove(0);
    assert_eq!(after_delete.actual_amount.as_deref(), Some("427.00"));
    let entries = service.list_actual_entries(item.id).await.unwrap();
    assert_eq!(entries.len(), 1);
    assert_eq!(entries[0].id, expense_entry.id);

    let error = service
        .save_settings(SettingsInputDto {
            base_currency: "USD".to_owned(),
            auto_update_exchange_rates: false,
        })
        .await
        .unwrap_err();
    assert_eq!(error.error_code, "BASE_CURRENCY_LOCKED");
    assert_eq!(
        service.get_settings().await.unwrap().unwrap().base_currency,
        "CNY"
    );
    assert!(
        !service
            .list_exchange_rates()
            .await
            .unwrap()
            .iter()
            .any(|rate| rate.currency == "USD")
    );
}

#[tokio::test]
async fn batched_rates_are_fresh_across_projection_preview_and_commit() {
    let service = FinanceService::with_clock(
        open_memory_database().await.unwrap(),
        std::sync::Arc::new(super::clock::FixedClock("2026-12-12".parse().unwrap())),
    )
    .unwrap();
    service.ensure_default_settings().await.unwrap();
    let target = "2027-01".parse().unwrap();
    let usd = |rate: &str| ExchangeRateUpsertDto {
        currency: "USD".to_owned(),
        rate: rate.to_owned(),
    };
    service.upsert_exchange_rate(usd("7")).await.unwrap();
    for (name, currency) in [("A", "USD"), ("B", "USD"), ("C", "CNY")] {
        service
            .create_plan_item(plan(
                name,
                "ESSENTIAL_EXPENSE",
                "10",
                currency,
                1,
                "AMORTIZED",
                target,
                None,
            ))
            .await
            .unwrap();
    }
    assert_eq!(
        service
            .budget_projection()
            .await
            .unwrap()
            .projected_expenses,
        "150.00"
    );
    let mut temporary = init(target);
    temporary.rate_overrides.push(RateOverrideDto {
        currency: "USD".into(),
        rate: "6.50".into(),
    });
    let preview = service.preview_month(temporary).await.unwrap();
    assert_eq!(
        preview
            .items
            .iter()
            .map(|v| v.planned_amount.as_deref())
            .collect::<Vec<_>>(),
        [Some("65.00"), Some("65.00"), Some("10.00")]
    );
    service.upsert_exchange_rate(usd("8")).await.unwrap();
    assert_eq!(
        service
            .budget_projection()
            .await
            .unwrap()
            .projected_expenses,
        "170.00"
    );
    service.initialize_month(init(target)).await.unwrap();
    assert_eq!(
        service
            .month_analytics(target.to_string())
            .await
            .unwrap()
            .expense
            .planned,
        "170.00"
    );
}

#[tokio::test]
async fn projection_rounds_percentages_once_and_matches_month_analytics() {
    let service = FinanceService::with_clock(
        open_memory_database().await.unwrap(),
        std::sync::Arc::new(super::clock::FixedClock("2026-12-12".parse().unwrap())),
    )
    .unwrap();
    service.ensure_default_settings().await.unwrap();
    let target = "2027-01".parse().unwrap();
    for (name, category, amount) in [
        ("工资", "FIXED_INCOME", "100.19"),
        ("房租", "FIXED_COMMITMENT_EXPENSE", "92.28"),
    ] {
        service
            .create_plan_item(plan(
                name,
                category,
                amount,
                "CNY",
                1,
                "AMORTIZED",
                target,
                None,
            ))
            .await
            .unwrap();
    }
    let budget = service.budget_projection().await.unwrap();
    service.initialize_month(init(target)).await.unwrap();
    let report = service.month_analytics(target.to_string()).await.unwrap();
    assert_eq!(budget.projected_savings, "7.91");
    assert_eq!(
        budget.projected_savings_rate_percent.as_deref(),
        Some("7.89")
    );
    assert_eq!(
        budget.fixed_commitment_ratio_percent.as_deref(),
        Some("92.11")
    );
    assert_eq!(
        budget.projected_savings_rate_percent,
        report.planned_savings_rate_percent
    );
}

#[tokio::test]
async fn persisted_projection_uses_payment_items_monthly_equivalent_even_between_payment_months() {
    let service = FinanceService::with_clock(
        open_memory_database().await.unwrap(),
        std::sync::Arc::new(super::clock::FixedClock("2026-06-15".parse().unwrap())),
    )
    .unwrap();
    service.ensure_default_settings().await.unwrap();
    let start = YearMonth::new(2026, 1).unwrap();
    let end = YearMonth::new(2026, 12).unwrap();
    service
        .create_plan_item(plan(
            "固定工资",
            "FIXED_INCOME",
            "30000",
            "CNY",
            1,
            "AMORTIZED",
            start,
            Some(end),
        ))
        .await
        .unwrap();
    service
        .create_plan_item(plan(
            "年度承诺",
            "FIXED_COMMITMENT_EXPENSE",
            "36000",
            "CNY",
            12,
            "PAYMENT",
            start,
            Some(end),
        ))
        .await
        .unwrap();

    let projection = service.budget_projection().await.unwrap();
    assert_eq!(projection.stable_income, "30000.00");
    assert_eq!(projection.fixed_commitments, "3000.00");
    assert_eq!(projection.projected_income, "30000.00");
    assert_eq!(projection.projected_expenses, "3000.00");
    assert_eq!(projection.projected_savings, "27000.00");
    assert_eq!(
        projection.projected_savings_rate_percent.as_deref(),
        Some("90.00")
    );
    assert_eq!(
        projection.fixed_commitment_ratio_percent.as_deref(),
        Some("10.00")
    );
}

#[tokio::test]
async fn supplied_clock_controls_projection_and_cross_year_startup() {
    for (today, current, next) in [
        ("2026-12-31", "2026-12", "2027-01"),
        ("2027-01-01", "2027-01", "2027-02"),
    ] {
        let service = FinanceService::with_clock(
            open_memory_database().await.unwrap(),
            std::sync::Arc::new(super::clock::FixedClock(today.parse().unwrap())),
        )
        .unwrap();
        service.initialize_on_startup().await;
        assert_eq!(service.startup_status().await.current_month, current);
        assert_eq!(
            service.budget_projection().await.unwrap().target_month,
            next
        );
        assert_eq!(
            service
                .check_automatic_entries()
                .await
                .unwrap()
                .current_month,
            current
        );
    }
}

#[tokio::test]
async fn annual_rankings_read_only_matching_year_and_scope_with_sources_and_signed_actuals() {
    let service = test_service().await;
    let category = "ESSENTIAL_EXPENSE";
    let rule = service
        .create_plan_item(plan(
            "电费",
            category,
            "120",
            "CNY",
            1,
            "AMORTIZED",
            "2023-12".parse().unwrap(),
            None,
        ))
        .await
        .unwrap();
    for month in ["2023-12", "2024-01", "2024-12", "2025-01"] {
        service
            .initialize_month(init(month.parse().unwrap()))
            .await
            .unwrap();
    }
    let january = service.list_monthly_items("2024-01".into()).await.unwrap();
    for (effect, amount) in [("INCREASE", "10.25"), ("DECREASE", "12.00")] {
        service
            .create_actual_entry(
                serde_json::from_value(serde_json::json!({
                    "monthlyItemId": january[0].id, "occurredOn": "2024-01-25",
                    "effect": effect, "amount": amount, "currency": "CNY",
                    "exchangeRate": "1", "exchangeRateSource": "BASE_CURRENCY",
                    "exchangeRateObservedOn": "2024-01-25"
                }))
                .unwrap(),
            )
            .await
            .unwrap();
    }
    for code in [
        category,
        "DISCRETIONARY_BUDGET",
        "FIXED_COMMITMENT_EXPENSE",
        "FIXED_INCOME",
        "VARIABLE_INCOME",
    ] {
        service
            .create_manual_monthly_item(ManualMonthlyItemInputDto {
                month: "2024-06".into(),
                category: code.into(),
                name: code.into(),
                note: None,
            })
            .await
            .unwrap();
    }

    sqlx::query("PRAGMA query_only = ON")
        .execute(service.test_store().await.pool())
        .await
        .unwrap();
    let mut rows = service
        .list_annual_category_items("2024".into(), category.into())
        .await
        .unwrap();
    rows.sort_by_key(|item| item.month.clone());
    assert_eq!(rows.len(), 3);
    assert!(rows.iter().all(|row| row.category == category));
    assert_eq!(rows[0].id, january[0].id);
    assert_eq!(rows[0].actual_amount.as_deref(), Some("-1.75"));
    assert_eq!(rows[0].actual_entry_count, 2);
    assert_eq!(rows[1].month, "2024-06");
    assert!(!rows[1].has_plan_baseline);
    assert_eq!(rows[1].source_plan_item_id, None);
    assert_eq!(rows[2].month, "2024-12");
    assert_eq!(rows[2].actual_amount, None);
    for row in [&rows[0], &rows[2]] {
        assert!(row.has_plan_baseline);
        assert_eq!(row.source_plan_item_id.as_deref(), Some(rule.id.as_str()));
        assert_eq!(row.planned_amount, "120.00");
    }
    let expenses = service
        .list_annual_flow_items("2024".into(), "EXPENSE".into())
        .await
        .unwrap();
    assert_eq!(expenses.len(), 5);
    assert!(
        expenses
            .iter()
            .all(|row| row.flow_type == "EXPENSE" && row.month.starts_with("2024-"))
    );
    for row in &rows {
        let same = expenses.iter().find(|item| item.id == row.id).unwrap();
        assert_eq!(same.actual_amount, row.actual_amount);
        assert_eq!(same.source_plan_item_id, row.source_plan_item_id);
    }
    let income = service
        .list_annual_flow_items("2024".into(), "INCOME".into())
        .await
        .unwrap();
    assert_eq!(income.len(), 2);
    assert!(
        income
            .iter()
            .all(|row| row.flow_type == "INCOME" && row.actual_amount.is_none())
    );
    for code in ["FIXED_INCOME", "VARIABLE_INCOME"] {
        assert!(income.iter().any(|row| row.category == code));
    }
}

#[tokio::test]
async fn annual_rankings_validate_year_category_and_flow() {
    let service = test_service().await;
    for year in ["0000", "123", "+123", "2024-01", "10000", "２０２４"] {
        let error = service
            .list_annual_category_items(year.into(), "FIXED_INCOME".into())
            .await
            .unwrap_err();
        assert_eq!(error.error_code, "INVALID_YEAR_MONTH");
        assert_eq!(error.field.as_deref(), Some("year"));
    }
    let error = service
        .list_annual_category_items("2024".into(), "EXPENSE".into())
        .await
        .unwrap_err();
    assert_eq!(error.error_code, "INVALID_CATEGORY");
    assert_eq!(error.field.as_deref(), Some("category"));
    let error = service
        .list_annual_flow_items("2024".into(), "FIXED_INCOME".into())
        .await
        .unwrap_err();
    assert_eq!(error.error_code, "INVALID_FLOW_TYPE");
    assert_eq!(error.field.as_deref(), Some("flowType"));
    let error = service
        .list_annual_flow_items("2024-01".into(), "INCOME".into())
        .await
        .unwrap_err();
    assert_eq!(error.field.as_deref(), Some("year"));
    for year in ["0001", "9999"] {
        assert!(
            service
                .list_annual_category_items(year.into(), "FIXED_INCOME".into())
                .await
                .unwrap()
                .is_empty()
        );
    }
}

#[tokio::test]
async fn batched_history_summaries_match_month_details_without_project_payloads() {
    let service = test_service().await;
    for index in 0..36 {
        let month = YearMonth::new(2023, 1).unwrap().add_months(index).unwrap();
        for category in ["FIXED_INCOME", "ESSENTIAL_EXPENSE"] {
            let item = service
                .create_manual_monthly_item(ManualMonthlyItemInputDto {
                    name: format!("{month} {category}"),
                    month: month.to_string(),
                    category: category.into(),
                    note: None,
                })
                .await
                .unwrap();
            if index == 0 {
                for (effect, amount) in [("INCREASE", "120.50"), ("DECREASE", "30.25")] {
                    service
                        .create_actual_entry(
                            serde_json::from_value(serde_json::json!({
                                "monthlyItemId": item.id, "occurredOn": format!("{month}-02"),
                                "effect": effect, "amount": amount, "currency": "CNY",
                                "exchangeRate": "1", "exchangeRateSource": "BASE_CURRENCY",
                                "exchangeRateObservedOn": format!("{month}-02")
                            }))
                            .unwrap(),
                        )
                        .await
                        .unwrap();
                }
            }
        }
    }
    service
        .create_loan(super::loans::types::LoanInput {
            id: Uuid::new_v4().to_string(),
            name: "本金月份".into(),
            counterparty: "测试".into(),
            direction: "BORROWED".into(),
            principal: "500".into(),
            initial_interest: None,
            started_on: "2022-12-01".into(),
            opening_only: false,
            note: None,
            interest: None,
        })
        .await
        .unwrap();
    let summaries = service.history_summary().await.unwrap();
    assert_eq!(summaries.months.len(), 37);
    assert_eq!(summaries.months[0].month, "2022-12");
    assert_eq!(summaries.months[0].total_item_count, 0);
    assert_eq!(
        summaries.months[1].income.actual_to_date.as_deref(),
        Some("90.25")
    );
    assert_eq!(
        summaries.months[1].expense.actual_to_date.as_deref(),
        Some("90.25")
    );
    for summary in summaries.months {
        let detail = service
            .month_analytics(summary.month.clone())
            .await
            .unwrap();
        assert_eq!(summary, super::dto::MonthSummaryDto::from(detail));
        let json = serde_json::to_value(summary).unwrap();
        assert!(json.get("projects").is_none());
        assert!(json.get("important_variances").is_none());
    }
}
