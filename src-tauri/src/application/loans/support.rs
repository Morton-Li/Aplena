use std::str::FromStr;

use pfcm_domain::{Amount, CalendarDate, LoanFrequency};

use super::super::error::AppError;
use crate::infrastructure::StoreError;

pub(super) fn invalid(code: &str) -> AppError {
    AppError::business(code, format!("error.{}", code.to_lowercase()))
}
pub(super) fn db(error: sqlx::Error) -> AppError {
    AppError::from(StoreError::Database(error))
}
pub(super) fn amount(value: &str) -> Result<Amount, AppError> {
    Amount::from_str(value).map_err(|e| AppError::from_domain(e, Some("amount")))
}
pub(super) fn date(value: &str) -> Result<CalendarDate, AppError> {
    value
        .parse()
        .map_err(|e| AppError::from_domain(e, Some("date")))
}
pub(super) fn money(value: i64) -> Result<String, AppError> {
    Amount::from_scaled_i64(value)
        .map(|v| v.to_string())
        .map_err(|e| AppError::from_domain(e, None))
}
pub(super) fn normalized(value: Option<String>) -> Option<String> {
    value.map(|v| v.trim().to_owned()).filter(|v| !v.is_empty())
}
pub(super) fn sum(mut values: impl Iterator<Item = i64>) -> Result<i64, AppError> {
    values.try_fold(0_i64, |a, b| {
        a.checked_add(b)
            .ok_or_else(|| invalid("AMOUNT_OUT_OF_RANGE"))
    })
}
pub(super) fn components(
    principal: &str,
    interest: &str,
    fees: &str,
) -> Result<[i64; 3], AppError> {
    Ok([
        amount(principal)?.scaled_i64(),
        amount(interest)?.scaled_i64(),
        amount(fees)?.scaled_i64(),
    ])
}

pub(super) fn frequency_code(value: LoanFrequency) -> &'static str {
    match value {
        LoanFrequency::Day => "DAY",
        LoanFrequency::Month => "MONTH",
        LoanFrequency::Quarter => "QUARTER",
        LoanFrequency::Year => "YEAR",
    }
}
