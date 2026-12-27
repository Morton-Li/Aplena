use std::str::FromStr;

use pfcm_domain::{
    Amount, CalendarDate, Category, CurrencyCode, ExchangeRate, PlanItem, ProjectionInput,
    RecognitionMode, YearMonth, calculate_budget_projection as project_budget, is_effective_in,
    monthly_equivalent, recognized_amount, scheduled_date_for_month,
};
use rust_decimal::{Decimal, RoundingStrategy};
use uuid::Uuid;

use tauri::State;

use super::{
    automatic::{
        AutomaticCheckDto, AutomaticOccurrenceDto, AutomaticPolicyDto, AutomaticPolicyInputDto,
        ResolveAutomaticEntryConflictInputDto, next_automatic_date, parse_automatic_first_date,
    },
    dto::{
        ActualEntryDto, ActualEntryInputDto, BudgetProjectionDto, BudgetProjectionRequestDto,
        DeleteManualMonthlyItemInputDto, DeletePlanItemDto, DomainContractDto, EnumOptionDto,
        ExchangeRateDto, ExchangeRateInputDto, ExchangeRateUpsertDto, HistoryAnalyticsDto,
        HistorySummaryDto, InitializeMonthDto, InitializeMonthInputDto, ManualMonthlyItemInputDto,
        MonthAnalyticsDto, MonthInitializationStatusDto, MonthPreviewDto, MonthlyItemDto,
        MonthlyNoteInputDto, PlanItemDto, PlanItemInputDto, PlanPreviewDto, PlanPreviewRequestDto,
        ReferenceRateImportDto, SettingsDto, SettingsInputDto, StartupStatusDto,
        StopPlanItemRequestDto,
    },
    error::AppError,
    service::FinanceService,
    specials::{
        ArchiveSpecialProjectInputDto, SpecialActualEntryInputDto, SpecialAllocationDto,
        SpecialAllocationInputDto, SpecialProjectDetailDto, SpecialProjectDto,
        SpecialProjectInputDto,
    },
};

#[tauri::command]
pub async fn list_automatic_entry_policies(
    service: State<'_, FinanceService>,
) -> Result<Vec<AutomaticPolicyDto>, AppError> {
    service.list_automatic_entry_policies().await
}

#[tauri::command]
pub async fn save_automatic_entry_policy(
    service: State<'_, FinanceService>,
    input: AutomaticPolicyInputDto,
) -> Result<AutomaticPolicyDto, AppError> {
    service.save_automatic_entry_policy(input).await
}

#[tauri::command]
pub async fn check_automatic_entries(
    service: State<'_, FinanceService>,
) -> Result<AutomaticCheckDto, AppError> {
    service.check_automatic_entries().await
}

#[tauri::command]
pub async fn list_automatic_occurrences(
    service: State<'_, FinanceService>,
    month: Option<String>,
) -> Result<Vec<AutomaticOccurrenceDto>, AppError> {
    service.list_automatic_occurrences(month).await
}

#[tauri::command]
pub async fn resolve_automatic_entry_conflict(
    service: State<'_, FinanceService>,
    input: ResolveAutomaticEntryConflictInputDto,
) -> Result<AutomaticOccurrenceDto, AppError> {
    service.resolve_automatic_entry_conflict(input).await
}

#[tauri::command]
pub async fn list_special_projects(
    service: State<'_, FinanceService>,
) -> Result<Vec<SpecialProjectDto>, AppError> {
    service.list_special_projects().await
}

#[tauri::command]
pub async fn save_special_project(
    service: State<'_, FinanceService>,
    input: SpecialProjectInputDto,
) -> Result<SpecialProjectDto, AppError> {
    service.save_special_project(input).await
}

#[tauri::command]
pub async fn archive_special_project(
    service: State<'_, FinanceService>,
    input: ArchiveSpecialProjectInputDto,
) -> Result<SpecialProjectDto, AppError> {
    service.archive_special_project(input).await
}

#[tauri::command]
pub async fn get_special_project(
    service: State<'_, FinanceService>,
    id: String,
) -> Result<SpecialProjectDetailDto, AppError> {
    service.get_special_project(id).await
}

