//! Preview and initialization use the same classification and amounts. Each
//! request reads fresh state in its own transaction. A preview is never reused
//! as authorization to write over a changed category or currency.
use super::{
    dto::{InitializeMonthDto, MonthPreviewDto, MonthPreviewItemDto, RateOverrideDto},
    error::AppError,
    service::{FinanceService, missing_rate_error, timestamp},
};
use crate::infrastructure::{Store, StoreError};
use pfcm_domain::{
    CurrencyCode, ExchangeRate, MonthlyItem, MonthlyItemSource, PlanItem, YearMonth,
    create_monthly_snapshot, is_recognized_in,
};
use sqlx::{Row, SqliteConnection};
use std::collections::{BTreeSet, HashMap};
use uuid::Uuid;

enum PlanAction {
    Frozen,
    Excluded,
    Conflict,
    MissingRate,
    Ready {
        previous: Option<Uuid>,
        snapshot: Box<MonthlyItem>,
    },
}

struct Container {
    id: Uuid,
    planned: bool,
    category: String,
    flow: String,
    currency: String,
}

pub(super) struct PreparedMonth {
    month: YearMonth,
    base: CurrencyCode,
    rules: Vec<(PlanItem, PlanAction)>,
    existing_count: u64,
}

impl PreparedMonth {
    pub async fn read_on(
        connection: &mut SqliteConnection,
        month: YearMonth,
        base: &CurrencyCode,
        overrides: Vec<RateOverrideDto>,
    ) -> Result<Self, AppError> {
        let mut rates = Store::plan_exchange_rates_on(connection, base).await?;
        rates.extend(parse_rate_overrides(overrides, base)?);
        let plans = Store::list_plan_items_on(connection).await?;
        let (existing, existing_count) = read_containers_on(connection, month).await?;
        let mut rules = Vec::with_capacity(plans.len());
        for stored in plans {
            let plan = stored.value;
            let action = prepare_rule(
                &plan,
                month,
                base,
                existing.get(&plan.id()),
                rates.get(plan.currency()),
            )?;
            rules.push((plan, action));
        }
        Ok(Self {
            month,
            base: base.clone(),
            rules,
            existing_count,
        })
    }

