use pfcm_domain::{
    Amount, CalendarDate, LoanFrequency, LoanInterestAccrual, LoanInterestMode,
    LoanInterestMovement, LoanInterestRule, accrue_loan_interest,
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
) -> Result<LoanInterestAccrual, AppError> {
    let mut movements = Vec::with_capacity(advances.len() + payments.len());
    for row in advances {
        movements.push(LoanInterestMovement {
            occurred_on: date(&row.occurred_on)?,
            principal_delta: amount(&row.principal)?.scaled_i64(),
            paid_interest: Amount::zero(),
            merged_payment: false,
        });
    }
    for row in payments {
        movements.push(LoanInterestMovement {
            occurred_on: date(&row.occurred_on)?,
            principal_delta: -amount(&row.principal)?.scaled_i64(),
            paid_interest: amount(&row.interest)?,
            merged_payment: row.merged_payment && row.amount != "0.00",
        });
    }
    accrue_loan_interest(principal, rule, &movements, as_of)
        .map_err(|_| invalid("LOAN_INTEREST_CALCULATION_FAILED"))
}

pub(super) struct ProposedPayment<'a> {
    pub id: &'a str,
    pub principal: i64,
    pub interest: i64,
    pub draws_interest: bool,
}

/// Check only unscheduled amounts that draw on interest. Payments allocated
/// to agreed installment interest may precede accrual. Legacy postings keep
/// their original credit treatment.
pub(super) async fn validate_interest_coverage_on(
    connection: &mut SqliteConnection,
    id: &str,
    from: CalendarDate,
    proposed: Option<ProposedPayment<'_>>,
) -> Result<(), AppError> {
    let excluded = proposed.as_ref().map_or("", |payment| payment.id);
    let dates: Vec<String> = sqlx::query_scalar(
        "SELECT DISTINCT p.occurred_on FROM loan_payments p
         JOIN loan_payment_allocations a ON a.payment_id=p.id
         WHERE p.loan_id=? AND p.id!=? AND p.occurred_on>=? AND p.merged_payment=1
           AND a.installment_id IS NULL AND a.interest_scaled>0",
    )
    .bind(id)
    .bind(excluded)
    .bind(from.to_string())
    .fetch_all(&mut *connection)
    .await
    .map_err(db)?;
    let mut required = dates
        .iter()
        .map(|v| date(v))
        .collect::<Result<std::collections::BTreeSet<_>, _>>()?;
    let draws_interest = proposed
        .as_ref()
        .is_some_and(|payment| payment.draws_interest);
    if draws_interest {
        required.insert(from);
    }
    let Some(&last) = required.last() else {
        return Ok(());
    };
    let Some(rule) = interest_rule_on(connection, id).await? else {
        return if draws_interest {
            Err(invalid("LOAN_PRINCIPAL_OVERPAYMENT"))
        } else {
            Ok(())
        };
    };
    let opening: i64 = sqlx::query_scalar("SELECT principal_scaled FROM loans WHERE id=?")
        .bind(id)
        .fetch_one(&mut *connection)
        .await
        .map_err(db)?;
    let rows = sqlx::query(
        "SELECT occurred_on, principal_scaled AS delta, 0 AS interest, 0 AS merged FROM loan_advances
         WHERE loan_id=?1 AND occurred_on<=?2
         UNION ALL
         SELECT occurred_on, -principal_scaled, interest_scaled, merged_payment FROM loan_payments
         WHERE loan_id=?1 AND occurred_on<=?2 AND id!=?3 AND (principal_scaled>0 OR interest_scaled>0)",
    ).bind(id).bind(last.to_string()).bind(excluded)
        .fetch_all(&mut *connection).await.map_err(db)?;
    let to_amount =
        |value| Amount::from_scaled_i64(value).map_err(|e| AppError::from_domain(e, None));
    let mut movements = Vec::with_capacity(rows.len() + 1);
    for row in rows {
        movements.push(LoanInterestMovement {
            occurred_on: date(row.get("occurred_on"))?,
            principal_delta: row.get("delta"),
            paid_interest: to_amount(row.get("interest"))?,
            merged_payment: row.get::<i64, _>("merged") != 0,
        });
    }
    if let Some(payment) = proposed {
        movements.push(LoanInterestMovement {
            occurred_on: from,
            principal_delta: -payment.principal,
            paid_interest: to_amount(payment.interest)?,
            merged_payment: true,
        });
    }
    pfcm_domain::accrue_loan_interest_checked(
        to_amount(opening)?,
        &rule,
        &movements,
        last,
        &required,
    )
    .map(|_| ())
    .map_err(|error| match error {
        pfcm_domain::DomainError::NegativeAmount => invalid("LOAN_PRINCIPAL_OVERPAYMENT"),
        _ => invalid("LOAN_INTEREST_CALCULATION_FAILED"),
    })
}