#[tauri::command]
pub async fn save_special_allocation(
    service: State<'_, FinanceService>,
    input: SpecialAllocationInputDto,
) -> Result<SpecialAllocationDto, AppError> {
    service.save_special_allocation(input).await
}

#[tauri::command]
pub async fn delete_special_allocation(
    service: State<'_, FinanceService>,
    id: String,
) -> Result<(), AppError> {
    service.delete_special_allocation(id).await
}

#[tauri::command]
pub async fn create_special_actual_entry(
    service: State<'_, FinanceService>,
    input: SpecialActualEntryInputDto,
) -> Result<ActualEntryDto, AppError> {
    service.create_special_actual_entry(input).await
}

#[tauri::command]
pub async fn get_startup_status(
    service: State<'_, FinanceService>,
) -> Result<StartupStatusDto, AppError> {
    Ok(service.startup_status().await)
}

#[tauri::command]
pub async fn get_settings(
    service: State<'_, FinanceService>,
) -> Result<Option<SettingsDto>, AppError> {
    service.get_settings().await
}

#[tauri::command]
pub async fn ensure_default_settings(
    service: State<'_, FinanceService>,
) -> Result<SettingsDto, AppError> {
    service.ensure_default_settings().await
}

#[tauri::command]
pub async fn save_settings(
    service: State<'_, FinanceService>,
    input: SettingsInputDto,
) -> Result<SettingsDto, AppError> {
    service.save_settings(input).await
}

#[tauri::command]
pub async fn list_exchange_rates(
    service: State<'_, FinanceService>,
) -> Result<Vec<ExchangeRateDto>, AppError> {
    service.list_exchange_rates().await
}

#[tauri::command]
pub async fn upsert_exchange_rate(
    service: State<'_, FinanceService>,
    input: ExchangeRateUpsertDto,
) -> Result<Vec<ExchangeRateDto>, AppError> {
    service.upsert_exchange_rate(input).await
}

#[tauri::command]
pub async fn import_reference_rates(
    service: State<'_, FinanceService>,
    input: ReferenceRateImportDto,
) -> Result<Vec<ExchangeRateDto>, AppError> {
    service.import_reference_rates(input).await
}

#[tauri::command]
pub async fn delete_exchange_rate(
    service: State<'_, FinanceService>,
    currency: String,
) -> Result<(), AppError> {
    service.delete_exchange_rate(currency).await
}

#[tauri::command]
pub async fn list_plan_items(
    service: State<'_, FinanceService>,
) -> Result<Vec<PlanItemDto>, AppError> {
    service.list_plan_items().await
}

#[tauri::command]
pub async fn create_plan_item(
    service: State<'_, FinanceService>,
    input: PlanItemInputDto,
) -> Result<PlanItemDto, AppError> {
    service.create_plan_item(input).await
}

#[tauri::command]
pub async fn update_plan_item(
    service: State<'_, FinanceService>,
    input: PlanItemInputDto,
) -> Result<PlanItemDto, AppError> {
    service.update_plan_item(input).await
}

#[tauri::command]
pub async fn stop_plan_item(
    service: State<'_, FinanceService>,
    input: StopPlanItemRequestDto,
) -> Result<PlanItemDto, AppError> {
    service.stop_plan_item(input).await
}

#[tauri::command]
pub async fn delete_plan_item(
    service: State<'_, FinanceService>,
    id: String,
) -> Result<DeletePlanItemDto, AppError> {
    service.delete_plan_item(id).await
}

#[tauri::command]
pub async fn list_monthly_items(
    service: State<'_, FinanceService>,
    month: String,
) -> Result<Vec<MonthlyItemDto>, AppError> {
    service.list_monthly_items(month).await
}

#[tauri::command]
pub async fn list_annual_category_items(
    service: State<'_, FinanceService>,
    year: String,
    category: String,
) -> Result<Vec<MonthlyItemDto>, AppError> {
    service.list_annual_category_items(year, category).await
}

#[tauri::command]
pub async fn list_annual_flow_items(
    service: State<'_, FinanceService>,
    year: String,
    flow_type: String,
) -> Result<Vec<MonthlyItemDto>, AppError> {
    service.list_annual_flow_items(year, flow_type).await
}

