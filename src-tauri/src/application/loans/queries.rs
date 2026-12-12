use std::collections::HashMap;

use pfcm_domain::{
    Amount, CalendarDate, LoanInterestMovement, LoanInterestRule, accrue_loan_interest,
};
use sqlx::{Row, SqliteConnection};

use super::super::error::AppError;
use super::{
    interest::{interest_preview_for, interest_rule_from_row, interest_rule_on},
    support::*,
    types::*,
};

pub(super) async fn detail_on(
    connection: &mut SqliteConnection,
    id: &str,
    today: CalendarDate,
) -> Result<LoanDetailDto, AppError> {
    let loan = sqlx::query("SELECT * FROM loans WHERE id=?")
        .bind(id)
        .fetch_one(&mut *connection)
        .await
        .map_err(db)?;
    let (installments, mut totals) = installments_on(connection, id, today).await?;
    let mut payments = Vec::new();
    let rows = sqlx::query(
        "SELECT * FROM loan_payments WHERE loan_id=? ORDER BY occurred_on DESC,created_at DESC,id",
    )
    .bind(id)
    .fetch_all(&mut *connection)
    .await
    .map_err(db)?;
    let mut allocations_by_payment = contract_payment_allocations_on(connection, id).await?;
    let mut repaid = 0;
    for row in rows {
        let payment_id: String = row.get("id");
        let parts = [
            row.get::<i64, _>("principal_scaled"),
            row.get("interest_scaled"),
            row.get("fees_scaled"),
        ];
        repaid = sum([repaid, parts[0]].into_iter())?;
        let allocations = allocations_by_payment
            .remove(&payment_id)
            .unwrap_or_default();
        payments.push(LoanPaymentDto {
            id: payment_id,
            occurred_on: row.get("occurred_on"),
            principal: money(parts[0])?,
            interest: money(parts[1])?,
            fees: money(parts[2])?,
            total: money(sum(parts.into_iter())?)?,
            note: row.get("note"),
            updated_at: row.get("updated_at"),
            allocations,
        });
    }
    let principal: i64 = loan.get("principal_scaled");
    let mut total_principal = principal;
    let mut advances = Vec::new();
    let rows = sqlx::query(
        "SELECT * FROM loan_advances WHERE loan_id=? ORDER BY occurred_on DESC,created_at DESC,id",
    )
    .bind(id)
    .fetch_all(&mut *connection)
    .await
    .map_err(db)?;
    for row in rows {
        let advance = row.get("principal_scaled");
        total_principal = sum([total_principal, advance].into_iter())?;
        advances.push(LoanAdvanceDto {
            id: row.get("id"),
            occurred_on: row.get("occurred_on"),
            principal: money(advance)?,
            note: row.get("note"),
            updated_at: row.get("updated_at"),
        });
    }
    let versions: Vec<_> = sqlx::query(
        "SELECT * FROM loan_schedule_versions WHERE loan_id=? ORDER BY created_at DESC,id",
    )
    .bind(id)
    .fetch_all(&mut *connection)
    .await
    .map_err(db)?
    .into_iter()
    .map(|v| LoanScheduleVersionDto {
        id: v.get("id"),
        frequency: v.get("frequency"),
        interval_count: v.get("interval_count"),
        method: v.get("method"),
        period_rate_percent: v.get("period_rate_percent"),
        note: v.get("note"),
        created_at: v.get("created_at"),
    })
    .collect();
    let interest = interest_rule_on(connection, id).await?;
    let (interest_summary, interest_error) = match &interest {
        Some(rule) => match interest_preview_for(
            Amount::from_scaled_i64(principal)
                .map_err(|error| AppError::from_domain(error, None))?,
            rule,
            &advances,
            &payments,
            today,
            None,
        ) {
            Ok(summary) => (Some(summary), None),
            Err(error) => (None, Some(error)),
        },
        None => (None, None),
    };
    let interest_settled = interest_error.is_none()
        && interest_summary
            .as_ref()
            .is_none_or(|summary| summary.amounts.remaining_interest == Amount::zero());
    totals.total_principal = total_principal;
    totals.repaid = repaid;
    totals.has_schedule = !versions.is_empty();
    Ok(LoanDetailDto {
        loan: loan_dto(&loan, totals, interest, interest_settled)?,
        installments,
        payments,
        advances,
        versions,
        interest_summary,
        interest_error,
    })
}

