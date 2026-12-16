use std::{
    collections::{BTreeSet, HashMap},
    str::FromStr,
    sync::Arc,
};

use chrono::Utc;
use pfcm_domain::{
    ActualEntry, ActualEntryEffect, ActualEntryOrigin, Amount, CalendarDate, Category,
    CurrencyCode, ExchangeRate, MonthlyItem, PlanItem, ProjectionInput, RecognitionMode, Settings,
    YearMonth, calculate_budget_projection, monthly_equivalent, recognized_amount,
};
use rust_decimal::{Decimal, RoundingStrategy};
use tokio::sync::RwLock;
use uuid::Uuid;

use crate::infrastructure::{
    ActualEntryExchangeSnapshot, DeletePlanResult, ExchangeRateDerivation, Store,
    StoredActualEntry, StoredExchangeRate, StoredMonthlyItem, StoredPlanItem, StoredSettings,
};

use super::{
    analytics::{build_month_analytics, build_month_summary},
    clock::{FinanceClock, SystemClock},
    dto::{
        ActualEntryDto, ActualEntryInputDto, BudgetProjectionDto, DeleteManualMonthlyItemInputDto,
        DeletePlanItemDto, ExchangeRateDto, ExchangeRateUpsertDto, HistoryAnalyticsDto,
        HistorySummaryDto, InitializeMonthDto, InitializeMonthInputDto, ManualMonthlyItemInputDto,
        MonthAnalyticsDto, MonthInitializationStatusDto, MonthPreviewDto, MonthlyItemDto,
        MonthlyNoteInputDto, PlanItemDto, PlanItemInputDto, RateOverrideDto,
        ReferenceRateImportDto, SettingsDto, SettingsInputDto, StartupStatusDto,
        StopPlanItemRequestDto,
    },
    error::AppError,
    monthly_snapshots::PreparedMonth,
};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum InitializationTrigger {
    AppStartup,
    Explicit,
}

#[derive(Debug, Clone)]
pub struct FinanceService {
    clock: Arc<dyn FinanceClock>,
    pub(crate) store: Arc<RwLock<Store>>,
    pub(crate) operation_gate: Arc<RwLock<()>>,
    pub(crate) startup_status: Arc<RwLock<StartupStatusDto>>,
}

impl FinanceService {
    pub fn new(store: Store) -> Result<Self, AppError> {
        Self::with_clock(store, Arc::new(SystemClock))
    }

    pub(crate) fn with_clock(store: Store, clock: Arc<dyn FinanceClock>) -> Result<Self, AppError> {
        let current_month = clock.today()?.year_month();
        Ok(Self {
            clock,
            store: Arc::new(RwLock::new(store)),
            operation_gate: Arc::new(RwLock::new(())),
            startup_status: Arc::new(RwLock::new(StartupStatusDto {
                current_month: current_month.to_string(),
                initialization: None,
                error: None,
            })),
        })
    }

    pub(crate) fn today(&self) -> Result<CalendarDate, AppError> {
        self.clock.today()
    }

    pub(crate) fn current_month(&self) -> Result<YearMonth, AppError> {
        Ok(self.today()?.year_month())
    }

    #[cfg(test)]
    pub async fn test_store(&self) -> Store {
        self.current_store().await
    }

    pub(crate) async fn current_store(&self) -> Store {
        self.store.read().await.clone()
    }

    pub async fn initialize_on_startup(&self) {
        let _operation = self.operation_gate.write().await;
        let result: Result<(), AppError> = async {
            let today = self.today()?;
            self.ensure_current_month_context_at_unlocked(today).await?;
            self.check_automatic_entries_at_unlocked(today).await?;
            Ok(())
        }
        .await;

        if let Err(error) = result {
            let mut status = self.startup_status.write().await;
            status.initialization = None;
            status.error = Some(error);
        }
    }

    pub async fn startup_status(&self) -> StartupStatusDto {
        let mut status = self.startup_status.write().await;
        if let Ok(current) = self.current_month() {
            let current = current.to_string();
            if status.current_month != current {
                status.current_month = current;
                status.initialization = None;
                status.error = None;
            }
        }
        status.clone()
    }

    pub(crate) async fn ensure_current_month_context_at_unlocked(
        &self,
        today: CalendarDate,
    ) -> Result<bool, AppError> {
        let month = today.year_month();
        {
            let status = self.startup_status.read().await;
            if status.current_month == month.to_string()
                && status.initialization.is_some()
                && status.error.is_none()
            {
                return Ok(false);
            }
        }

        if let Err(error) = self.ensure_default_settings_unlocked().await {
            let mut status = self.startup_status.write().await;
            status.current_month = month.to_string();
            status.initialization = None;
            status.error = Some(error.clone());
            return Err(error);
        }
        let normal_initialization = self
            .ensure_month_initialized_at_unlocked(
                month,
                month,
                InitializationTrigger::AppStartup,
                Vec::new(),
            )
            .await
            .and_then(|initialization| {
                initialization
                    .ok_or_else(|| AppError::business("SETUP_REQUIRED", "error.setup_required"))
            });
        // A missing rule rate must not block independent special allocations.
        let special_initialization = if normal_initialization
            .as_ref()
            .is_err_and(|error| error.error_code == "MISSING_EXCHANGE_RATE")
        {
            self.initialize_special_month_unlocked(month).await
        } else {
            Ok(0)
        };
        let mut status = self.startup_status.write().await;
        status.current_month = month.to_string();
        let special_count = match special_initialization {
            Ok(count) => count,
            Err(error) => {
                status.initialization = None;
                status.error = Some(error.clone());
                return Err(error);
            }
        };
        match normal_initialization {
            Ok(initialization) => {
                let changed = initialization.created_count > 0;
                status.initialization = Some(initialization);
                status.error = None;
                Ok(changed)
            }
            Err(error) => {
                status.initialization = None;
                status.error = Some(error.clone());
                if error.error_code == "MISSING_EXCHANGE_RATE" {
                    Ok(special_count > 0)
                } else {
                    Err(error)
                }
            }
        }
    }