    pub async fn preview_on(
        self,
        connection: &mut SqliteConnection,
        current: YearMonth,
    ) -> Result<MonthPreviewDto, AppError> {
        let special_count: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM special_allocations a
             LEFT JOIN monthly_items m ON m.source_special_project_id = a.project_id
               AND m.month = a.month AND m.category = a.category
             WHERE a.month = ? AND (m.id IS NULL OR m.item_source = 'ACTUAL_ONLY')",
        )
        .bind(self.month.database_anchor())
        .fetch_one(connection)
        .await
        .map_err(StoreError::from)?;
        let mut candidate_count = u64::try_from(special_count).unwrap_or_default();
        let mut excluded_count = 0;
        let mut missing_currencies = BTreeSet::new();
        let mut items = Vec::with_capacity(self.rules.len());
        for (plan, action) in self.rules {
            let (status, planned_amount) = match action {
                PlanAction::Frozen => ("EXISTING", None),
                PlanAction::Conflict => ("CONFLICT", None),
                PlanAction::Excluded => {
                    excluded_count += 1;
                    ("EXCLUDED", None)
                }
                PlanAction::MissingRate => {
                    missing_currencies.insert(plan.currency().to_string());
                    ("MISSING_RATE", None)
                }
                PlanAction::Ready { snapshot, .. } => {
                    candidate_count += 1;
                    ("READY", Some(snapshot.planned_amount().decimal_string()))
                }
            };
            items.push(MonthPreviewItemDto {
                source_plan_item_id: plan.id().to_string(),
                name: plan.name().to_owned(),
                category: plan.category().code().to_owned(),
                recognition_mode: plan.recognition_mode().code().to_owned(),
                status: status.to_owned(),
                planned_amount,
                currency: self.base.to_string(),
            });
        }
        Ok(MonthPreviewDto {
            month: self.month.to_string(),
            direction: month_direction(self.month, current).to_owned(),
            requires_confirmation: self.month != current,
            existing_count: self.existing_count,
            candidate_count,
            excluded_count,
            missing_currencies: missing_currencies.into_iter().collect(),
            warnings: initialization_warnings_at(self.month, current),
            items,
        })
    }

    pub async fn apply_on(
        self,
        connection: &mut SqliteConnection,
        current: YearMonth,
    ) -> Result<InitializeMonthDto, AppError> {
        // Reject identity conflicts before any writes, even when another
        // rule is missing a rate and startup could otherwise restore specials.
        if let Some((plan, _)) = self
            .rules
            .iter()
            .find(|(_, action)| matches!(action, PlanAction::Conflict))
        {
            return Err(snapshot_conflict(plan.name()));
        }
        let now = timestamp();
        let mut created_count = 0;
        let mut skipped_existing_count = 0;
        let mut excluded_count = 0;
        for (plan, action) in self.rules {
            match action {
                PlanAction::Frozen => skipped_existing_count += 1,
                PlanAction::Excluded => excluded_count += 1,
                PlanAction::MissingRate => return Err(missing_rate_error(plan.currency())),
                PlanAction::Conflict => return Err(snapshot_conflict(plan.name())),
                PlanAction::Ready { previous, snapshot } => {
                    merge_snapshot_on(connection, previous, &snapshot, &now).await?;
                    created_count += 1;
                }
            }
        }
        created_count +=
            FinanceService::initialize_special_month_on(connection, self.month).await?;
        Ok(InitializeMonthDto {
            month: self.month.to_string(),
            created_count,
            skipped_existing_count,
            excluded_count,
            warnings: initialization_warnings_at(self.month, current),
        })
    }
}

fn prepare_rule(
    plan: &PlanItem,
    month: YearMonth,
    base: &CurrencyCode,
    existing: Option<&Container>,
    rate: Option<&ExchangeRate>,
) -> Result<PlanAction, AppError> {
    if existing.is_some_and(|item| item.planned) {
        return Ok(PlanAction::Frozen);
    }
    if !is_recognized_in(plan, month) {
        return Ok(PlanAction::Excluded);
    }
    if existing.is_some_and(|item| {
        item.category != plan.category().code()
            || item.flow != plan.flow_type().code()
            || item.currency != base.as_str()
    }) {
        return Ok(PlanAction::Conflict);
    }
    let Some(rate) = rate else {
        return Ok(PlanAction::MissingRate);
    };
    let previous = existing.map(|item| item.id);
    let snapshot = create_monthly_snapshot(
        previous.unwrap_or_else(Uuid::new_v4),
        plan,
        month,
        rate,
        base,
    )
    .map_err(|error| AppError::from_domain(error, None))?
    .expect("recognized plan produces a snapshot");
    Ok(PlanAction::Ready {
        previous,
        snapshot: Box::new(snapshot),
    })
}

async fn read_containers_on(
    connection: &mut SqliteConnection,
    month: YearMonth,
) -> Result<(HashMap<Uuid, Container>, u64), StoreError> {
    let rows = sqlx::query(
        "SELECT id, source_plan_item_id, item_source, category, flow_type, currency_code \
             FROM monthly_items WHERE month = ? AND \
             (source_plan_item_id IS NOT NULL OR source_special_project_id IS NOT NULL)",
    )
    .bind(month.database_anchor())
    .fetch_all(connection)
    .await?;
    let mut rules = HashMap::new();
    let mut existing_count = 0;
    for row in rows {
        let planned = row.try_get::<&str, _>("item_source")? == "PLANNED";
        existing_count += u64::from(planned);
        if let Some(source) = row.try_get::<Option<&str>, _>("source_plan_item_id")? {
            rules.insert(
                Uuid::parse_str(source).map_err(|_| StoreError::InvalidUuid)?,
                Container {
                    id: Uuid::parse_str(row.try_get("id")?).map_err(|_| StoreError::InvalidUuid)?,
                    planned,
                    category: row.try_get("category")?,
                    flow: row.try_get("flow_type")?,
                    currency: row.try_get("currency_code")?,
                },
            );
        }
    }
    Ok((rules, existing_count))
}

