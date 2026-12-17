use std::collections::{HashMap, HashSet};

use pfcm_domain::CalendarDate;
use sqlx::{Row, SqliteConnection};

use super::super::{error::AppError, service::parse_uuid};
use super::{
    interest::{ProposedPayment, validate_interest_coverage_on},
    posting::detach_payment_on,
    queries::{context_on, payment_allocations_for_on},
    support::*,
    types::*,
};

pub(super) enum PaymentChange {
    Retry,
    NoteOnly,
    Replace(PreparedPayment),
}

pub(super) struct PreparedPayment {
    pub rows: Vec<LoanAllocation>,
    // Storage retains the schedule columns and the daily principal guard.
    // The user reviews a single amount for each installment.
    pub principal_by_row: Vec<i64>,
    pub principal: i64,
    pub amount: i64,
    pub fees: i64,
}

fn amounts(value: &str, fees: &str) -> Result<[i64; 2], AppError> {
    Ok([amount(value)?.scaled_i64(), amount(fees)?.scaled_i64()])
}

type AllocationKey<'a> = (Option<&'a str>, [i64; 2]);

fn comparable(rows: &[LoanAllocation]) -> Result<Vec<AllocationKey<'_>>, AppError> {
    let mut values = rows
        .iter()
        .map(|row| {
            Ok((
                row.installment_id.as_deref(),
                amounts(&row.amount, &row.fees)?,
            ))
        })
        .collect::<Result<Vec<_>, AppError>>()?;
    values.sort();
    Ok(values)
}

pub(super) async fn prepare_payment_on(
    connection: &mut SqliteConnection,
    input: &LoanPaymentInput,
    today: CalendarDate,
) -> Result<PaymentChange, AppError> {
    parse_uuid(&input.id, "id")?;
    let expected = amounts(&input.amount, &input.fees)?;
    if sum(expected.into_iter())? == 0 {
        return Err(invalid("ZERO_ACTUAL_ENTRY_AMOUNT"));
    }
    let existing = sqlx::query("SELECT * FROM loan_payments WHERE id=?")
        .bind(&input.id)
        .fetch_optional(&mut *connection)
        .await
        .map_err(db)?;
    let mut original = Vec::new();
    if let Some(row) = existing {
        if row.get::<String, _>("loan_id") != input.loan_id {
            return Err(invalid("LOAN_ALLOCATION_MISMATCH"));
        }
        if let Some(revision) = &input.expected_updated_at
            && *revision != row.get::<String, _>("updated_at")
        {
            return Err(invalid("LOAN_STALE_RECORD"));
        }
        original = payment_allocations_for_on(connection, &input.id).await?;
        let same = row.get::<String, _>("occurred_on") == input.occurred_on
            && sum([row.get("principal_scaled"), row.get("interest_scaled")].into_iter())?
                == expected[0]
            && row.get::<i64, _>("fees_scaled") == expected[1]
            && (input.allocations.is_empty()
                || comparable(&input.allocations)? == comparable(&original)?);
        if input.expected_updated_at.is_none() {
            if same && row.get::<Option<String>, _>("note") == normalized(input.note.clone()) {
                return Ok(PaymentChange::Retry);
            }
            return Err(invalid("LOAN_DUPLICATE_REQUEST"));
        }
        // In particular, editing a legacy note must not reclassify historical income.
        if same && !input.allocations.is_empty() {
            return Ok(PaymentChange::NoteOnly);
        }
        detach_payment_on(connection, &input.id).await?;
    } else if input.expected_updated_at.is_some() {
        return Err(invalid("LOAN_STALE_RECORD"));
    }

    let detail = context_on(connection, &input.loan_id, today).await?;
    let occurred = date(&input.occurred_on)?;
    if occurred < detail.started_on || occurred > today {
        return Err(invalid("LOAN_PAYMENT_DATE_INVALID"));
    }
    let installments = &detail.installments;
    let by_id: HashMap<_, _> = installments
        .iter()
        .map(|row| (row.id.as_str(), row))
        .collect();
    let rows = if input.allocations.is_empty() {
        automatic_allocations(expected, &original, installments, &by_id)?
    } else {
        input.allocations.clone()
    };

    let mut totals = [0; 2];
    let mut seen = HashSet::new();
    let mut principal = 0;
    let mut principal_by_row = vec![0; rows.len()];
    let mut unassigned = None;
    let mut active_paid = 0;
    for (index, allocation) in rows.iter().enumerate() {
        let values = amounts(&allocation.amount, &allocation.fees)?;
        if values == [0; 2] || !seen.insert(&allocation.installment_id) {
            return Err(invalid("LOAN_ALLOCATION_MISMATCH"));
        }
        for i in 0..2 {
            totals[i] = sum([totals[i], values[i]].into_iter())?;
        }
        let Some(id) = &allocation.installment_id else {
            unassigned = Some((index, values[0]));
            continue;
        };
        let row = by_id
            .get(id.as_str())
            .filter(|row| {
                !row.superseded
                    || original
                        .iter()
                        .any(|old| old.installment_id.as_ref() == Some(id))
            })
            .ok_or_else(|| invalid("LOAN_ALLOCATION_MISMATCH"))?;
        let available = installment_amounts(row)?;
        if values[0] > available[0] || values[1] > available[1] {
            return Err(invalid("LOAN_ALLOCATION_OVERPAYMENT"));
        }
        let applied = values[0].min(amount(&row.remaining_principal)?.scaled_i64());
        principal_by_row[index] = applied;
        principal = sum([principal, applied].into_iter())?;
        if !row.superseded {
            active_paid = sum([active_paid, values[0]].into_iter())?;
        }
    }
    if totals != expected {
        return Err(invalid("LOAN_ALLOCATION_MISMATCH"));
    }

    // The smallest balance from this date forward also protects later payments
    // when a historical payment is inserted or corrected.
    let capacity: i64 = sqlx::query_scalar(
        "WITH movements AS (
           SELECT occurred_on,delta_scaled FROM loan_principal_movements
           WHERE loan_id=?1 AND (payment_id IS NULL OR payment_id!=?2)
           UNION ALL SELECT ?3,0
         ), balances AS (
           SELECT occurred_on, SUM(SUM(delta_scaled)) OVER (ORDER BY occurred_on) AS balance
           FROM movements GROUP BY occurred_on
         )
         SELECT MIN(balance) FROM balances WHERE occurred_on>=?3",
    )
    .bind(&input.loan_id)
    .bind(&input.id)
    .bind(occurred.to_string())
    .fetch_one(&mut *connection)
    .await
    .map_err(db)?;
    if principal > capacity {
        return Err(invalid("LOAN_PRINCIPAL_OVERPAYMENT"));
    }
    let mut draws_interest = false;
    let mut skips_installments = false;
    if let Some((index, value)) = unassigned {
        let original_amount = original
            .iter()
            .find(|row| row.installment_id.is_none())
            .map(|row| amount(&row.amount).map(|v| v.scaled_i64()))
            .transpose()?
            .unwrap_or(0);
        let planned = installments
            .iter()
            .filter(|row| !row.superseded)
            .try_fold(0, |total, row| {
                sum([total, installment_amounts(row)?[0]].into_iter())
            })?;
        let applied = value.min(capacity - principal);
        principal_by_row[index] = applied;
        principal += applied;
        draws_interest = value > applied;
        skips_installments = value > original_amount && planned > active_paid;
    }
    if expected[0] > 0 {
        validate_interest_coverage_on(
            connection,
            &input.loan_id,
            occurred,
            Some(ProposedPayment {
                id: &input.id,
                principal,
                interest: expected[0] - principal,
                draws_interest,
            }),
        )
        .await?;
    }
    if skips_installments {
        return Err(invalid("LOAN_ALLOCATION_MISMATCH"));
    }
    Ok(PaymentChange::Replace(PreparedPayment {
        rows,
        principal_by_row,
        principal,
        amount: expected[0],
        fees: expected[1],
    }))
}