    pub async fn get_settings(&self) -> Result<Option<SettingsDto>, AppError> {
        let _operation = self.operation_gate.read().await;
        self.current_store()
            .await
            .get_settings()
            .await
            .map_err(AppError::from)
            .map(|value| value.map(settings_dto))
    }

    pub async fn ensure_default_settings(&self) -> Result<SettingsDto, AppError> {
        let _operation = self.operation_gate.write().await;
        self.ensure_default_settings_unlocked()
            .await
            .map(settings_dto)
    }

    pub(crate) async fn ensure_default_settings_unlocked(
        &self,
    ) -> Result<StoredSettings, AppError> {
        let store = self.current_store().await;
        if let Some(settings) = store.get_settings().await.map_err(AppError::from)? {
            return Ok(settings);
        }

        let settings = Settings::new(
            CurrencyCode::new("CNY")
                .map_err(|error| AppError::from_domain(error, Some("baseCurrency")))?,
        )
        .map_err(|error| AppError::from_domain(error, None))?;
        store
            .create_settings(&settings, &timestamp())
            .await
            .map_err(AppError::from)
    }

    pub async fn save_settings(&self, input: SettingsInputDto) -> Result<SettingsDto, AppError> {
        let _operation = self.operation_gate.write().await;
        let settings = parse_settings(input)?;
        let timestamp = timestamp();
        let stored = if self
            .current_store()
            .await
            .get_settings()
            .await
            .map_err(AppError::from)?
            .is_some()
        {
            self.current_store()
                .await
                .update_settings(&settings, &timestamp, self.today()?)
                .await
        } else {
            self.current_store()
                .await
                .create_settings(&settings, &timestamp)
                .await
        }
        .map_err(AppError::from)?;

        Ok(settings_dto(stored))
    }

    pub async fn list_exchange_rates(&self) -> Result<Vec<ExchangeRateDto>, AppError> {
        let _operation = self.operation_gate.read().await;
        self.list_exchange_rates_unlocked().await
    }

    async fn list_exchange_rates_unlocked(&self) -> Result<Vec<ExchangeRateDto>, AppError> {
        let settings = self.require_settings().await?;
        let base = settings.value.base_currency().clone();
        self.current_store()
            .await
            .list_exchange_rates()
            .await
            .map_err(AppError::from)
            .map(|rates| {
                rates
                    .into_iter()
                    .map(|rate| exchange_rate_dto(rate, &base))
                    .collect()
            })
    }

    pub async fn upsert_exchange_rate(
        &self,
        input: ExchangeRateUpsertDto,
    ) -> Result<Vec<ExchangeRateDto>, AppError> {
        let _operation = self.operation_gate.write().await;
        let settings = self.require_settings().await?;
        let source = CurrencyCode::new(&input.currency)
            .map_err(|error| AppError::from_domain(error, Some("currency")))?;
        let exchange_rate =
            ExchangeRate::from_str(source, settings.value.base_currency().clone(), &input.rate)
                .map_err(|error| AppError::from_domain(error, Some("rate")))?;
        self.current_store()
            .await
            .upsert_exchange_rate(&exchange_rate, "MANUAL", Some(self.today()?), &timestamp())
            .await
            .map_err(AppError::from)?;
        self.list_exchange_rates_unlocked().await
    }

    pub async fn import_reference_rates(
        &self,
        input: ReferenceRateImportDto,
    ) -> Result<Vec<ExchangeRateDto>, AppError> {
        let _operation = self.operation_gate.write().await;
        let settings = self.require_settings().await?;
        let base = settings.value.base_currency().clone();
        let mut observations = HashMap::new();
        for observation in input.observations {
            let currency = CurrencyCode::new(&observation.currency)
                .map_err(|error| AppError::from_domain(error, Some("currency")))?;
            let rate = Decimal::from_str_exact(observation.euro_rate.trim()).map_err(|_| {
                AppError::validation(
                    "INVALID_REFERENCE_RATE",
                    "euroRate",
                    "error.invalid_exchange_rate",
                )
            })?;
            if rate <= Decimal::ZERO {
                return Err(AppError::validation(
                    "INVALID_REFERENCE_RATE",
                    "euroRate",
                    "error.invalid_exchange_rate",
                ));
            }
            let observed_on = parse_date(&observation.observed_on, "observedOn")?;
            observations.insert(currency, (rate, observed_on));
        }
        let reference_date = observations
            .values()
            .map(|(_, date)| *date)
            .max()
            .ok_or_else(|| {
                AppError::validation(
                    "REFERENCE_RATES_EMPTY",
                    "observations",
                    "error.reference_rates_empty",
                )
            })?;
        let base_per_euro = if base.as_str() == "EUR" {
            Decimal::ONE
        } else {
            let (rate, observed_on) = observations.get(&base).ok_or_else(|| {
                AppError::validation(
                    "REFERENCE_BASE_UNAVAILABLE",
                    "baseCurrency",
                    "error.reference_base_unavailable",
                )
            })?;
            if *observed_on != reference_date {
                return Err(AppError::validation(
                    "REFERENCE_BASE_STALE",
                    "baseCurrency",
                    "error.reference_base_stale",
                ));
            }
            *rate
        };
        let timestamp = timestamp();
        let mut currencies = BTreeSet::new();
        for value in input.currencies {
            currencies.insert(
                CurrencyCode::new(value)
                    .map_err(|error| AppError::from_domain(error, Some("currency")))?,
            );
        }
        let mut imported_rates = Vec::new();
        for currency in currencies {
            if currency == base {
                continue;
            }
            let source_per_euro = if currency.as_str() == "EUR" {
                Decimal::ONE
            } else {
                let (rate, observed_on) = observations.get(&currency).ok_or_else(|| {
                    AppError::validation(
                        "REFERENCE_CURRENCY_UNAVAILABLE",
                        "currency",
                        "error.reference_currency_unavailable",
                    )
                })?;
                if *observed_on != reference_date {
                    return Err(AppError::validation(
                        "REFERENCE_CURRENCY_STALE",
                        "currency",
                        "error.reference_currency_stale",
                    ));
                }
                *rate
            };
            let cross_rate = base_per_euro.checked_div(source_per_euro).ok_or_else(|| {
                AppError::business("ARITHMETIC_OVERFLOW", "error.arithmetic_overflow")
            })?;
            let rate = ExchangeRate::new(currency, base.clone(), cross_rate)
                .map_err(|error| AppError::from_domain(error, Some("rate")))?;
            imported_rates.push(rate);
        }
        self.current_store()
            .await
            .upsert_exchange_rates(
                &imported_rates,
                "ECB_REFERENCE",
                Some(reference_date),
                &timestamp,
            )
            .await
            .map_err(AppError::from)?;
        self.list_exchange_rates_unlocked().await
    }