#[tauri::command]
pub async fn create_manual_monthly_item(
    service: State<'_, FinanceService>,
    input: ManualMonthlyItemInputDto,
) -> Result<MonthlyItemDto, AppError> {
    service.create_manual_monthly_item(input).await
}

#[tauri::command]
pub async fn delete_manual_monthly_item(
    service: State<'_, FinanceService>,
    input: DeleteManualMonthlyItemInputDto,
) -> Result<(), AppError> {
    service.delete_manual_monthly_item(input).await
}

#[tauri::command]
pub async fn list_actual_entries(
    service: State<'_, FinanceService>,
    monthly_item_id: String,
) -> Result<Vec<ActualEntryDto>, AppError> {
    service.list_actual_entries(monthly_item_id).await
}

#[tauri::command]
pub async fn create_actual_entry(
    service: State<'_, FinanceService>,
    input: ActualEntryInputDto,
) -> Result<ActualEntryDto, AppError> {
    service.create_actual_entry(input).await
}

#[tauri::command]
pub async fn update_actual_entry(
    service: State<'_, FinanceService>,
    input: ActualEntryInputDto,
) -> Result<ActualEntryDto, AppError> {
    service.update_actual_entry(input).await
}

#[tauri::command]
pub async fn delete_actual_entry(
    service: State<'_, FinanceService>,
    id: String,
) -> Result<(), AppError> {
    service.delete_actual_entry(id).await
}

#[tauri::command]
pub async fn update_monthly_note(
    service: State<'_, FinanceService>,
    input: MonthlyNoteInputDto,
) -> Result<MonthlyItemDto, AppError> {
    service.update_monthly_note(input).await
}

#[tauri::command]
pub async fn list_existing_months(
    service: State<'_, FinanceService>,
) -> Result<Vec<String>, AppError> {
    service.list_existing_months().await
}

#[tauri::command]
pub async fn get_month_initialization_status(
    service: State<'_, FinanceService>,
    month: String,
) -> Result<MonthInitializationStatusDto, AppError> {
    service.initialization_status(month).await
}

#[tauri::command]
pub async fn preview_month(
    service: State<'_, FinanceService>,
    input: InitializeMonthInputDto,
) -> Result<MonthPreviewDto, AppError> {
    service.preview_month(input).await
}

#[tauri::command]
pub async fn initialize_month(
    service: State<'_, FinanceService>,
    input: InitializeMonthInputDto,
) -> Result<InitializeMonthDto, AppError> {
    service.initialize_month(input).await
}

#[tauri::command]
pub async fn get_month_analytics(
    service: State<'_, FinanceService>,
    month: String,
) -> Result<MonthAnalyticsDto, AppError> {
    service.month_analytics(month).await
}

#[tauri::command]
pub async fn get_history_analytics(
    service: State<'_, FinanceService>,
) -> Result<HistoryAnalyticsDto, AppError> {
    service.history_analytics().await
}

#[tauri::command]
pub async fn get_history_summary(
    service: State<'_, FinanceService>,
) -> Result<HistorySummaryDto, AppError> {
    service.history_summary().await
}

#[tauri::command]
pub async fn get_budget_projection(
    service: State<'_, FinanceService>,
) -> Result<BudgetProjectionDto, AppError> {
    service.budget_projection().await
}

#[tauri::command]
pub fn get_domain_contract() -> DomainContractDto {
    DomainContractDto {
        categories: vec![
            option("FIXED_INCOME", "固定收入"),
            option("VARIABLE_INCOME", "浮动收入"),
            option("ESSENTIAL_EXPENSE", "必要支出"),
            option("FIXED_COMMITMENT_EXPENSE", "固定承诺支出"),
            option("DISCRETIONARY_BUDGET", "自主性预算"),
        ],
        flow_types: vec![option("INCOME", "收入"), option("EXPENSE", "支出")],
        recognition_modes: vec![
            option("AMORTIZED", "按月均摊"),
            option("PAYMENT", "按支付月份确认"),
        ],
        amount_decimal_places: 2,
        exchange_rate_decimal_places: 8,
    }
}