fn installment_amounts(row: &LoanInstallmentDto) -> Result<[i64; 2], AppError> {
    let [principal, interest, fees] = components(
        &row.remaining_principal,
        &row.remaining_interest,
        &row.remaining_fees,
    )?;
    Ok([sum([principal, interest].into_iter())?, fees])
}

fn automatic_allocations(
    mut remaining: [i64; 2],
    original: &[LoanAllocation],
    installments: &[LoanInstallmentDto],
    by_id: &HashMap<&str, &LoanInstallmentDto>,
) -> Result<Vec<LoanAllocation>, AppError> {
    let mut rows = Vec::new();
    let mut unassigned = [0; 2];
    let mut take = |id: Option<String>, available: [i64; 2]| -> Result<(), AppError> {
        let value = remaining[0].min(available[0]);
        let fees = remaining[1].min(available[1]);
        remaining[0] -= value;
        remaining[1] -= fees;
        if id.is_none() {
            unassigned = [value, fees];
        } else if value > 0 || fees > 0 {
            rows.push(LoanAllocation {
                installment_id: id,
                amount: money(value)?,
                fees: money(fees)?,
            });
        }
        Ok(())
    };
    // These historical amounts were deducted before a replacement plan was made.
    for row in original {
        if row
            .installment_id
            .as_deref()
            .is_none_or(|id| by_id.get(id).is_some_and(|v| v.superseded))
        {
            take(row.installment_id.clone(), amounts(&row.amount, &row.fees)?)?;
        }
    }
    for row in installments.iter().filter(|row| !row.superseded) {
        take(Some(row.id.clone()), installment_amounts(row)?)?;
    }
    if remaining != [0; 2] || unassigned != [0; 2] {
        rows.push(LoanAllocation {
            installment_id: None,
            amount: money(unassigned[0] + remaining[0])?,
            fees: money(unassigned[1] + remaining[1])?,
        });
    }
    Ok(rows)
}