    pub async fn delete_exchange_rate(&self, currency: String) -> Result<(), AppError> {
        let _operation = self.operation_gate.write().await;
        let currency = CurrencyCode::new(currency)
            .map_err(|error| AppError::from_domain(error, Some("currency")))?;
        self.current_store()
            .await
            .delete_exchange_rate(&currency)
            .await
            .map_err(AppError::from)
    }

    pub async fn list_plan_items(&self) -> Result<Vec<PlanItemDto>, AppError> {
        let _operation = self.operation_gate.read().await;
        self.current_store()
            .await
            .list_plan_items()
            .await
            .map_err(AppError::from)
            .map(|items| items.into_iter().map(plan_item_dto).collect())
    }

    pub async fn create_plan_item(&self, input: PlanItemInputDto) -> Result<PlanItemDto, AppError> {
        let _operation = self.operation_gate.write().await;
        let plan_item = self.plan_for_save(input, false, self.today()?).await?;
        let stored = self
            .current_store()
            .await
            .insert_plan_item(&plan_item, &timestamp())
            .await
            .map_err(AppError::from)?;
        Ok(plan_item_dto(stored))
    }

    pub async fn update_plan_item(&self, input: PlanItemInputDto) -> Result<PlanItemDto, AppError> {
        let _operation = self.operation_gate.write().await;
        let today = self.today()?;
        let plan_item = self.plan_for_save(input, true, today).await?;
        self.update_plan_and_automatic_policy_at_unlocked(&plan_item, today)
            .await
            .map(plan_item_dto)
    }

    pub async fn stop_plan_item(
        &self,
        input: StopPlanItemRequestDto,
    ) -> Result<PlanItemDto, AppError> {
        let _operation = self.operation_gate.write().await;
        let id = parse_uuid(&input.id, "id")?;
        let stored = self
            .current_store()
            .await
            .get_plan_item(id)
            .await
            .map_err(AppError::from)?;
        let end_date = parse_date(&input.end_date, "endDate")?;
        let value = &stored.value;
        let stopped = PlanItem::new(
            value.id(),
            value.name(),
            value.category(),
            value.amount(),
            value.currency().clone(),
            value.period_months(),
            value.start_date(),
            Some(end_date),
            value.recognition_mode(),
            value.note().map(str::to_owned),
        )
        .map_err(|error| AppError::from_domain(error, Some("endMonth")))?;
        self.update_plan_and_automatic_policy_at_unlocked(&stopped, self.today()?)
            .await
            .map(plan_item_dto)
    }

    pub async fn delete_plan_item(&self, id: String) -> Result<DeletePlanItemDto, AppError> {
        let _operation = self.operation_gate.write().await;
        let result = self
            .current_store()
            .await
            .delete_plan_item(parse_uuid(&id, "id")?)
            .await
            .map_err(AppError::from)?;
        Ok(delete_plan_item_dto(result))
    }

    pub async fn list_monthly_items(&self, month: String) -> Result<Vec<MonthlyItemDto>, AppError> {
        let _operation = self.operation_gate.read().await;
        let month = parse_month(&month, "month")?;
        Ok(self
            .current_store()
            .await
            .list_monthly_items(month)
            .await?
            .into_iter()
            .map(monthly_item_dto)
            .collect())
    }

    pub async fn list_annual_category_items(
        &self,
        year: String,
        category: String,
    ) -> Result<Vec<MonthlyItemDto>, AppError> {
        let _operation = self.operation_gate.read().await;
        if year.len() != 4 || year == "0000" || !year.bytes().all(|b| b.is_ascii_digit()) {
            return Err(AppError::from_domain(
                pfcm_domain::DomainError::InvalidYearMonth,
                Some("year"),
            ));
        }
        let category = Category::from_str(&category)
            .map_err(|error| AppError::from_domain(error, Some("category")))?;
        Ok(self
            .current_store()
            .await
            .list_annual_category_items(year, category)
            .await?
            .into_iter()
            .map(monthly_item_dto)
            .collect())
    }

    pub async fn create_manual_monthly_item(
        &self,
        input: ManualMonthlyItemInputDto,
    ) -> Result<MonthlyItemDto, AppError> {
        let _operation = self.operation_gate.write().await;
        let month = parse_month(&input.month, "month")?;
        let category = Category::from_str(&input.category)
            .map_err(|error| AppError::from_domain(error, Some("category")))?;
        let settings = self.require_settings().await?;
        let monthly = MonthlyItem::manual(
            Uuid::new_v4(),
            input.name,
            month,
            category,
            settings.value.base_currency().clone(),
            input.note,
        )
        .map_err(|error| AppError::from_domain(error, Some("name")))?;
        self.current_store()
            .await
            .insert_monthly_item(&monthly, &timestamp())
            .await
            .map_err(AppError::from)
            .map(monthly_item_dto)
    }

    pub async fn delete_manual_monthly_item(
        &self,
        input: DeleteManualMonthlyItemInputDto,
    ) -> Result<(), AppError> {
        let _operation = self.operation_gate.write().await;
        self.reject_loan_monthly_write(parse_uuid(&input.id, "id")?)
            .await?;
        self.current_store()
            .await
            .delete_manual_monthly_item(parse_uuid(&input.id, "id")?)
            .await
            .map_err(AppError::from)
    }

