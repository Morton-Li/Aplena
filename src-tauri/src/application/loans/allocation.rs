use pfcm_domain::CalendarDate;
use sqlx::{Row, SqliteConnection};

use super::super::{error::AppError, service::parse_uuid};
use super::{
    queries::{LoanPolicyContext, context_on},
    support::*,
    types::*,
};

pub(super) async fn prepare_payment_on(
    connection: &mut SqliteConnection,
    input: &LoanPaymentInput,
) -> Result<bool, AppError> {
    parse_uuid(&input.id, "id")?;
    let row = sqlx::query("SELECT * FROM loan_payments WHERE id=?")
        .bind(&input.id)
        .fetch_optional(&mut *connection)
        .await
        .map_err(db)?;
    if let Some(row) = row {
        if row.get::<String, _>("loan_id") != input.loan_id {
            return Err(invalid("LOAN_ALLOCATION_MISMATCH"));
        }
        if let Some(revision) = &input.expected_updated_at {
            if *revision != row.get::<String, _>("updated_at") {
                return Err(invalid("LOAN_STALE_RECORD"));
            }
            return Ok(true);
        }
        let parts = components(&input.principal, &input.interest, &input.fees)?;
        if row.get::<String, _>("occurred_on") != input.occurred_on
            || row.get::<i64, _>("principal_scaled") != parts[0]
            || row.get::<i64, _>("interest_scaled") != parts[1]
            || row.get::<i64, _>("fees_scaled") != parts[2]
            || row.get::<Option<String>, _>("note") != normalized(input.note.clone())
        {
            return Err(invalid("LOAN_DUPLICATE_REQUEST"));
        }
        if !input.allocations.is_empty() {
            let stored = sqlx::query("SELECT installment_id,principal_scaled,interest_scaled,fees_scaled FROM loan_payment_allocations WHERE payment_id=?")
                .bind(&input.id).fetch_all(&mut *connection).await.map_err(db)?;
            let mut existing: Vec<(Option<String>, [i64; 3])> = stored
                .into_iter()
                .map(|row| {
                    (
                        row.get("installment_id"),
                        [
                            row.get("principal_scaled"),
                            row.get("interest_scaled"),
                            row.get("fees_scaled"),
                        ],
                    )
                })
                .collect();
            let mut requested = input
                .allocations
                .iter()
                .map(|row| {
                    Ok((
                        row.installment_id.clone(),
                        components(&row.principal, &row.interest, &row.fees)?,
                    ))
                })
                .collect::<Result<Vec<_>, AppError>>()?;
            existing.sort();
            requested.sort();
            if existing != requested {
                return Err(invalid("LOAN_DUPLICATE_REQUEST"));
            }
        }
        return Ok(false);
    }
    if input.expected_updated_at.is_some() {
        return Err(invalid("LOAN_STALE_RECORD"));
    }
    Ok(false)
}

pub(super) async fn payment_allocations_on(
    connection: &mut SqliteConnection,
    input: &LoanPaymentInput,
    original_allocations: &[LoanAllocation],
    today: CalendarDate,
) -> Result<Vec<LoanAllocation>, AppError> {
    let detail = context_on(connection, &input.loan_id, today).await?;
    let occurred = date(&input.occurred_on)?;
    if occurred < detail.started_on || occurred > today {
        return Err(invalid("LOAN_PAYMENT_DATE_INVALID"));
    }
    let parts = components(&input.principal, &input.interest, &input.fees)?;
    if sum(parts.into_iter())? == 0 {
        return Err(invalid("ZERO_ACTUAL_ENTRY_AMOUNT"));
    }
    let previous: Option<i64> =
        sqlx::query_scalar("SELECT principal_scaled FROM loan_payments WHERE id=?")
            .bind(&input.id)
            .fetch_optional(&mut *connection)
            .await
            .map_err(db)?;
    if parts[0] > detail.remaining_principal.scaled_i64() + previous.unwrap_or(0) {
        return Err(invalid("LOAN_PRINCIPAL_OVERPAYMENT"));
    }
    if parts[0] > 0 {
        let overpaid: bool = sqlx::query_scalar(
            "WITH movements AS (
               SELECT occurred_on,delta_scaled FROM loan_principal_movements
               WHERE loan_id=? AND (payment_id IS NULL OR payment_id!=?)
               UNION ALL SELECT ?,?
             ), balances AS (
               SELECT SUM(SUM(delta_scaled)) OVER (ORDER BY occurred_on) AS balance_scaled
               FROM movements GROUP BY occurred_on
             )
             SELECT EXISTS(SELECT 1 FROM balances WHERE balance_scaled<0)",
        )
        .bind(&input.loan_id)
        .bind(&input.id)
        .bind(occurred.to_string())
        .bind(-parts[0])
        .fetch_one(&mut *connection)
        .await
        .map_err(db)?;
        if overpaid {
            return Err(invalid("LOAN_PRINCIPAL_OVERPAYMENT"));
        }
    }
    allocate_payment(input, &detail, original_allocations, parts)
}