#[tauri::command]
pub fn preview_plan_item(request: PlanPreviewRequestDto) -> Result<PlanPreviewDto, AppError> {
    let target_month = parse_month(&request.target_month, "targetMonth")?;
    let plan_item = parse_plan_item(request.plan_item)?;
    let exchange_rate = parse_exchange_rate(request.exchange_rate)?;
    let base_currency = exchange_rate.base_currency().clone();
    let equivalent = monthly_equivalent(&plan_item, target_month, &exchange_rate, &base_currency)
        .map_err(|error| AppError::from_domain(error, None))?;
    let recognized = recognized_amount(&plan_item, target_month, &exchange_rate, &base_currency)
        .map_err(|error| AppError::from_domain(error, None))?;
    let automatic_date = request
        .automatic_first_date
        .as_deref()
        .map(|value| parse_automatic_first_date(&plan_item, value, "automaticFirstDate"))
        .transpose()?
        .and_then(|anchor| next_automatic_date(&plan_item, anchor, target_month));

    Ok(PlanPreviewDto {
        effective: is_effective_in(&plan_item, target_month),
        recognized_in_target_month: recognized.is_some(),
        monthly_equivalent: equivalent.map(Amount::decimal_string),
        recognized_amount: recognized.map(Amount::decimal_string),
        scheduled_date: scheduled_date_for_month(&plan_item, target_month)
            .map(|date| date.to_string()),
        next_automatic_date: automatic_date.map(|date| date.to_string()),
        base_currency: base_currency.to_string(),
    })
}

#[tauri::command]
pub fn calculate_budget_projection(
    request: BudgetProjectionRequestDto,
) -> Result<BudgetProjectionDto, AppError> {
    let target_month = parse_month(&request.target_month, "targetMonth")?;
    let base_currency = CurrencyCode::new(&request.base_currency)
        .map_err(|error| AppError::from_domain(error, Some("baseCurrency")))?;

    let parsed = request
        .items
        .into_iter()
        .map(|item| {
            Ok((
                parse_plan_item(item.plan_item)?,
                parse_exchange_rate(item.exchange_rate)?,
            ))
        })
        .collect::<Result<Vec<_>, AppError>>()?;
    let inputs = parsed
        .iter()
        .map(|(plan_item, exchange_rate)| ProjectionInput {
            plan_item,
            exchange_rate,
        })
        .collect::<Vec<_>>();
    let result = project_budget(target_month, base_currency, &inputs)
        .map_err(|error| AppError::from_domain(error, None))?;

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
        recurring_expenses: result.projected_expenses().decimal_string(),
        special_expenses: Amount::zero().decimal_string(),
        loan_fee_expenses: Amount::zero().decimal_string(),
        loan_fee_income: Amount::zero().decimal_string(),
        loan_amount_due: Amount::zero().decimal_string(),
        loan_amount_receivable: Amount::zero().decimal_string(),
        projected_savings: result.projected_savings().decimal_string(),
        projected_savings_rate_percent: result
            .projected_savings_rate()
            .map(|ratio| percent_string(ratio.as_decimal())),
        fixed_commitment_ratio_percent: result
            .fixed_commitment_ratio()
            .map(|ratio| percent_string(ratio.as_decimal())),
        stable_income_coverage_ratio: result
            .stable_income_coverage_ratio()
            .map(|ratio| decimal_string(ratio.as_decimal(), 2)),
    })
}

fn percent_string(value: Decimal) -> String {
    decimal_string(value * Decimal::ONE_HUNDRED, 2)
}

fn decimal_string(mut value: Decimal, scale: u32) -> String {
    value = value.round_dp_with_strategy(scale, RoundingStrategy::MidpointAwayFromZero);
    value.rescale(scale);
    value.to_string()
}

fn option(code: &str, label: &str) -> EnumOptionDto {
    EnumOptionDto {
        code: code.to_owned(),
        label: label.to_owned(),
    }
}