pub(super) async fn payment_allocations_for_on(
    connection: &mut SqliteConnection,
    payment_id: &str,
) -> Result<Vec<LoanAllocation>, AppError> {
    sqlx::query(
        "SELECT * FROM loan_payment_allocations WHERE payment_id=? ORDER BY installment_id,id",
    )
    .bind(payment_id)
    .fetch_all(&mut *connection)
    .await
    .map_err(db)?
    .into_iter()
    .map(|row| {
        Ok(LoanAllocation {
            installment_id: row.get("installment_id"),
            principal: money(row.get("principal_scaled"))?,
            interest: money(row.get("interest_scaled"))?,
            fees: money(row.get("fees_scaled"))?,
        })
    })
    .collect()
}

async fn contract_payment_allocations_on(
    connection: &mut SqliteConnection,
    loan_id: &str,
) -> Result<HashMap<String, Vec<LoanAllocation>>, AppError> {
    let rows = sqlx::query("SELECT a.* FROM loan_payment_allocations a JOIN loan_payments p ON p.id=a.payment_id WHERE p.loan_id=? ORDER BY a.payment_id,a.installment_id,a.id")
        .bind(loan_id).fetch_all(&mut *connection).await.map_err(db)?;
    let mut allocations = HashMap::<String, Vec<LoanAllocation>>::new();
    for row in rows {
        allocations
            .entry(row.get("payment_id"))
            .or_default()
            .push(LoanAllocation {
                installment_id: row.get("installment_id"),
                principal: money(row.get("principal_scaled"))?,
                interest: money(row.get("interest_scaled"))?,
                fees: money(row.get("fees_scaled"))?,
            });
    }
    Ok(allocations)
}

#[derive(Default)]
struct LoanSummaryTotals {
    total_principal: i64,
    repaid: i64,
    scheduled_remaining_principal: i64,
    charges: i64,
    overdue: i64,
    next_due: Option<String>,
    has_schedule: bool,
}

impl LoanSummaryTotals {
    fn remaining(&self) -> i64 {
        self.total_principal - self.repaid
    }
    fn plan_review_required(&self) -> bool {
        self.has_schedule && self.scheduled_remaining_principal != self.remaining()
    }
    fn principal_and_plan_settled(&self) -> bool {
        self.remaining() == 0 && self.charges == 0 && !self.plan_review_required()
    }
}

fn loan_dto(
    row: &sqlx::sqlite::SqliteRow,
    totals: LoanSummaryTotals,
    interest: Option<LoanInterestRule>,
    interest_settled: bool,
) -> Result<LoanDto, AppError> {
    let status = if totals.principal_and_plan_settled() && interest_settled {
        "SETTLED"
    } else {
        "ACTIVE"
    };
    Ok(LoanDto {
        id: row.get("id"),
        name: row.get("name"),
        counterparty: row.get("counterparty"),
        direction: row.get("direction"),
        currency: row.get("currency_code"),
        principal: money(row.get("principal_scaled"))?,
        total_principal: money(totals.total_principal)?,
        started_on: row.get("started_on"),
        opening_only: row.get::<i64, _>("opening_only") != 0,
        archived: row.get::<i64, _>("archived") != 0,
        note: row.get("note"),
        paid_principal: money(totals.repaid)?,
        remaining_principal: money(totals.remaining())?,
        remaining_charges: money(totals.charges)?,
        scheduled_remaining_principal: money(totals.scheduled_remaining_principal)?,
        plan_review_required: totals.plan_review_required(),
        overdue_total: money(totals.overdue)?,
        next_due_on: totals.next_due,
        status: status.to_owned(),
        interest,
    })
}

#[derive(Default)]
struct LoanSummaryState {
    totals: LoanSummaryTotals,
    interest: Option<LoanInterestRule>,
    movements: Vec<LoanInterestMovement>,
}

