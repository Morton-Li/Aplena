use pfcm_domain::{
    ActualEntry, ActualEntryEffect, ActualEntryOrigin, Amount, CalendarDate, Category,
    CurrencyCode, ExchangeRate, MonthlyItem,
};
use rust_decimal::Decimal;
use sqlx::{Row, SqliteConnection};
use uuid::Uuid;

use super::super::{error::AppError, service::parse_uuid};
use super::support::*;
use crate::infrastructure::{ActualEntryExchangeSnapshot, Store};

pub(super) async fn detach_payment_on(
    connection: &mut SqliteConnection,
    id: &str,
) -> Result<(), AppError> {
    let actual: Option<String> =
        sqlx::query_scalar("SELECT actual_entry_id FROM loan_actual_links WHERE payment_id=?")
            .bind(id)
            .fetch_optional(&mut *connection)
            .await
            .map_err(db)?;
    sqlx::query("DELETE FROM loan_actual_links WHERE payment_id=?")
        .bind(id)
        .execute(&mut *connection)
        .await
        .map_err(db)?;
    if let Some(actual) = actual {
        sqlx::query("DELETE FROM actual_entries WHERE id=?")
            .bind(actual)
            .execute(&mut *connection)
            .await
            .map_err(db)?;
    }
    sqlx::query("DELETE FROM loan_payment_allocations WHERE payment_id=?")
        .bind(id)
        .execute(&mut *connection)
        .await
        .map_err(db)?;
    // Keep the header until its replacement has been validated, but exclude it from principal checks.
    Ok(())
}

pub(super) async fn post_charges_on(
    connection: &mut SqliteConnection,
    loan_id: &str,
    payment_id: &str,
    occurred: CalendarDate,
    charge: i64,
    now: &str,
) -> Result<(), AppError> {
    let loan = sqlx::query("SELECT name,direction,currency_code FROM loans WHERE id=?")
        .bind(loan_id)
        .fetch_one(&mut *connection)
        .await
        .map_err(db)?;
    let month = occurred.year_month();
    let currency = CurrencyCode::new(loan.get::<String, _>("currency_code"))
        .map_err(|e| AppError::from_domain(e, None))?;
    let linked: Option<String> = sqlx::query_scalar(
        "SELECT monthly_item_id FROM loan_monthly_items WHERE loan_id=? AND month=?",
    )
    .bind(loan_id)
    .bind(month.database_anchor())
    .fetch_optional(&mut *connection)
    .await
    .map_err(db)?;
    let monthly_id = if let Some(id) = &linked {
        parse_uuid(id, "id")?
    } else {
        let category = if loan.get::<String, _>("direction") == "BORROWED" {
            Category::FixedCommitmentExpense
        } else {
            Category::VariableIncome
        };
        let monthly = MonthlyItem::manual(
            Uuid::new_v4(),
            format!("{} · 借贷利息及费用", loan.get::<String, _>("name")),
            month,
            category,
            currency.clone(),
            Some("本金独立统计；请从借贷详情调整实际收付。".to_owned()),
        )
        .map_err(|e| AppError::from_domain(e, None))?;
        Store::insert_monthly_item_on(connection, &monthly, now)
            .await
            .map_err(AppError::from)?;
        monthly.id()
    };
    // Temporarily remove the insert guard inside this transaction, then restore it.
    sqlx::query("DELETE FROM loan_monthly_items WHERE monthly_item_id=?")
        .bind(monthly_id.to_string())
        .execute(&mut *connection)
        .await
        .map_err(db)?;
    let charge = Amount::from_scaled_i64(charge).map_err(|e| AppError::from_domain(e, None))?;
    let entry = ActualEntry::new(
        Uuid::new_v4(),
        monthly_id,
        month,
        occurred,
        ActualEntryEffect::Increase,
        charge,
        ActualEntryOrigin::User,
        Some("借贷利息及费用；本金不计入收支。".to_owned()),
    )
    .map_err(|e| AppError::from_domain(e, None))?;
    let snapshot = ActualEntryExchangeSnapshot {
        source_amount: charge,
        source_currency: currency.clone(),
        exchange_rate: ExchangeRate::new(currency.clone(), currency, Decimal::ONE)
            .map_err(|e| AppError::from_domain(e, None))?,
        source: "BASE_CURRENCY".to_owned(),
        observed_on: occurred,
        derivation: None,
    };
    Store::insert_actual_entry_on(connection, &entry, &snapshot, now)
        .await
        .map_err(AppError::from)?;
    sqlx::query("INSERT INTO loan_monthly_items (monthly_item_id,loan_id,month) VALUES (?,?,?)")
        .bind(monthly_id.to_string())
        .bind(loan_id)
        .bind(month.database_anchor())
        .execute(&mut *connection)
        .await
        .map_err(db)?;
    sqlx::query("INSERT INTO loan_actual_links (payment_id,actual_entry_id) VALUES (?,?)")
        .bind(payment_id)
        .bind(entry.id().to_string())
        .execute(&mut *connection)
        .await
        .map_err(db)?;
    Ok(())
}