fn parse_plan_item(input: PlanItemInputDto) -> Result<PlanItem, AppError> {
    let id = input
        .id
        .as_deref()
        .map(Uuid::parse_str)
        .transpose()
        .map_err(|_| AppError::validation("INVALID_UUID", "id", "error.invalid_uuid"))?
        .unwrap_or_else(Uuid::new_v4);
    let category = parse_category(&input.category)?;
    let amount = Amount::from_str(&input.planned_amount)
        .map_err(|error| AppError::from_domain(error, Some("plannedAmount")))?;
    let currency = CurrencyCode::new(&input.currency)
        .map_err(|error| AppError::from_domain(error, Some("currency")))?;
    let start_date = parse_date(&input.start_date, "startDate")?;
    let end_date = input
        .end_date
        .as_deref()
        .map(|date| parse_date(date, "endDate"))
        .transpose()?;
    let recognition_mode = parse_recognition_mode(&input.recognition_mode)?;

    PlanItem::new(
        id,
        input.name,
        category,
        amount,
        currency,
        input.period_months,
        start_date,
        end_date,
        recognition_mode,
        input.note,
    )
    .map_err(|error| AppError::from_domain(error, None))
}

fn parse_exchange_rate(input: ExchangeRateInputDto) -> Result<ExchangeRate, AppError> {
    let source = CurrencyCode::new(&input.source_currency)
        .map_err(|error| AppError::from_domain(error, Some("sourceCurrency")))?;
    let base = CurrencyCode::new(&input.base_currency)
        .map_err(|error| AppError::from_domain(error, Some("baseCurrency")))?;
    ExchangeRate::from_str(source, base, &input.rate)
        .map_err(|error| AppError::from_domain(error, Some("rate")))
}

fn parse_month(value: &str, field: &str) -> Result<YearMonth, AppError> {
    YearMonth::from_str(value).map_err(|error| AppError::from_domain(error, Some(field)))
}

fn parse_date(value: &str, field: &str) -> Result<CalendarDate, AppError> {
    CalendarDate::from_str(value).map_err(|error| AppError::from_domain(error, Some(field)))
}

fn parse_category(value: &str) -> Result<Category, AppError> {
    match value {
        "FIXED_INCOME" => Ok(Category::FixedIncome),
        "VARIABLE_INCOME" => Ok(Category::VariableIncome),
        "ESSENTIAL_EXPENSE" => Ok(Category::EssentialExpense),
        "FIXED_COMMITMENT_EXPENSE" => Ok(Category::FixedCommitmentExpense),
        "DISCRETIONARY_BUDGET" => Ok(Category::DiscretionaryBudget),
        _ => Err(AppError::validation(
            "INVALID_CATEGORY",
            "category",
            "error.invalid_category",
        )),
    }
}