    pub async fn list_actual_entries(
        &self,
        monthly_item_id: String,
    ) -> Result<Vec<ActualEntryDto>, AppError> {
        let _operation = self.operation_gate.read().await;
        self.current_store()
            .await
            .list_actual_entries(parse_uuid(&monthly_item_id, "monthlyItemId")?)
            .await
            .map_err(AppError::from)
            .map(|entries| entries.into_iter().map(actual_entry_dto).collect())
    }

    pub async fn create_actual_entry(
        &self,
        input: ActualEntryInputDto,
    ) -> Result<ActualEntryDto, AppError> {
        let _operation = self.operation_gate.write().await;
        let monthly_item_id = parse_uuid(&input.monthly_item_id, "monthlyItemId")?;
        self.reject_loan_monthly_write(monthly_item_id).await?;
        let monthly = self
            .current_store()
            .await
            .get_monthly_item(monthly_item_id)
            .await
            .map_err(AppError::from)?;
        if !monthly.value.has_entry_source() {
            return Err(AppError::business(
                "DELETED_PLAN_CANNOT_ACCEPT_ENTRY",
                "error.deleted_plan_cannot_accept_entry",
            ));
        }
        let (entry, exchange_snapshot) = parse_actual_entry(
            input,
            Uuid::new_v4(),
            monthly.value.month(),
            monthly.value.currency(),
        )?;
        self.current_store()
            .await
            .insert_actual_entry(&entry, &exchange_snapshot, &timestamp())
            .await
            .map_err(AppError::from)
            .map(actual_entry_dto)
    }

    pub async fn update_actual_entry(
        &self,
        input: ActualEntryInputDto,
    ) -> Result<ActualEntryDto, AppError> {
        let _operation = self.operation_gate.write().await;
        let id = input
            .id
            .as_deref()
            .map(|value| parse_uuid(value, "id"))
            .transpose()?
            .ok_or_else(|| AppError::validation("ID_REQUIRED", "id", "error.id_required"))?;
        let monthly_item_id = parse_uuid(&input.monthly_item_id, "monthlyItemId")?;
        let existing = self
            .current_store()
            .await
            .get_actual_entry(id)
            .await
            .map_err(AppError::from)?;
        if existing.value.monthly_item_id() != monthly_item_id {
            return Err(AppError::validation(
                "ACTUAL_ENTRY_REPARENT_FORBIDDEN",
                "monthlyItemId",
                "error.actual_entry_reparent_forbidden",
            ));
        }
        self.reject_loan_monthly_write(monthly_item_id).await?;
        let monthly = self
            .current_store()
            .await
            .get_monthly_item(monthly_item_id)
            .await
            .map_err(AppError::from)?;
        let preserved_snapshot = existing.exchange_snapshot.clone();
        let input = ActualEntryInputDto {
            currency: preserved_snapshot.source_currency.to_string(),
            exchange_rate: preserved_snapshot.exchange_rate.decimal_string(),
            exchange_rate_source: preserved_snapshot.source.clone(),
            exchange_rate_observed_on: preserved_snapshot.observed_on.to_string(),
            exchange_rate_rebased_from_currency: None,
            exchange_rate_rebased_on: None,
            ..input
        };
        let (entry, mut exchange_snapshot) =
            parse_actual_entry(input, id, monthly.value.month(), monthly.value.currency())?;
        exchange_snapshot.source = preserved_snapshot.source;
        self.current_store()
            .await
            .update_actual_entry(&entry, &exchange_snapshot, &timestamp())
            .await
            .map_err(AppError::from)
            .map(actual_entry_dto)
    }

    pub async fn delete_actual_entry(&self, id: String) -> Result<(), AppError> {
        let _operation = self.operation_gate.write().await;
        let existing = self
            .current_store()
            .await
            .get_actual_entry(parse_uuid(&id, "id")?)
            .await
            .map_err(AppError::from)?;
        self.reject_loan_monthly_write(existing.value.monthly_item_id())
            .await?;
        self.current_store()
            .await
            .delete_actual_entry(parse_uuid(&id, "id")?)
            .await
            .map_err(AppError::from)
    }

    pub async fn update_monthly_note(
        &self,
        input: MonthlyNoteInputDto,
    ) -> Result<MonthlyItemDto, AppError> {
        let _operation = self.operation_gate.write().await;
        self.current_store()
            .await
            .update_monthly_note(
                parse_uuid(&input.id, "id")?,
                input.note.as_deref(),
                &timestamp(),
            )
            .await
            .map_err(AppError::from)
            .map(monthly_item_dto)
    }

    pub async fn list_existing_months(&self) -> Result<Vec<String>, AppError> {
        let _operation = self.operation_gate.read().await;
        self.current_store()
            .await
            .list_existing_months()
            .await
            .map_err(AppError::from)
            .map(|months| months.into_iter().map(|month| month.to_string()).collect())
    }

    pub async fn month_analytics(&self, month: String) -> Result<MonthAnalyticsDto, AppError> {
        let _operation = self.operation_gate.read().await;
        let month = parse_month(&month, "month")?;
        let settings = self.require_settings().await?;
        let items = self
            .current_store()
            .await
            .list_monthly_items(month)
            .await
            .map_err(AppError::from)?
            .into_iter()
            .map(|stored| stored.value)
            .collect::<Vec<_>>();
        Ok(build_month_analytics(
            month,
            settings.value.base_currency().as_str(),
            &items,
        ))
    }

    async fn history_items(
        &self,
    ) -> Result<std::collections::BTreeMap<YearMonth, Vec<MonthlyItem>>, AppError> {
        let store = self.current_store().await;
        let mut tx = store
            .pool()
            .begin()
            .await
            .map_err(crate::infrastructure::StoreError::from)?;
        let mut months = std::collections::BTreeMap::new();
        for month in Store::list_existing_months_on(&mut tx)
            .await
            .map_err(AppError::from)?
        {
            months.insert(month, Vec::new());
        }
        for item in Store::list_history_monthly_items_on(&mut tx)
            .await
            .map_err(AppError::from)?
        {
            months
                .entry(item.value.month())
                .or_default()
                .push(item.value);
        }
        tx.commit()
            .await
            .map_err(crate::infrastructure::StoreError::from)?;
        Ok(months)
    }

