use pfcm_domain::{LoanFrequency, LoanInterestAccrual, LoanInterestRule, LoanScheduleRow};
use serde::{Deserialize, Serialize};

use super::super::error::AppError;

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LoanInput {
    pub id: String,
    pub name: String,
    pub counterparty: String,
    pub direction: String,
    pub principal: String,
    pub started_on: String,
    pub opening_only: bool,
    pub note: Option<String>,
    pub interest: Option<LoanInterestRule>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LoanMetadataInput {
    pub id: String,
    pub name: String,
    pub counterparty: String,
    pub note: Option<String>,
    pub archived: bool,
    /// Omitted on archival updates; a null rule explicitly disables estimation.
    pub interest: Option<LoanInterestUpdate>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct LoanInterestUpdate {
    pub rule: Option<LoanInterestRule>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LoanInterestPreviewInput {
    pub loan_id: String,
    pub as_of: String,
    pub exclude_payment_id: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct LoanInterestPreview {
    pub as_of: String,
    #[serde(flatten)]
    pub amounts: LoanInterestAccrual,
}

#[derive(Debug, Clone, Serialize)]
pub struct LoanDto {
    pub id: String,
    pub name: String,
    pub counterparty: String,
    pub direction: String,
    pub currency: String,
    pub principal: String,
    pub total_principal: String,
    pub started_on: String,
    pub opening_only: bool,
    pub archived: bool,
    pub note: Option<String>,
    pub paid_principal: String,
    pub remaining_principal: String,
    pub remaining_charges: String,
    pub scheduled_remaining_principal: String,
    pub plan_review_required: bool,
    pub overdue_total: String,
    pub next_due_on: Option<String>,
    pub status: String,
    pub interest: Option<LoanInterestRule>,
}

#[derive(Debug, Clone, Serialize)]
pub struct LoanInstallmentDto {
    pub id: String,
    pub version_id: String,
    pub position: i64,
    pub due_on: String,
    pub principal: String,
    pub interest: String,
    pub fees: String,
    pub paid_principal: String,
    pub paid_interest: String,
    pub paid_fees: String,
    pub remaining_principal: String,
    pub remaining_interest: String,
    pub remaining_fees: String,
    pub remaining_total: String,
    pub state: String,
    pub superseded: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LoanAllocation {
    pub installment_id: Option<String>,
    pub principal: String,
    pub interest: String,
    pub fees: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LoanPaymentInput {
    pub id: String,
    pub loan_id: String,
    pub expected_updated_at: Option<String>,
    pub occurred_on: String,
    pub principal: String,
    pub interest: String,
    pub fees: String,
    pub note: Option<String>,
    /// Only the preview command accepts an empty list to request automatic allocation.
    pub allocations: Vec<LoanAllocation>,
}

#[derive(Debug, Clone, Serialize)]
pub struct LoanPaymentDto {
    pub id: String,
    pub occurred_on: String,
    pub principal: String,
    pub interest: String,
    pub fees: String,
    pub total: String,
    pub note: Option<String>,
    pub updated_at: String,
    pub allocations: Vec<LoanAllocation>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LoanAdvanceInput {
    pub id: String,
    pub loan_id: String,
    pub expected_updated_at: Option<String>,
    pub occurred_on: String,
    pub principal: String,
    pub note: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct LoanAdvanceDto {
    pub id: String,
    pub occurred_on: String,
    pub principal: String,
    pub note: Option<String>,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct LoanScheduleVersionDto {
    pub id: String,
    pub frequency: String,
    pub interval_count: i64,
    pub method: String,
    pub period_rate_percent: String,
    pub note: Option<String>,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct LoanDetailDto {
    pub loan: LoanDto,
    pub installments: Vec<LoanInstallmentDto>,
    pub payments: Vec<LoanPaymentDto>,
    pub advances: Vec<LoanAdvanceDto>,
    pub versions: Vec<LoanScheduleVersionDto>,
    pub interest_summary: Option<LoanInterestPreview>,
    pub interest_error: Option<AppError>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LoanScheduleInput {
    pub loan_id: String,
    pub frequency: LoanFrequency,
    pub interval_count: u32,
    pub first_date: String,
    pub count: u32,
    pub method: String,
    pub period_rate_percent: String,
    pub note: Option<String>,
    pub rows: Vec<LoanScheduleRow>,
    #[serde(default)]
    pub correct_past_installments: bool,
    #[serde(skip_serializing)]
    pub expected_preview_revision: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct LoanSchedulePreview {
    pub principal_to_schedule: String,
    pub preserved_count: usize,
    pub corrected_past_count: usize,
    pub preview_revision: String,
    pub rows: Vec<LoanScheduleRow>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeleteLoanActualInput {
    pub id: String,
    pub expected_updated_at: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct LoanMonthSummary {
    pub month: String,
    pub currency: String,
    pub has_loans: bool,
    pub plan_review_required_count: i64,
    pub actual_principal_in: String,
    pub actual_principal_out: String,
    pub actual_cash_net: Option<String>,
    pub planned_borrow_principal: String,
    pub planned_borrow_charges: String,
    pub planned_borrow_total: String,
    pub planned_lent_principal: String,
    pub planned_lent_charges: String,
    pub planned_lent_total: String,
}