fn parse_recognition_mode(value: &str) -> Result<RecognitionMode, AppError> {
    match value {
        "AMORTIZED" => Ok(RecognitionMode::Amortized),
        "PAYMENT" => Ok(RecognitionMode::Payment),
        _ => Err(AppError::validation(
            "INVALID_RECOGNITION_MODE",
            "recognitionMode",
            "error.invalid_recognition_mode",
        )),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::application::dto::{BudgetProjectionRequestDto, ProjectionItemInputDto};

    fn plan_input(
        name: &str,
        category: &str,
        amount: &str,
        period_months: u32,
        mode: &str,
    ) -> PlanItemInputDto {
        PlanItemInputDto {
            id: None,
            name: name.to_owned(),
            category: category.to_owned(),
            planned_amount: amount.to_owned(),
            currency: "CNY".to_owned(),
            period_months,
            start_date: "2026-01-01".to_owned(),
            end_date: None,
            recognition_mode: mode.to_owned(),
            note: None,
        }
    }

    fn cny_rate() -> ExchangeRateInputDto {
        ExchangeRateInputDto {
            source_currency: "CNY".to_owned(),
            base_currency: "CNY".to_owned(),
            rate: "1".to_owned(),
        }
    }

    #[test]
    fn domain_contract_exposes_stable_codes_and_precision() {
        let contract = get_domain_contract();
        assert_eq!(contract.categories.len(), 5);
        assert_eq!(contract.recognition_modes.len(), 2);
        assert_eq!(contract.categories[0].code, "FIXED_INCOME");
        assert_eq!(contract.amount_decimal_places, 2);
        assert_eq!(contract.exchange_rate_decimal_places, 8);
    }

    #[test]
    fn preview_returns_decimal_strings_and_payment_month_semantics() {
        let request = PlanPreviewRequestDto {
            target_month: "2026-02".to_owned(),
            plan_item: plan_input("年度保险", "ESSENTIAL_EXPENSE", "1200", 12, "PAYMENT"),
            exchange_rate: cny_rate(),
            automatic_first_date: None,
        };

        let preview = preview_plan_item(request).unwrap();
        assert!(preview.effective);
        assert!(!preview.recognized_in_target_month);
        assert_eq!(preview.recognized_amount, None);
        assert_eq!(preview.monthly_equivalent.as_deref(), Some("100.00"));
        assert_eq!(preview.base_currency, "CNY");
    }

    #[test]
    fn amortized_preview_separates_next_cash_date_from_monthly_budget() {
        let mut request = PlanPreviewRequestDto {
            target_month: "2026-11".to_owned(),
            plan_item: plan_input("季度订阅", "ESSENTIAL_EXPENSE", "300", 3, "AMORTIZED"),
            exchange_rate: cny_rate(),
            automatic_first_date: Some("2026-10-31".to_owned()),
        };
        request.plan_item.start_date = "2026-11-01".to_owned();
        let preview = preview_plan_item(request.clone()).unwrap();
        assert_eq!(preview.recognized_amount.as_deref(), Some("100.00"));
        assert_eq!(preview.scheduled_date, None);
        assert_eq!(preview.next_automatic_date.as_deref(), Some("2027-01-31"));
        request.plan_item.end_date = Some("2027-01-30".to_owned());
        assert_eq!(
            preview_plan_item(request).unwrap().next_automatic_date,
            None
        );
    }

    #[test]
    fn payment_preview_rejects_an_anchor_outside_the_payment_schedule() {
        let mut request = PlanPreviewRequestDto {
            target_month: "2026-11".to_owned(),
            plan_item: plan_input("季度支付", "ESSENTIAL_EXPENSE", "300", 3, "PAYMENT"),
            exchange_rate: cny_rate(),
            automatic_first_date: Some("2026-12-01".to_owned()),
        };
        request.plan_item.start_date = "2026-11-20".to_owned();
        let error = preview_plan_item(request.clone()).unwrap_err();
        assert_eq!(error.error_code, "AUTOMATIC_PAYMENT_ANCHOR_MISMATCH");
        assert_eq!(error.field.as_deref(), Some("automaticFirstDate"));

        request.automatic_first_date = Some("2026-11-20".to_owned());
        let preview = preview_plan_item(request).unwrap();
        assert_eq!(preview.scheduled_date.as_deref(), Some("2026-11-20"));
        assert_eq!(preview.next_automatic_date, preview.scheduled_date);
    }

    #[test]
    fn budget_projection_command_uses_monthly_equivalent_for_payment_mode() {
        let request = BudgetProjectionRequestDto {
            target_month: "2026-02".to_owned(),
            base_currency: "CNY".to_owned(),
            items: vec![
                ProjectionItemInputDto {
                    plan_item: plan_input("工资", "FIXED_INCOME", "30000", 1, "PAYMENT"),
                    exchange_rate: cny_rate(),
                },
                ProjectionItemInputDto {
                    plan_item: plan_input(
                        "年度承诺",
                        "FIXED_COMMITMENT_EXPENSE",
                        "36000",
                        12,
                        "PAYMENT",
                    ),
                    exchange_rate: cny_rate(),
                },
            ],
        };

        let result = calculate_budget_projection(request).unwrap();
        assert_eq!(result.stable_income, "30000.00");
        assert_eq!(result.fixed_commitments, "3000.00");
        assert_eq!(result.projected_savings, "27000.00");
        assert_eq!(
            result.fixed_commitment_ratio_percent.as_deref(),
            Some("10.00")
        );
    }

    #[test]
    fn invalid_category_returns_a_stable_structured_error() {
        let request = PlanPreviewRequestDto {
            target_month: "2026-02".to_owned(),
            plan_item: plan_input("未知", "CUSTOM", "1", 1, "AMORTIZED"),
            exchange_rate: cny_rate(),
            automatic_first_date: None,
        };

        let error = preview_plan_item(request).unwrap_err();
        assert_eq!(error.error_code, "INVALID_CATEGORY");
        assert_eq!(error.field.as_deref(), Some("category"));
        assert_eq!(error.message_key, "error.invalid_category");
    }
}
