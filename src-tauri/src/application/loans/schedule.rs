use pfcm_domain::{Amount, CalendarDate, LoanScheduleMethod, generate_loan_schedule};
use rust_decimal::Decimal;
use sha2::{Digest, Sha256};
use sqlx::SqliteConnection;

use super::super::error::AppError;
use super::{
    queries::{LoanPolicyContext, context_on},
    support::*,
    types::*,
};

pub(super) struct PreparedLoanSchedule {
    pub(super) preview: LoanSchedulePreview,
    pub(super) corrected_past_ids: Vec<String>,
}

pub(super) async fn schedule_on(
    connection: &mut SqliteConnection,
    input: &LoanScheduleInput,
    today: CalendarDate,
) -> Result<PreparedLoanSchedule, AppError> {
    let detail = context_on(connection, &input.loan_id, today).await?;
    prepare_schedule(input, &detail, today)
}

fn prepare_schedule(
    input: &LoanScheduleInput,
    detail: &LoanPolicyContext,
    today: CalendarDate,
) -> Result<PreparedLoanSchedule, AppError> {
    let rate = Decimal::from_str_exact(&input.period_rate_percent)
        .map_err(|_| invalid("INVALID_RATIO"))?;
    if rate < Decimal::ZERO || rate > Decimal::ONE_HUNDRED || rate.scale() > 8 {
        return Err(invalid("INVALID_RATIO"));
    }
    if detail.archived {
        return Err(invalid("LOAN_ARCHIVED"));
    }
    if input.interval_count == 0 || input.interval_count > 10_000 {
        return Err(invalid("INVALID_PERIOD"));
    }
    let has_existing = detail.has_schedule;
    let today_text = today.to_string();
    let remaining = detail.remaining_principal.scaled_i64();
    let mut past_principal = 0;
    let mut preserved_count = 0;
    let mut correctable = Vec::new();
    for row in detail
        .installments
        .iter()
        .filter(|row| !row.superseded && row.due_on < today_text)
    {
        preserved_count += 1;
        let unpaid = amount(&row.remaining_principal)?.scaled_i64();
        if unpaid > 0 {
            past_principal = sum([past_principal, unpaid].into_iter())?;
            correctable.push(row);
        }
    }
    // Remaining principal already excludes all paid principal, including amounts
    // allocated to superseded installments and unassigned payments.
    let available = match (past_principal > remaining, input.correct_past_installments) {
        (true, false) => return Err(invalid("LOAN_PAST_INSTALLMENTS_CORRECTION_REQUIRED")),
        (false, true) => return Err(invalid("LOAN_STALE_RECORD")),
        (true, true) => remaining,
        (false, false) => {
            correctable.clear();
            remaining - past_principal
        }
    };
    let rows = match input.method.as_str() {
        "MANUAL" => input.rows.clone(),
        "EQUAL_PRINCIPAL" | "ANNUITY" => {
            let rate = Decimal::from_str_exact(&input.period_rate_percent)
                .map_err(|_| invalid("INVALID_RATIO"))?;
            generate_loan_schedule(
                Amount::from_scaled_i64(available).map_err(|e| AppError::from_domain(e, None))?,
                date(&input.first_date)?,
                input.frequency,
                input.interval_count,
                input.count,
                if input.method == "ANNUITY" {
                    LoanScheduleMethod::Annuity
                } else {
                    LoanScheduleMethod::EqualPrincipal
                },
                rate,
            )
            .map_err(|e| AppError::from_domain(e, None))?
        }
        _ => return Err(invalid("LOAN_SCHEDULE_METHOD_INVALID")),
    };
    if rows.len() > 10_000 {
        return Err(invalid("INVALID_PERIOD"));
    }
    let started = detail.started_on;
    let earliest = if let Some(first) = correctable.first() {
        date(&first.due_on)?.max(started)
    } else if has_existing {
        today.max(started)
    } else {
        started
    };
    let mut total = 0;
    let mut previous = None;
    for row in &rows {
        if row.due_on < earliest
            || previous.is_some_and(|v| row.due_on <= v)
            || row
                .principal
                .checked_add(row.interest)
                .and_then(|v| v.checked_add(row.fees))
                .map_err(|e| AppError::from_domain(e, None))?
                == Amount::zero()
        {
            return Err(invalid("LOAN_SCHEDULE_DATE_INVALID"));
        }
        total = sum([total, row.principal.scaled_i64()].into_iter())?;
        previous = Some(row.due_on);
    }
    if total != available {
        return Err(invalid("LOAN_SCHEDULE_PRINCIPAL_MISMATCH"));
    }
    let correction_revision = if correctable.is_empty() {
        None
    } else {
        // Include all installments being replaced so a payment between preview
        // and save cannot put newly paid amounts back into the plan.
        let future = detail
            .installments
            .iter()
            .filter(|row| !row.superseded && row.due_on >= today_text)
            .collect::<Vec<_>>();
        let reviewed = serde_json::to_vec(&(&correctable, &future, &rows))
            .map_err(|_| invalid("LOAN_STALE_RECORD"))?;
        Some(format!("{:x}", Sha256::digest(reviewed)))
    };
    Ok(PreparedLoanSchedule {
        preview: LoanSchedulePreview {
            principal_to_schedule: money(available)?,
            preserved_count: preserved_count - correctable.len(),
            corrected_past_count: correctable.len(),
            correction_revision,
            rows,
        },
        corrected_past_ids: correctable.iter().map(|row| row.id.clone()).collect(),
    })
}
