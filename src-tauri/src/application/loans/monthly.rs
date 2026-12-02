use pfcm_domain::{SignedAmount, YearMonth};
use rust_decimal::Decimal;
use sqlx::{Row, SqliteConnection};

use super::super::error::AppError;
use super::{support::*, types::LoanMonthSummary};

pub(super) async fn month_summary_on(
    connection: &mut SqliteConnection,
    month: YearMonth,
) -> Result<LoanMonthSummary, AppError> {
    let currency: String = sqlx::query_scalar("SELECT base_currency_code FROM settings WHERE id=1")
        .fetch_one(&mut *connection)
        .await
        .map_err(db)?;
    let loans: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM loans")
        .fetch_one(&mut *connection)
        .await
        .map_err(db)?;
    let plan_review_required_count: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM loans l WHERE EXISTS (SELECT 1 FROM loan_schedule_versions v WHERE v.loan_id=l.id) AND
         (SELECT SUM(m.delta_scaled) FROM loan_principal_movements m WHERE m.loan_id=l.id)
         != (SELECT COALESCE(SUM(i.principal_scaled),0) FROM loan_installments i WHERE i.loan_id=l.id AND i.superseded=0)
            - (SELECT COALESCE(SUM(a.principal_scaled),0) FROM loan_payment_allocations a JOIN loan_installments i ON i.id=a.installment_id WHERE i.loan_id=l.id AND i.superseded=0)"
    ).fetch_one(&mut *connection).await.map_err(db)?;
    let mut principal_in = 0;
    let mut principal_out = 0;
    let mut cash_count = 0_i64;
    let rows = sqlx::query(
        "SELECT l.direction,m.delta_scaled FROM loan_principal_movements m
         JOIN loans l ON l.id=m.loan_id WHERE m.is_cash=1 AND substr(m.occurred_on,1,7)=?",
    )
    .bind(month.to_string())
    .fetch_all(&mut *connection)
    .await
    .map_err(db)?;
    for row in rows {
        let delta: i64 = row.get("delta_scaled");
        let borrowed = row.get::<String, _>("direction") == "BORROWED";
        if (borrowed && delta > 0) || (!borrowed && delta < 0) {
            principal_in = sum([principal_in, delta.abs()].into_iter())?;
        } else {
            principal_out = sum([principal_out, delta.abs()].into_iter())?;
        }
        cash_count += 1;
    }
    let mut borrowed = [0_i64; 3];
    let mut lent = [0_i64; 3];
    let rows = sqlx::query("SELECT l.direction,i.principal_scaled-COALESCE(SUM(a.principal_scaled),0) AS principal,i.interest_scaled-COALESCE(SUM(a.interest_scaled),0) AS interest,i.fees_scaled-COALESCE(SUM(a.fees_scaled),0) AS fees FROM loan_installments i JOIN loans l ON l.id=i.loan_id LEFT JOIN loan_payment_allocations a ON a.installment_id=i.id WHERE i.superseded=0 AND substr(i.due_on,1,7)=? GROUP BY i.id")
        .bind(month.to_string()).fetch_all(&mut *connection).await.map_err(db)?;
    for row in rows {
        let totals = if row.get::<String, _>("direction") == "BORROWED" {
            &mut borrowed
        } else {
            &mut lent
        };
        for (index, field) in ["principal", "interest", "fees"].iter().enumerate() {
            totals[index] = sum([totals[index], row.get::<i64, _>(*field)].into_iter())?;
        }
    }
    let actual = sqlx::query("SELECT COUNT(*) AS count,COALESCE(SUM(CASE WHEN m.flow_type='INCOME' THEN CASE e.effect WHEN 'INCREASE' THEN e.amount_scaled ELSE -e.amount_scaled END ELSE CASE e.effect WHEN 'INCREASE' THEN -e.amount_scaled ELSE e.amount_scaled END END),0) AS net FROM actual_entries e JOIN monthly_items m ON m.id=e.monthly_item_id WHERE substr(e.occurred_on,1,7)=?")
        .bind(month.to_string()).fetch_one(&mut *connection).await.map_err(db)?;
    let cash = Decimal::new(actual.get("net"), 2) + Decimal::new(principal_in, 2)
        - Decimal::new(principal_out, 2);
    let actual_cash_net = if actual.get::<i64, _>("count") + cash_count > 0 {
        Some(
            SignedAmount::from_decimal(cash)
                .map_err(|e| AppError::from_domain(e, None))?
                .decimal_string(),
        )
    } else {
        None
    };
    Ok(LoanMonthSummary {
        month: month.to_string(),
        currency,
        has_loans: loans > 0,
        plan_review_required_count,
        actual_principal_in: money(principal_in)?,
        actual_principal_out: money(principal_out)?,
        actual_cash_net,
        planned_borrow_principal: money(borrowed[0])?,
        planned_borrow_charges: money(sum(borrowed[1..].iter().copied())?)?,
        planned_borrow_total: money(sum(borrowed.into_iter())?)?,
        planned_lent_principal: money(lent[0])?,
        planned_lent_charges: money(sum(lent[1..].iter().copied())?)?,
        planned_lent_total: money(sum(lent.into_iter())?)?,
    })
}
