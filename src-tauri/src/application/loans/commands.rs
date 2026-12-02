use tauri::State;

use super::super::{error::AppError, service::FinanceService};
use super::types::*;

#[tauri::command]
pub async fn create_loan(
    service: State<'_, FinanceService>,
    input: LoanInput,
) -> Result<LoanDto, AppError> {
    service.create_loan(input).await
}
#[tauri::command]
pub async fn list_loans(service: State<'_, FinanceService>) -> Result<Vec<LoanDto>, AppError> {
    service.list_loans().await
}
#[tauri::command]
pub async fn get_loan(
    service: State<'_, FinanceService>,
    id: String,
) -> Result<LoanDetailDto, AppError> {
    service.get_loan(id).await
}
#[tauri::command]
pub async fn update_loan_metadata(
    service: State<'_, FinanceService>,
    input: LoanMetadataInput,
) -> Result<(), AppError> {
    service.update_loan_metadata(input).await
}
#[tauri::command]
pub async fn preview_loan_schedule(
    service: State<'_, FinanceService>,
    input: LoanScheduleInput,
) -> Result<LoanSchedulePreview, AppError> {
    service.preview_loan_schedule(input).await
}
#[tauri::command]
pub async fn save_loan_schedule(
    service: State<'_, FinanceService>,
    input: LoanScheduleInput,
) -> Result<(), AppError> {
    service.save_loan_schedule(input).await
}
#[tauri::command]
pub async fn preview_loan_payment(
    service: State<'_, FinanceService>,
    input: LoanPaymentInput,
) -> Result<Vec<LoanAllocation>, AppError> {
    service.preview_loan_payment(input).await
}
#[tauri::command]
pub async fn save_loan_payment(
    service: State<'_, FinanceService>,
    input: LoanPaymentInput,
) -> Result<(), AppError> {
    service.save_loan_payment(input).await
}
#[tauri::command]
pub async fn delete_loan_payment(
    service: State<'_, FinanceService>,
    input: DeleteLoanActualInput,
) -> Result<(), AppError> {
    service.delete_loan_payment(input).await
}

#[tauri::command]
pub async fn save_loan_advance(
    service: State<'_, FinanceService>,
    input: LoanAdvanceInput,
) -> Result<(), AppError> {
    service.save_loan_advance(input).await
}

#[tauri::command]
pub async fn delete_loan_advance(
    service: State<'_, FinanceService>,
    input: DeleteLoanActualInput,
) -> Result<(), AppError> {
    service.delete_loan_advance(input).await
}
#[tauri::command]
pub async fn preview_loan_interest(
    service: State<'_, FinanceService>,
    input: LoanInterestPreviewInput,
) -> Result<LoanInterestPreview, AppError> {
    service.preview_loan_interest(input).await
}

#[tauri::command]
pub async fn get_loan_month_summary(
    service: State<'_, FinanceService>,
    month: String,
) -> Result<LoanMonthSummary, AppError> {
    service.loan_month_summary(month).await
}