    pub async fn history_analytics(&self) -> Result<HistoryAnalyticsDto, AppError> {
        let _operation = self.operation_gate.read().await;
        let settings = self.require_settings().await?;
        let months = self
            .history_items()
            .await?
            .into_iter()
            .map(|(month, items)| {
                build_month_analytics(month, settings.value.base_currency().as_str(), &items)
            })
            .collect();
        Ok(HistoryAnalyticsDto { months })
    }

    pub async fn history_summary(&self) -> Result<HistorySummaryDto, AppError> {
        let _operation = self.operation_gate.read().await;
        let settings = self.require_settings().await?;
        let months = self
            .history_items()
            .await?
            .into_iter()
            .map(|(month, items)| {
                build_month_summary(month, settings.value.base_currency().as_str(), &items)
            })
            .collect();
        Ok(HistorySummaryDto { months })
    }

    pub async fn budget_projection(&self) -> Result<BudgetProjectionDto, AppError> {
        let _operation = self.operation_gate.read().await;
        let target_month = self
            .current_month()?
            .next_month()
            .map_err(|e| AppError::from_domain(e, None))?;
        self.budget_for_month(target_month)
            .await
            .map_err(|error| error.with_param("targetMonth", target_month.to_string()))
    }

    async fn budget_for_month(
        &self,
        target_month: YearMonth,
    ) -> Result<BudgetProjectionDto, AppError> {
        let settings = self.require_settings().await?;
        let store = self.current_store().await;
        let mut read = store
            .pool()
            .begin()
            .await
            .map_err(crate::infrastructure::StoreError::from)?;
        let plans = Store::list_plan_items_on(&mut read).await?;
        let rates =
            Store::plan_exchange_rates_on(&mut read, settings.value.base_currency()).await?;
        read.commit()
            .await
            .map_err(crate::infrastructure::StoreError::from)?;
        let inputs = plans
            .iter()
            .map(|stored| {
                let plan_item = &stored.value;
                let exchange_rate = rates
                    .get(plan_item.currency())
                    .ok_or_else(|| missing_rate_error(plan_item.currency()))?;
                Ok(ProjectionInput {
                    plan_item,
                    exchange_rate,
                })
            })
            .collect::<Result<Vec<_>, AppError>>()?;
        let result = calculate_budget_projection(
            target_month,
            settings.value.base_currency().clone(),
            &inputs,
        )
        .map_err(|error| AppError::from_domain(error, None))?;
        let recurring_expenses = result.projected_expenses();
        let special_allocations = self.special_month_projection_unlocked(target_month).await?;
        let special_expenses = special_allocations
            .iter()
            .try_fold(Amount::zero(), |total, (_, amount)| {
                total.checked_add(*amount)
            })
            .map_err(|error| AppError::from_domain(error, None))?;
        let result = result
            .with_expense_allocations(&special_allocations)
            .map_err(|error| AppError::from_domain(error, None))?;
        let loans = self.loan_month_summary_unlocked(target_month).await?;
        if loans.plan_review_required_count > 0 {
            return Err(AppError::business(
                "LOAN_PLAN_REVIEW_REQUIRED",
                "error.loan_plan_review_required",
            ));
        }
        let loan_expense: Amount = loans
            .planned_borrow_fees
            .parse()
            .map_err(|e| AppError::from_domain(e, None))?;
        let loan_income: Amount = loans
            .planned_lent_fees
            .parse()
            .map_err(|e| AppError::from_domain(e, None))?;
        let result = result
            .with_loan_charges(loan_income, loan_expense)
            .map_err(|e| AppError::from_domain(e, None))?;
        let projected_cash_net = projected_cash_net(
            result.projected_savings(),
            &loans.planned_borrow_amount,
            &loans.planned_lent_amount,
        )?;
        Ok(BudgetProjectionDto {
            target_month: target_month.to_string(),
            base_currency: result.base_currency().to_string(),
            stable_income: result.stable_income().decimal_string(),
            variable_income: result.variable_income().decimal_string(),
            essential_expenses: result.essential_expenses().decimal_string(),
            fixed_commitments: result.fixed_commitments().decimal_string(),
            discretionary_budget: result.discretionary_budget().decimal_string(),
            projected_income: result.projected_income().decimal_string(),
            projected_expenses: result.projected_expenses().decimal_string(),
            recurring_expenses: recurring_expenses.decimal_string(),
            special_expenses: special_expenses.decimal_string(),
            loan_fee_expenses: loan_expense.decimal_string(),
            loan_fee_income: loan_income.decimal_string(),
            loan_amount_due: loans.planned_borrow_amount,
            loan_amount_receivable: loans.planned_lent_amount,
            projected_cash_net,
            projected_savings: result.projected_savings().decimal_string(),
            projected_savings_rate_percent: result
                .projected_savings_rate()
                .map(|ratio| format_decimal(ratio.as_decimal() * Decimal::ONE_HUNDRED, 2)),
            fixed_commitment_ratio_percent: result
                .fixed_commitment_ratio()
                .map(|ratio| format_decimal(ratio.as_decimal() * Decimal::ONE_HUNDRED, 2)),
            stable_income_coverage_ratio: result
                .stable_income_coverage_ratio()
                .map(|ratio| format_decimal(ratio.as_decimal(), 2)),
        })
    }

    pub async fn initialization_status(
        &self,
        month: String,
    ) -> Result<MonthInitializationStatusDto, AppError> {
        let _operation = self.operation_gate.read().await;
        let month = parse_month(&month, "month")?;
        let item_count = self
            .current_store()
            .await
            .count_monthly_items(month)
            .await
            .map_err(AppError::from)?;
        Ok(MonthInitializationStatusDto {
            month: month.to_string(),
            initialized: item_count > 0,
            item_count,
        })
    }

