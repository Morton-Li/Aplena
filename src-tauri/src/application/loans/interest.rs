use pfcm_domain::{
    Amount, CalendarDate, LoanFrequency, LoanInterestMode, LoanInterestMovement, LoanInterestRule,
    accrue_loan_interest,
};
use rust_decimal::Decimal;
use sqlx::{Row, SqliteConnection};

use super::super::error::AppError;
use super::{support::*, types::*};

pub(super) fn validate_interest_rule(
    rule: &LoanInterestRule,
    started: CalendarDate,
    today: CalendarDate,
) -> Result<(), AppError> {
    rule.validate()
        .map_err(|error| AppError::from_domain(error, Some("interest")))?;
    if rule.started_on < started || rule.started_on > today {
        return Err(invalid("LOAN_INTEREST_DATE_INVALID"));
    }
    Ok(())
}

pub(super) async fn interest_rule_on(
    connection: &mut SqliteConnection,
    id: &str,
) -> Result<Option<LoanInterestRule>, AppError> {
    let row = sqlx::query("SELECT * FROM loan_interest_rules WHERE loan_id=?")
        .bind(id)
        .fetch_optional(&mut *connection)
        .await
        .map_err(db)?;
    row.as_ref().map(interest_rule_from_row).transpose()
}

pub(super) fn interest_rule_from_row(
    row: &sqlx::sqlite::SqliteRow,
) -> Result<LoanInterestRule, AppError> {
    Ok(LoanInterestRule {
        mode: match row.get::<&str, _>("mode") {
            "SIMPLE" => LoanInterestMode::Simple,
            "COMPOUND" => LoanInterestMode::Compound,
            "FIXED" => LoanInterestMode::Fixed,
            _ => return Err(invalid("LOAN_INTEREST_RULE_INVALID")),
        },
        frequency: match row.get::<&str, _>("frequency") {
            "DAY" => LoanFrequency::Day,
            "MONTH" => LoanFrequency::Month,
            "QUARTER" => LoanFrequency::Quarter,
            "YEAR" => LoanFrequency::Year,
            _ => return Err(invalid("LOAN_INTEREST_RULE_INVALID")),
        },
        rate_percent: Decimal::from_str_exact(row.get("rate_percent"))
            .map_err(|_| invalid("INVALID_RATIO"))?,
        fixed_amount: Amount::from_scaled_i64(row.get("fixed_amount_scaled"))
            .map_err(|error| AppError::from_domain(error, None))?,
        started_on: date(row.get("started_on"))?,
    })
}

pub(super) async fn save_interest_rule_on(
    connection: &mut SqliteConnection,
    id: &str,
    rule: Option<&LoanInterestRule>,
) -> Result<(), AppError> {
    if let Some(rule) = rule {
        let mode = match rule.mode {
            LoanInterestMode::Simple => "SIMPLE",
            LoanInterestMode::Compound => "COMPOUND",
            LoanInterestMode::Fixed => "FIXED",
        };
        sqlx::query("INSERT INTO loan_interest_rules (loan_id,mode,frequency,rate_percent,fixed_amount_scaled,started_on) VALUES (?,?,?,?,?,?) ON CONFLICT(loan_id) DO UPDATE SET mode=excluded.mode,frequency=excluded.frequency,rate_percent=excluded.rate_percent,fixed_amount_scaled=excluded.fixed_amount_scaled,started_on=excluded.started_on")
            .bind(id).bind(mode).bind(frequency_code(rule.frequency)).bind(rule.rate_percent.to_string())
            .bind(rule.fixed_amount.scaled_i64()).bind(rule.started_on.to_string()).execute(&mut *connection).await.map_err(db)?;
    } else {
        sqlx::query("DELETE FROM loan_interest_rules WHERE loan_id=?")
            .bind(id)
            .execute(&mut *connection)
            .await
            .map_err(db)?;
    }
    Ok(())
}

pub(super) fn interest_preview_for(
    principal: Amount,
    rule: &LoanInterestRule,
    advances: &[LoanAdvanceDto],
    payments: &[LoanPaymentDto],
    as_of: CalendarDate,
    exclude_payment_id: Option<&str>,
) -> Result<LoanInterestPreview, AppError> {
    let mut movements = Vec::with_capacity(advances.len() + payments.len());
    for row in advances {
        movements.push(LoanInterestMovement {
            occurred_on: date(&row.occurred_on)?,
            principal_delta: amount(&row.principal)?.scaled_i64(),
            paid_interest: Amount::zero(),
        });
    }
    for row in payments
        .iter()
        .filter(|row| Some(row.id.as_str()) != exclude_payment_id)
    {
        movements.push(LoanInterestMovement {
            occurred_on: date(&row.occurred_on)?,
            principal_delta: -amount(&row.principal)?.scaled_i64(),
            paid_interest: amount(&row.interest)?,
        });
    }
    let amounts = accrue_loan_interest(principal, rule, &movements, as_of)
        .map_err(|_| invalid("LOAN_INTEREST_CALCULATION_FAILED"))?;
    Ok(LoanInterestPreview {
        as_of: as_of.to_string(),
        amounts,
    })
}