fn allocate_payment(
    input: &LoanPaymentInput,
    detail: &LoanPolicyContext,
    original_allocations: &[LoanAllocation],
    parts: [i64; 3],
) -> Result<Vec<LoanAllocation>, AppError> {
    let mut allocations = input.allocations.clone();
    let by_id = detail
        .installments
        .iter()
        .map(|row| (row.id.as_str(), row))
        .collect::<std::collections::HashMap<_, _>>();
    if allocations.is_empty() {
        let mut remaining = parts;
        // Later plans have already deducted these historical amounts from their
        // principal basis. Reassigning them to the new plan would count them twice.
        for original in original_allocations {
            if original
                .installment_id
                .as_ref()
                .is_some_and(|id| by_id.get(id.as_str()).is_some_and(|row| !row.superseded))
            {
                continue;
            }
            let prior = components(&original.principal, &original.interest, &original.fees)?;
            let mut retained = [0; 3];
            for index in 0..3 {
                retained[index] = remaining[index].min(prior[index]);
                remaining[index] -= retained[index];
            }
            if sum(retained.into_iter())? > 0 {
                allocations.push(LoanAllocation {
                    installment_id: original.installment_id.clone(),
                    principal: money(retained[0])?,
                    interest: money(retained[1])?,
                    fees: money(retained[2])?,
                });
            }
        }
        for row in detail.installments.iter().filter(|v| !v.superseded) {
            if remaining == [0; 3] {
                break;
            }
            let available = components(
                &row.remaining_principal,
                &row.remaining_interest,
                &row.remaining_fees,
            )?;
            let mut allocated = [0; 3];
            for index in 0..3 {
                allocated[index] = remaining[index].min(available[index]);
                remaining[index] -= allocated[index];
            }
            if sum(allocated.into_iter())? > 0 {
                allocations.push(LoanAllocation {
                    installment_id: Some(row.id.clone()),
                    principal: money(allocated[0])?,
                    interest: money(allocated[1])?,
                    fees: money(allocated[2])?,
                });
            }
        }
        if sum(remaining.into_iter())? > 0 {
            if let Some(unassigned) = allocations
                .iter_mut()
                .find(|row| row.installment_id.is_none())
            {
                let retained = components(
                    &unassigned.principal,
                    &unassigned.interest,
                    &unassigned.fees,
                )?;
                unassigned.principal = money(sum([retained[0], remaining[0]].into_iter())?)?;
                unassigned.interest = money(sum([retained[1], remaining[1]].into_iter())?)?;
                unassigned.fees = money(sum([retained[2], remaining[2]].into_iter())?)?;
            } else {
                allocations.push(LoanAllocation {
                    installment_id: None,
                    principal: money(remaining[0])?,
                    interest: money(remaining[1])?,
                    fees: money(remaining[2])?,
                });
            }
        }
    }
    let mut totals = [0; 3];
    let mut allocated_active_principal = 0;
    let mut unassigned_principal = 0;
    let mut seen = std::collections::HashSet::new();
    for allocation in &allocations {
        let values = components(
            &allocation.principal,
            &allocation.interest,
            &allocation.fees,
        )?;
        if sum(values.into_iter())? == 0 || !seen.insert(allocation.installment_id.clone()) {
            return Err(invalid("LOAN_ALLOCATION_MISMATCH"));
        }
        if let Some(id) = &allocation.installment_id {
            let row = by_id
                .get(id.as_str())
                .filter(|v| !v.superseded || input.expected_updated_at.is_some())
                .ok_or_else(|| invalid("LOAN_ALLOCATION_MISMATCH"))?;
            let available = components(
                &row.remaining_principal,
                &row.remaining_interest,
                &row.remaining_fees,
            )?;
            if (0..3).any(|i| values[i] > available[i]) {
                return Err(invalid("LOAN_ALLOCATION_OVERPAYMENT"));
            }
            if !row.superseded {
                allocated_active_principal =
                    sum([allocated_active_principal, values[0]].into_iter())?;
            }
        } else {
            unassigned_principal = values[0];
        }
        for index in 0..3 {
            totals[index] = sum([totals[index], values[index]].into_iter())?;
        }
    }
    if totals != parts {
        return Err(invalid("LOAN_ALLOCATION_MISMATCH"));
    }
    let planned_principal = sum(detail
        .installments
        .iter()
        .filter(|v| !v.superseded)
        .map(|v| amount(&v.remaining_principal).map(|a| a.scaled_i64()))
        .collect::<Result<Vec<_>, _>>()?
        .into_iter())?;
    let original_unassigned_principal = sum(original_allocations
        .iter()
        .filter(|row| row.installment_id.is_none())
        .map(|row| amount(&row.principal).map(|value| value.scaled_i64()))
        .collect::<Result<Vec<_>, _>>()?
        .into_iter())?;
    if unassigned_principal > original_unassigned_principal
        && planned_principal > allocated_active_principal
    {
        return Err(invalid("LOAN_ALLOCATION_MISMATCH"));
    }
    Ok(allocations)
}