    pub async fn preview_month(
        &self,
        input: InitializeMonthInputDto,
    ) -> Result<MonthPreviewDto, AppError> {
        let _operation = self.operation_gate.read().await;
        let month = parse_month(&input.month, "month")?;
        let current = self.current_month()?;
        let store = self.current_store().await;
        let mut read = store
            .pool()
            .begin()
            .await
            .map_err(crate::infrastructure::StoreError::from)?;
        let settings = Store::get_settings_on(&mut read)
            .await?
            .ok_or_else(|| AppError::business("SETUP_REQUIRED", "error.setup_required"))?;
        let prepared = PreparedMonth::read_on(
            &mut read,
            month,
            settings.value.base_currency(),
            input.rate_overrides,
        )
        .await?;
        let preview = prepared.preview_on(&mut read, current).await?;
        read.commit()
            .await
            .map_err(crate::infrastructure::StoreError::from)?;
        Ok(preview)
    }

    pub async fn initialize_month(
        &self,
        input: InitializeMonthInputDto,
    ) -> Result<InitializeMonthDto, AppError> {
        let _operation = self.operation_gate.write().await;
        let month = parse_month(&input.month, "month")?;
        let current = self.current_month()?;
        if month != current && !input.confirmed {
            return Err(AppError::business(
                "MONTH_INITIALIZATION_CONFIRMATION_REQUIRED",
                "error.month_initialization_confirmation_required",
            )
            .with_param("month", month.to_string()));
        }
        let initialization = self
            .ensure_month_initialized_at_unlocked(
                month,
                current,
                InitializationTrigger::Explicit,
                input.rate_overrides,
            )
            .await?
            .ok_or_else(|| AppError::business("SETUP_REQUIRED", "error.setup_required"))?;
        if month == current {
            let mut status = self.startup_status.write().await;
            status.current_month = month.to_string();
            status.initialization = Some(initialization.clone());
            status.error = None;
        }
        Ok(initialization)
    }

    pub(crate) async fn require_settings(&self) -> Result<StoredSettings, AppError> {
        self.current_store()
            .await
            .get_settings()
            .await
            .map_err(AppError::from)?
            .ok_or_else(|| AppError::business("SETUP_REQUIRED", "error.setup_required"))
    }

    async fn plan_for_save(
        &self,
        input: PlanItemInputDto,
        id_required: bool,
        today: CalendarDate,
    ) -> Result<PlanItem, AppError> {
        let settings = self.require_settings().await?;
        let plan = parse_plan_item(input, id_required)?;
        let base = settings.value.base_currency();
        let mut connection = self
            .current_store()
            .await
            .acquire()
            .await
            .map_err(AppError::from)?;
        let rate = Store::get_exchange_rate_on(&mut connection, plan.currency(), base)
            .await?
            .ok_or_else(|| missing_rate_error(plan.currency()))?;
        // Both projections must fit before writing. A payment due next month
        // can overflow even when its monthly equivalent fits.
        let target = today
            .year_month()
            .next_month()
            .map_err(|e| AppError::from_domain(e, None))?;
        monthly_equivalent(&plan, target, &rate, base)
            .and_then(|_| recognized_amount(&plan, target, &rate, base))
            .map_err(|e| AppError::from_domain(e, Some("plannedAmount")))?;
        Ok(plan)
    }

    async fn ensure_month_initialized_at_unlocked(
        &self,
        month: YearMonth,
        current: YearMonth,
        trigger: InitializationTrigger,
        rate_overrides: Vec<RateOverrideDto>,
    ) -> Result<Option<InitializeMonthDto>, AppError> {
        if trigger != InitializationTrigger::Explicit && month != current {
            return Err(AppError::business(
                "AUTOMATIC_INITIALIZATION_CURRENT_MONTH_ONLY",
                "error.automatic_initialization_current_month_only",
            ));
        }

        let store = self.current_store().await;
        let mut connection = store
            .pool()
            .begin_with("BEGIN IMMEDIATE")
            .await
            .map_err(|error| AppError::from(crate::infrastructure::StoreError::from(error)))?;

        let result = async {
            let Some(settings) = Store::get_settings_on(&mut connection)
                .await
                .map_err(AppError::from)?
            else {
                return Ok(None);
            };
            let prepared = PreparedMonth::read_on(
                &mut connection,
                month,
                settings.value.base_currency(),
                rate_overrides,
            )
            .await?;
            Ok(Some(prepared.apply_on(&mut connection, current).await?))
        }
        .await;

        match result {
            Ok(value) => {
                connection.commit().await.map_err(|error| {
                    AppError::from(crate::infrastructure::StoreError::from(error))
                })?;
                Ok(value)
            }
            Err(error) => {
                let _ = connection.rollback().await;
                Err(error)
            }
        }
    }
}

/// Principal totals may span many contracts. They are derived amounts,
/// not individual entries constrained to a signed SQLite integer.
pub(super) fn projected_cash_net(
    savings: pfcm_domain::SignedAmount,
    principal_due: &str,
    principal_receivable: &str,
) -> Result<String, AppError> {
    let principal = |value: &str| {
        Decimal::from_str_exact(value)
            .map_err(|_| AppError::from_domain(pfcm_domain::DomainError::InvalidAmount, None))
    };
    let due = principal(principal_due)?;
    let receivable = principal(principal_receivable)?;
    let cash = savings
        .as_decimal()
        .checked_sub(due)
        .and_then(|value| value.checked_add(receivable))
        .ok_or_else(|| AppError::from_domain(pfcm_domain::DomainError::ArithmeticOverflow, None))?;
    pfcm_domain::SignedAmount::from_decimal(cash)
        .map(pfcm_domain::SignedAmount::decimal_string)
        .map_err(|error| AppError::from_domain(error, None))
}

fn parse_settings(input: SettingsInputDto) -> Result<Settings, AppError> {
    Settings::with_auto_update_exchange_rates(
        CurrencyCode::new(&input.base_currency)
            .map_err(|error| AppError::from_domain(error, Some("baseCurrency")))?,
        input.auto_update_exchange_rates,
    )
    .map_err(|error| AppError::from_domain(error, None))
}

