use pfcm_domain::{SignedAmount, YearMonth};
use sqlx::{Row, SqliteConnection};

use super::super::error::AppError;
use super::{support::db, types::LoanMonthSummary};

fn monthly_money(cents: i128) -> Result<String, AppError> {
    SignedAmount::from_scaled_i128(cents)
        .map(|amount| amount.decimal_string())
        .map_err(|e| AppError::from_domain(e, None))
}

pub(super) async fn month_summary_on(
    connection: &mut SqliteConnection,
    month: YearMonth,
) -> Result<LoanMonthSummary, AppError> {
    let currency: String = sqlx::query_scalar("SELECT base_currency_code FROM settings WHERE id=1")
        .fetch_one(&mut *connection)
        .await
        .map_err(db)?;
    let has_loans: bool = sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM loans)")
        .fetch_one(&mut *connection)
        .await
        .map_err(db)?;
    let plan_review_required_count: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM (SELECT DISTINCT loan_id FROM loan_schedule_versions) v
         WHERE (SELECT SUM(m.delta_scaled) FROM loan_principal_movements m WHERE m.loan_id=v.loan_id)
         != (SELECT COALESCE(SUM(i.principal_scaled),0) FROM loan_installments i WHERE i.loan_id=v.loan_id AND i.superseded=0)
            - (SELECT COALESCE(SUM(a.principal_scaled),0) FROM loan_payment_allocations a
               JOIN loan_installments i ON i.id=a.installment_id WHERE i.loan_id=v.loan_id AND i.superseded=0)"
    ).fetch_one(&mut *connection).await.map_err(db)?;
    // Dates are stored as calendar days. Inclusive bounds also handle 9999-12.
    let start = month.database_anchor();
    let end = month.date_clamped_to_day(month.last_day()).to_string();
    // A month can combine several contracts whose individual amounts each fit i64.
    let mut cash_in = 0_i128;
    let mut cash_out = 0_i128;
    // Filtering the UNION view after joining materializes all movements. Keep
    // its three branches here with date filters pushed down. SQLite CROSS JOIN
    // keeps loans first so (loan_id, date) indexes support each lookup.
    // Opening interest is non-cash. Legacy interest is already in actual_entries.
    let rows = sqlx::query(
        "SELECT direction, principal_scaled AS delta_scaled, -initial_interest_scaled AS interest_delta FROM loans
         WHERE opening_only=0 AND started_on BETWEEN ?1 AND ?2
         UNION ALL
         SELECT l.direction, a.principal_scaled, 0 FROM loans l CROSS JOIN loan_advances a
         WHERE a.loan_id=l.id AND a.occurred_on BETWEEN ?1 AND ?2
         UNION ALL
         SELECT l.direction, -p.principal_scaled, CASE WHEN p.merged_payment=1 THEN -p.interest_scaled ELSE 0 END
         FROM loans l CROSS JOIN loan_payments p
         WHERE p.loan_id=l.id AND p.occurred_on BETWEEN ?1 AND ?2",
    )
    .bind(&start)
    .bind(&end)
    .fetch_all(&mut *connection)
    .await
    .map_err(db)?;
    let has_loan_cash = !rows.is_empty();
    for row in rows {
        let delta = i128::from(row.get::<i64, _>("delta_scaled"))
            + i128::from(row.get::<i64, _>("interest_delta"));
        let borrowed = row.get::<String, _>("direction") == "BORROWED";
        if (borrowed && delta > 0) || (!borrowed && delta < 0) {
            cash_in += delta.abs();
        } else {
            cash_out += delta.abs();
        }
    }
    let mut borrowed = [0_i128; 3];
    let mut lent = [0_i128; 3];
    let rows = sqlx::query(
        "SELECT l.direction,
                i.principal_scaled-COALESCE(SUM(a.principal_scaled),0) AS principal,
                i.interest_scaled-COALESCE(SUM(a.interest_scaled),0) AS interest,
                i.fees_scaled-COALESCE(SUM(a.fees_scaled),0) AS fees
         FROM loans l CROSS JOIN loan_installments i
         LEFT JOIN loan_payment_allocations a ON a.installment_id=i.id
         WHERE i.loan_id=l.id AND i.superseded=0 AND i.due_on BETWEEN ? AND ?
         GROUP BY i.id",
    )
    .bind(&start)
    .bind(&end)
    .fetch_all(&mut *connection)
    .await
    .map_err(db)?;
    for row in rows {
        let totals = if row.get::<String, _>("direction") == "BORROWED" {
            &mut borrowed
        } else {
            &mut lent
        };
        for (index, field) in ["principal", "interest", "fees"].iter().enumerate() {
            totals[index] += i128::from(row.get::<i64, _>(*field));
        }
    }
    let actual: Vec<i64> = sqlx::query_scalar(
        "SELECT CASE WHEN (m.flow_type = 'INCOME') = (e.effect = 'INCREASE')
                     THEN e.amount_scaled ELSE -e.amount_scaled END
         FROM actual_entries e JOIN monthly_items m ON m.id = e.monthly_item_id
         WHERE e.occurred_on BETWEEN ? AND ?",
    )
    .bind(&start)
    .bind(&end)
    .fetch_all(&mut *connection)
    .await
    .map_err(db)?;
    let actual_cash_net = if !actual.is_empty() || has_loan_cash {
        let cash = actual.into_iter().map(i128::from).sum::<i128>();
        Some(monthly_money(cash + cash_in - cash_out)?)
    } else {
        None
    };
    Ok(LoanMonthSummary {
        month: month.to_string(),
        currency,
        has_loans,
        plan_review_required_count,
        actual_loan_in: monthly_money(cash_in)?,
        actual_loan_out: monthly_money(cash_out)?,
        actual_cash_net,
        planned_borrow_amount: monthly_money(borrowed[0] + borrowed[1])?,
        planned_borrow_fees: monthly_money(borrowed[2])?,
        planned_borrow_total: monthly_money(borrowed.into_iter().sum())?,
        planned_lent_amount: monthly_money(lent[0] + lent[1])?,
        planned_lent_fees: monthly_money(lent[2])?,
        planned_lent_total: monthly_money(lent.into_iter().sum())?,
    })
}