fn snapshot_conflict(name: &str) -> AppError {
    AppError::business(
        "MONTHLY_SNAPSHOT_CONFLICT",
        "error.monthly_snapshot_conflict",
    )
    .with_param("name", name)
}

/// Must run in the same write transaction as the lookup. A promotion adds
/// budget fields only. In particular, NULL may be a deliberately cleared note.
pub(super) async fn merge_snapshot_on(
    connection: &mut SqliteConnection,
    existing_id: Option<Uuid>,
    snapshot: &MonthlyItem,
    now: &str,
) -> Result<(), AppError> {
    let changed = if let Some(id) = existing_id {
        debug_assert_eq!(snapshot.item_source(), MonthlyItemSource::Planned);
        let result = sqlx::query(
            "UPDATE monthly_items SET item_source = 'PLANNED', source_special_allocation_id = ?, \
                recognition_mode = ?, scheduled_date = ?, planned_amount_scaled = ?, updated_at = ? \
             WHERE id = ? AND item_source = 'ACTUAL_ONLY' AND item_origin = ? \
               AND source_plan_item_id IS ? AND source_special_project_id IS ? \
               AND month = ? AND category = ? AND flow_type = ? AND currency_code = ?",
        )
        .bind(snapshot.source_special_allocation_id().map(|v| v.to_string()))
        .bind(snapshot.recognition_mode().code())
        .bind(snapshot.scheduled_date().map(|v| v.to_string()))
        .bind(snapshot.planned_amount().scaled_i64())
        .bind(now)
        .bind(id.to_string())
        .bind(snapshot.item_origin().code())
        .bind(snapshot.source_plan_item_id().map(|v| v.to_string()))
        .bind(snapshot.source_special_project_id().map(|v| v.to_string()))
        .bind(snapshot.month().database_anchor())
        .bind(snapshot.category().code())
        .bind(snapshot.flow_type().code())
        .bind(snapshot.currency().as_str())
        .execute(connection)
        .await
        .map_err(StoreError::from)?;
        result.rows_affected() == 1
    } else {
        Store::insert_monthly_item_on(connection, snapshot, now).await?
    };
    if !changed {
        return Err(snapshot_conflict(snapshot.item_name()));
    }
    Ok(())
}

fn parse_rate_overrides(
    inputs: Vec<RateOverrideDto>,
    base: &CurrencyCode,
) -> Result<HashMap<CurrencyCode, ExchangeRate>, AppError> {
    let mut overrides = HashMap::new();
    for input in inputs {
        let currency = CurrencyCode::new(&input.currency)
            .map_err(|error| AppError::from_domain(error, Some("currency")))?;
        let rate = ExchangeRate::from_str(currency.clone(), base.clone(), &input.rate)
            .map_err(|error| AppError::from_domain(error, Some("rate")))?;
        overrides.insert(currency, rate);
    }
    Ok(overrides)
}

fn month_direction(month: YearMonth, current: YearMonth) -> &'static str {
    if month < current {
        "HISTORICAL"
    } else if month > current {
        "FUTURE"
    } else {
        "CURRENT"
    }
}

fn initialization_warnings_at(month: YearMonth, current: YearMonth) -> Vec<String> {
    if month < current {
        vec!["BACKFILL_RATE_MAY_NOT_REPRESENT_HISTORY".to_owned()]
    } else if month > current {
        vec!["FUTURE_SNAPSHOT_WILL_BE_FROZEN".to_owned()]
    } else {
        Vec::new()
    }
}