fn parse_plan_item(input: PlanItemInputDto, id_required: bool) -> Result<PlanItem, AppError> {
    let id = match input.id.as_deref() {
        Some(id) => parse_uuid(id, "id")?,
        None if id_required => {
            return Err(AppError::validation(
                "ID_REQUIRED",
                "id",
                "error.id_required",
            ));
        }
        None => Uuid::new_v4(),
    };
    PlanItem::new(
        id,
        input.name,
        Category::from_str(&input.category)
            .map_err(|error| AppError::from_domain(error, Some("category")))?,
        Amount::from_str(&input.planned_amount)
            .map_err(|error| AppError::from_domain(error, Some("plannedAmount")))?,
        CurrencyCode::new(&input.currency)
            .map_err(|error| AppError::from_domain(error, Some("currency")))?,
        input.period_months,
        parse_date(&input.start_date, "startDate")?,
        input
            .end_date
            .as_deref()
            .map(|date| parse_date(date, "endDate"))
            .transpose()?,
        RecognitionMode::from_str(&input.recognition_mode)
            .map_err(|error| AppError::from_domain(error, Some("recognitionMode")))?,
        input.note,
    )
    .map_err(|error| AppError::from_domain(error, None))
}

pub(crate) fn parse_actual_entry(
    input: ActualEntryInputDto,
    id: Uuid,
    month: YearMonth,
    base_currency: &CurrencyCode,
) -> Result<(ActualEntry, ActualEntryExchangeSnapshot), AppError> {
    let source_amount = Amount::from_str(&input.amount)
        .map_err(|error| AppError::from_domain(error, Some("amount")))?;
    let source_currency = CurrencyCode::new(&input.currency)
        .map_err(|error| AppError::from_domain(error, Some("currency")))?;
    let exchange_rate = ExchangeRate::from_str(
        source_currency.clone(),
        base_currency.clone(),
        &input.exchange_rate,
    )
    .map_err(|error| AppError::from_domain(error, Some("exchangeRate")))?;
    let exchange_rate_source = if source_currency == *base_currency {
        "BASE_CURRENCY".to_owned()
    } else {
        match input.exchange_rate_source.as_str() {
            "ECB_REFERENCE" | "MANUAL" => input.exchange_rate_source,
            _ => {
                return Err(AppError::validation(
                    "INVALID_EXCHANGE_RATE_SOURCE",
                    "exchangeRateSource",
                    "error.invalid_exchange_rate_source",
                ));
            }
        }
    };
    let observed_on = parse_date(&input.exchange_rate_observed_on, "exchangeRateObservedOn")?;
    let invalid_derivation = || {
        AppError::validation(
            "INVALID_EXCHANGE_RATE_DERIVATION",
            "exchangeRateRebasedOn",
            "error.invalid_exchange_rate_derivation",
        )
    };
    let derivation = ExchangeRateDerivation::from_parts(
        input.exchange_rate_rebased_from_currency,
        input.exchange_rate_rebased_on,
    )
    .map_err(|_| invalid_derivation())?;
    if derivation.as_ref().is_some_and(|derived| {
        exchange_rate_source != "MANUAL"
            || &derived.from_base_currency == base_currency
            || derived.rebased_on != observed_on
    }) {
        return Err(invalid_derivation());
    }
    let converted = source_amount
        .as_decimal()
        .checked_mul(exchange_rate.value())
        .ok_or_else(|| AppError::business("ARITHMETIC_OVERFLOW", "error.arithmetic_overflow"))?;
    let amount = Amount::from_decimal(converted)
        .map_err(|error| AppError::from_domain(error, Some("amount")))?;
    let entry = ActualEntry::new(
        id,
        parse_uuid(&input.monthly_item_id, "monthlyItemId")?,
        month,
        parse_date(&input.occurred_on, "occurredOn")?,
        ActualEntryEffect::from_str(&input.effect)
            .map_err(|error| AppError::from_domain(error, Some("effect")))?,
        amount,
        ActualEntryOrigin::User,
        input.note,
    )
    .map_err(|error| AppError::from_domain(error, None))?
    .with_detail_group(input.detail_group);
    Ok((
        entry,
        ActualEntryExchangeSnapshot {
            source_amount,
            source_currency,
            exchange_rate,
            source: exchange_rate_source,
            observed_on,
            derivation,
        },
    ))
}

pub(crate) fn parse_month(value: &str, field: &str) -> Result<YearMonth, AppError> {
    YearMonth::from_str(value).map_err(|error| AppError::from_domain(error, Some(field)))
}

pub(crate) fn parse_date(value: &str, field: &str) -> Result<CalendarDate, AppError> {
    CalendarDate::from_str(value).map_err(|error| AppError::from_domain(error, Some(field)))
}

pub(crate) fn parse_uuid(value: &str, field: &str) -> Result<Uuid, AppError> {
    Uuid::parse_str(value)
        .map_err(|_| AppError::validation("INVALID_UUID", field, "error.invalid_uuid"))
}

#[cfg(test)]
pub(crate) fn current_natural_date() -> Result<CalendarDate, AppError> {
    SystemClock.today()
}

pub(crate) fn timestamp() -> String {
    Utc::now().to_rfc3339()
}

pub(crate) fn missing_rate_error(currency: &CurrencyCode) -> AppError {
    AppError::business("MISSING_EXCHANGE_RATE", "error.missing_exchange_rate")
        .with_param("currency", currency.to_string())
}

fn settings_dto(stored: StoredSettings) -> SettingsDto {
    SettingsDto {
        base_currency: stored.value.base_currency().to_string(),
        auto_update_exchange_rates: stored.value.auto_update_exchange_rates(),
        created_at: stored.created_at,
        updated_at: stored.updated_at,
    }
}