/// Fixed query count: no detail DTOs, allocation histories, or per-contract reads.
/// Interest is only evaluated when it can affect the visible settlement status.
pub(super) async fn list_on(
    connection: &mut SqliteConnection,
    today: CalendarDate,
) -> Result<Vec<LoanDto>, AppError> {
    let headers = sqlx::query("SELECT * FROM loans ORDER BY archived,created_at DESC,id")
        .fetch_all(&mut *connection)
        .await
        .map_err(db)?;
    if headers.is_empty() {
        return Ok(Vec::new());
    }
    let mut states = HashMap::<String, LoanSummaryState>::new();
    for row in &headers {
        let state = states.entry(row.get("id")).or_default();
        state.totals.total_principal = row.get("principal_scaled");
    }
    let rules = sqlx::query("SELECT * FROM loan_interest_rules")
        .fetch_all(&mut *connection)
        .await
        .map_err(db)?;
    for row in rules {
        let state = states
            .get_mut(row.get::<&str, _>("loan_id"))
            .ok_or_else(|| invalid("NOT_FOUND"))?;
        state.interest = Some(interest_rule_from_row(&row)?);
    }
    let schedules: Vec<String> =
        sqlx::query_scalar("SELECT DISTINCT loan_id FROM loan_schedule_versions")
            .fetch_all(&mut *connection)
            .await
            .map_err(db)?;
    for id in schedules {
        states
            .get_mut(&id)
            .ok_or_else(|| invalid("NOT_FOUND"))?
            .totals
            .has_schedule = true;
    }
    let installments = sqlx::query("SELECT i.loan_id,i.due_on,i.principal_scaled-COALESCE(SUM(a.principal_scaled),0) AS principal,i.interest_scaled-COALESCE(SUM(a.interest_scaled),0) AS interest,i.fees_scaled-COALESCE(SUM(a.fees_scaled),0) AS fees FROM loan_installments i LEFT JOIN loan_payment_allocations a ON a.installment_id=i.id WHERE i.superseded=0 GROUP BY i.id")
        .fetch_all(&mut *connection).await.map_err(db)?;
    let today_text = today.to_string();
    for row in installments {
        let totals = &mut states
            .get_mut(row.get::<&str, _>("loan_id"))
            .ok_or_else(|| invalid("NOT_FOUND"))?
            .totals;
        let principal: i64 = row.get("principal");
        let interest: i64 = row.get("interest");
        let fees: i64 = row.get("fees");
        let total = sum([principal, interest, fees].into_iter())?;
        totals.scheduled_remaining_principal =
            sum([totals.scheduled_remaining_principal, principal].into_iter())?;
        totals.charges = sum([totals.charges, interest, fees].into_iter())?;
        let due: String = row.get("due_on");
        if total > 0 {
            if due < today_text {
                totals.overdue = sum([totals.overdue, total].into_iter())?;
            }
            if totals.next_due.as_ref().is_none_or(|v| due < *v) {
                totals.next_due = Some(due);
            }
        }
    }
    let advances = sqlx::query("SELECT loan_id,occurred_on,principal_scaled FROM loan_advances")
        .fetch_all(&mut *connection)
        .await
        .map_err(db)?;
    for row in advances {
        let state = states
            .get_mut(row.get::<&str, _>("loan_id"))
            .ok_or_else(|| invalid("NOT_FOUND"))?;
        let principal: i64 = row.get("principal_scaled");
        state.totals.total_principal = sum([state.totals.total_principal, principal].into_iter())?;
        if state.interest.is_some() {
            state.movements.push(LoanInterestMovement {
                occurred_on: date(row.get("occurred_on"))?,
                principal_delta: principal,
                paid_interest: Amount::zero(),
            });
        }
    }
    let payments = sqlx::query(
        "SELECT loan_id,occurred_on,principal_scaled,interest_scaled FROM loan_payments",
    )
    .fetch_all(&mut *connection)
    .await
    .map_err(db)?;
    for row in payments {
        let state = states
            .get_mut(row.get::<&str, _>("loan_id"))
            .ok_or_else(|| invalid("NOT_FOUND"))?;
        let principal: i64 = row.get("principal_scaled");
        state.totals.repaid = sum([state.totals.repaid, principal].into_iter())?;
        if state.interest.is_some() {
            state.movements.push(LoanInterestMovement {
                occurred_on: date(row.get("occurred_on"))?,
                principal_delta: -principal,
                paid_interest: Amount::from_scaled_i64(row.get("interest_scaled"))
                    .map_err(|e| AppError::from_domain(e, None))?,
            });
        }
    }
    let mut result = Vec::with_capacity(headers.len());
    for row in headers {
        let state = states
            .remove(row.get::<&str, _>("id"))
            .ok_or_else(|| invalid("NOT_FOUND"))?;
        let interest_settled = match state
            .interest
            .as_ref()
            .filter(|_| state.totals.principal_and_plan_settled())
        {
            Some(rule) => accrue_loan_interest(
                Amount::from_scaled_i64(row.get("principal_scaled"))
                    .map_err(|e| AppError::from_domain(e, None))?,
                rule,
                &state.movements,
                today,
            )
            .is_ok_and(|summary| summary.remaining_interest == Amount::zero()),
            None => true,
        };
        result.push(loan_dto(
            &row,
            state.totals,
            state.interest,
            interest_settled,
        )?);
    }
    Ok(result)
}