fn exchange_rate_dto(stored: StoredExchangeRate, base: &CurrencyCode) -> ExchangeRateDto {
    ExchangeRateDto {
        currency: stored.currency.to_string(),
        base_currency: base.to_string(),
        rate: stored.exchange_rate.decimal_string(),
        is_base_currency: &stored.currency == base,
        source: stored.source,
        observed_on: stored.observed_on.map(|date| date.to_string()),
        rebased_from_currency: stored
            .derivation
            .as_ref()
            .map(|derived| derived.from_base_currency.to_string()),
        rebased_on: stored
            .derivation
            .map(|derived| derived.rebased_on.to_string()),
        plan_reference_count: stored.plan_reference_count,
        updated_at: stored.updated_at,
    }
}

fn plan_item_dto(stored: StoredPlanItem) -> PlanItemDto {
    let value = stored.value;
    PlanItemDto {
        id: value.id().to_string(),
        name: value.name().to_owned(),
        category: value.category().code().to_owned(),
        flow_type: value.flow_type().code().to_owned(),
        planned_amount: value.amount().decimal_string(),
        currency: value.currency().to_string(),
        period_months: value.period_months(),
        start_date: value.start_date().to_string(),
        end_date: value.end_date().map(|date| date.to_string()),
        recognition_mode: value.recognition_mode().code().to_owned(),
        note: value.note().map(str::to_owned),
        created_at: stored.created_at,
        updated_at: stored.updated_at,
        history_month_count: stored.history_month_count,
    }
}

pub(crate) fn monthly_item_dto(stored: StoredMonthlyItem) -> MonthlyItemDto {
    let value = stored.value;
    let actual = value.actual_amount();
    let has_plan_baseline = value.has_plan_baseline();
    let variance_amount = actual
        .filter(|_| has_plan_baseline)
        .and_then(|actual| {
            actual
                .as_decimal()
                .checked_sub(value.planned_amount().as_decimal())
        })
        .map(|variance| format_decimal(variance, 2));
    let completion_rate_percent = actual.filter(|_| has_plan_baseline).and_then(|actual| {
        let planned = value.planned_amount().as_decimal();
        if planned.is_zero() {
            None
        } else {
            Some(format_decimal(
                actual
                    .as_decimal()
                    .checked_div(planned)?
                    .checked_mul(Decimal::ONE_HUNDRED)?,
                2,
            ))
        }
    });
    let variance_effect = match actual.filter(|_| has_plan_baseline) {
        None => "UNKNOWN",
        Some(actual) if actual.as_decimal() == value.planned_amount().as_decimal() => "ON_PLAN",
        Some(actual) if value.flow_type() == pfcm_domain::FlowType::Income => {
            if actual.as_decimal() > value.planned_amount().as_decimal() {
                "FAVORABLE"
            } else {
                "UNFAVORABLE"
            }
        }
        Some(actual) => {
            if actual.as_decimal() < value.planned_amount().as_decimal() {
                "FAVORABLE"
            } else {
                "UNFAVORABLE"
            }
        }
    };
    MonthlyItemDto {
        id: value.id().to_string(),
        source_loan_id: stored.source_loan_id.map(|id| id.to_string()),
        has_plan_baseline,
        can_add_entry: stored.source_loan_id.is_none() && value.has_entry_source(),
        source_plan_item_id: value.source_plan_item_id().map(|id| id.to_string()),
        source_special_project_id: value.source_special_project_id().map(|id| id.to_string()),
        source_special_allocation_id: value
            .source_special_allocation_id()
            .map(|id| id.to_string()),
        item_name: value.item_name().to_owned(),
        month: value.month().to_string(),
        category: value.category().code().to_owned(),
        flow_type: value.flow_type().code().to_owned(),
        recognition_mode: value.recognition_mode().code().to_owned(),
        item_source: value.item_source().code().to_owned(),
        item_origin: value.item_origin().code().to_owned(),
        scheduled_date: value.scheduled_date().map(|date| date.to_string()),
        planned_amount: value.planned_amount().decimal_string(),
        actual_amount: actual.map(pfcm_domain::SignedAmount::decimal_string),
        actual_entry_count: value.actual_entry_count(),
        variance_amount,
        completion_rate_percent,
        variance_effect: variance_effect.to_owned(),
        currency: value.currency().to_string(),
        note: value.note().map(str::to_owned),
        created_at: stored.created_at,
        updated_at: stored.updated_at,
    }
}

pub(crate) fn actual_entry_dto(stored: StoredActualEntry) -> ActualEntryDto {
    let value = stored.value;
    let snapshot = stored.exchange_snapshot;
    ActualEntryDto {
        id: value.id().to_string(),
        monthly_item_id: value.monthly_item_id().to_string(),
        occurred_on: value.occurred_on().to_string(),
        effect: value.effect().code().to_owned(),
        amount: value.amount().decimal_string(),
        source_amount: snapshot.source_amount.decimal_string(),
        source_currency: snapshot.source_currency.to_string(),
        exchange_rate: snapshot.exchange_rate.decimal_string(),
        exchange_rate_source: snapshot.source,
        exchange_rate_observed_on: snapshot.observed_on.to_string(),
        exchange_rate_rebased_from_currency: snapshot
            .derivation
            .as_ref()
            .map(|derived| derived.from_base_currency.to_string()),
        exchange_rate_rebased_on: snapshot
            .derivation
            .map(|derived| derived.rebased_on.to_string()),
        origin: value.origin().code().to_owned(),
        detail_group: value.detail_group().map(str::to_owned),
        note: value.note().map(str::to_owned),
        created_at: stored.created_at,
        updated_at: stored.updated_at,
    }
}

fn format_decimal(mut value: Decimal, scale: u32) -> String {
    value = value.round_dp_with_strategy(scale, RoundingStrategy::MidpointAwayFromZero);
    value.rescale(scale);
    value.to_string()
}

fn delete_plan_item_dto(result: DeletePlanResult) -> DeletePlanItemDto {
    DeletePlanItemDto {
        plan_item_id: result.plan_item_id.to_string(),
        detached_monthly_items: result.detached_monthly_items,
    }
}