async fn installments_on(
    connection: &mut SqliteConnection,
    id: &str,
    today: CalendarDate,
) -> Result<(Vec<LoanInstallmentDto>, LoanSummaryTotals), AppError> {
    let mut installments = Vec::new();
    let rows = sqlx::query("SELECT i.*,COALESCE(SUM(a.principal_scaled),0) AS paid_principal,COALESCE(SUM(a.interest_scaled),0) AS paid_interest,COALESCE(SUM(a.fees_scaled),0) AS paid_fees FROM loan_installments i LEFT JOIN loan_payment_allocations a ON a.installment_id=i.id WHERE i.loan_id=? GROUP BY i.id ORDER BY i.due_on,i.position,i.id").bind(id).fetch_all(&mut *connection).await.map_err(db)?;
    let mut overdue = 0;
    let mut charges = 0;
    let mut scheduled_remaining_principal = 0;
    let mut next_due: Option<String> = None;
    for row in rows {
        let original = [
            row.get::<i64, _>("principal_scaled"),
            row.get("interest_scaled"),
            row.get("fees_scaled"),
        ];
        let paid = [
            row.get::<i64, _>("paid_principal"),
            row.get("paid_interest"),
            row.get("paid_fees"),
        ];
        let remaining = [
            original[0] - paid[0],
            original[1] - paid[1],
            original[2] - paid[2],
        ];
        let total = sum(remaining.into_iter())?;
        let due: String = row.get("due_on");
        let superseded = row.get::<i64, _>("superseded") != 0;
        let state = if superseded {
            "SUPERSEDED"
        } else if total == 0 {
            "PAID"
        } else if due < today.to_string() {
            "OVERDUE"
        } else if sum(paid.into_iter())? > 0 {
            "PARTIAL"
        } else {
            "PENDING"
        };
        if !superseded {
            scheduled_remaining_principal =
                sum([scheduled_remaining_principal, remaining[0]].into_iter())?;
            charges = sum([charges, remaining[1], remaining[2]].into_iter())?;
            if total > 0 && due < today.to_string() {
                overdue = sum([overdue, total].into_iter())?;
            }
            if total > 0 && next_due.as_ref().is_none_or(|v| due < *v) {
                next_due = Some(due.clone());
            }
        }
        installments.push(LoanInstallmentDto {
            id: row.get("id"),
            version_id: row.get("version_id"),
            position: row.get("position"),
            due_on: due,
            principal: money(original[0])?,
            interest: money(original[1])?,
            fees: money(original[2])?,
            paid_principal: money(paid[0])?,
            paid_interest: money(paid[1])?,
            paid_fees: money(paid[2])?,
            remaining_principal: money(remaining[0])?,
            remaining_interest: money(remaining[1])?,
            remaining_fees: money(remaining[2])?,
            remaining_total: money(total)?,
            state: state.to_owned(),
            superseded,
        });
    }
    Ok((
        installments,
        LoanSummaryTotals {
            scheduled_remaining_principal,
            charges,
            overdue,
            next_due,
            ..Default::default()
        },
    ))
}

/// Only the facts needed by scheduling/allocation policies, without presentation
/// status, payment history, schedule-version DTOs, or interest estimation.
pub(super) struct LoanPolicyContext {
    pub(super) updated_at: String,
    pub(super) archived: bool,
    pub(super) started_on: CalendarDate,
    pub(super) remaining_principal: Amount,
    pub(super) has_schedule: bool,
    pub(super) installments: Vec<LoanInstallmentDto>,
}

pub(super) async fn context_on(
    connection: &mut SqliteConnection,
    id: &str,
    today: CalendarDate,
) -> Result<LoanPolicyContext, AppError> {
    let header =
        sqlx::query("SELECT archived,started_on,principal_scaled,updated_at FROM loans WHERE id=?")
            .bind(id)
            .fetch_one(&mut *connection)
            .await
            .map_err(db)?;
    let advances: Vec<i64> =
        sqlx::query_scalar("SELECT principal_scaled FROM loan_advances WHERE loan_id=?")
            .bind(id)
            .fetch_all(&mut *connection)
            .await
            .map_err(db)?;
    let payments: Vec<i64> =
        sqlx::query_scalar("SELECT principal_scaled FROM loan_payments WHERE loan_id=?")
            .bind(id)
            .fetch_all(&mut *connection)
            .await
            .map_err(db)?;
    let total = sum(std::iter::once(header.get("principal_scaled")).chain(advances))?;
    let repaid = sum(payments.into_iter())?;
    let has_schedule: bool =
        sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM loan_schedule_versions WHERE loan_id=?)")
            .bind(id)
            .fetch_one(&mut *connection)
            .await
            .map_err(db)?;
    let (installments, _) = installments_on(connection, id, today).await?;
    Ok(LoanPolicyContext {
        updated_at: header.get("updated_at"),
        archived: header.get::<i64, _>("archived") != 0,
        started_on: date(header.get("started_on"))?,
        remaining_principal: Amount::from_scaled_i64(total - repaid)
            .map_err(|e| AppError::from_domain(e, None))?,
        has_schedule,
        installments,
    })
}
