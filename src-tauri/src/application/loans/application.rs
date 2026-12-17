use pfcm_domain::{Amount, YearMonth};
use sqlx::Row;
use uuid::Uuid;

use super::super::{
    error::AppError,
    service::{FinanceService, parse_uuid, timestamp},
};
use super::{
    allocation::{PaymentChange, prepare_payment_on},
    interest::*,
    monthly::month_summary_on,
    posting::{detach_payment_on, post_charges_on},
    queries::{detail_on, list_on, payment_allocations_for_on},
    schedule::{PreparedLoanSchedule, schedule_on},
    support::*,
    types::*,
};

impl FinanceService {
    pub async fn create_loan(&self, input: LoanInput) -> Result<LoanDto, AppError> {
        let today = self.today()?;
        let _operation = self.operation_gate.write().await;
        let id = parse_uuid(&input.id, "id")?.to_string();
        if input.name.trim().is_empty() || input.counterparty.trim().is_empty() {
            return Err(invalid("LOAN_NAME_REQUIRED"));
        }
        if !["BORROWED", "LENT"].contains(&input.direction.as_str()) {
            return Err(invalid("LOAN_DIRECTION_INVALID"));
        }
        let principal = amount(&input.principal)?;
        let started = date(&input.started_on)?;
        if principal == Amount::zero() || started > today {
            return Err(invalid("LOAN_DATE_OR_AMOUNT_INVALID"));
        }
        let initial_interest = amount(input.initial_interest.as_deref().unwrap_or("0"))?;
        let principal = principal
            .checked_add(initial_interest)
            .map_err(|error| AppError::from_domain(error, Some("initialInterest")))?;
        if let Some(rule) = &input.interest {
            validate_interest_rule(rule, started, today)?;
            interest_preview_for(principal, rule, &[], &[], today)?;
        }
        let settings = self.ensure_default_settings_unlocked().await?;
        let store = self.current_store().await;
        let mut tx = store.pool().begin().await.map_err(db)?;
        let existing = sqlx::query("SELECT * FROM loans WHERE id = ?")
            .bind(&id)
            .fetch_optional(&mut *tx)
            .await
            .map_err(db)?;
        if let Some(row) = existing {
            if row.get::<String, _>("name") != input.name.trim()
                || row.get::<String, _>("counterparty") != input.counterparty.trim()
                || row.get::<String, _>("direction") != input.direction
                || row.get::<i64, _>("principal_scaled") != principal.scaled_i64()
                || row.get::<i64, _>("initial_interest_scaled") != initial_interest.scaled_i64()
                || row.get::<String, _>("started_on") != started.to_string()
                || row.get::<i64, _>("opening_only") != i64::from(input.opening_only)
                || row.get::<Option<String>, _>("note") != normalized(input.note.clone())
                || interest_rule_on(&mut tx, &id).await? != input.interest
            {
                return Err(invalid("LOAN_DUPLICATE_REQUEST"));
            }
        } else {
            let now = timestamp();
            sqlx::query("INSERT INTO loans (id,name,counterparty,direction,currency_code,principal_scaled,initial_interest_scaled,started_on,opening_only,note,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)")
                .bind(&id).bind(input.name.trim()).bind(input.counterparty.trim()).bind(&input.direction)
                .bind(settings.value.base_currency().as_str()).bind(principal.scaled_i64()).bind(initial_interest.scaled_i64()).bind(started.to_string())
                .bind(input.opening_only).bind(normalized(input.note)).bind(&now).bind(&now).execute(&mut *tx).await.map_err(db)?;
            save_interest_rule_on(&mut tx, &id, input.interest.as_ref()).await?;
        }
        let result = detail_on(&mut tx, &id, today).await?.loan;
        tx.commit().await.map_err(db)?;
        Ok(result)
    }

    pub async fn list_loans(&self) -> Result<Vec<LoanDto>, AppError> {
        let today = self.today()?;
        let _operation = self.operation_gate.read().await;
        let store = self.current_store().await;
        let mut tx = store.pool().begin().await.map_err(db)?;
        let loans = list_on(&mut tx, today).await?;
        tx.commit().await.map_err(db)?;
        Ok(loans)
    }

    pub async fn get_loan(&self, id: String) -> Result<LoanDetailDto, AppError> {
        let today = self.today()?;
        let _operation = self.operation_gate.read().await;
        parse_uuid(&id, "id")?;
        let store = self.current_store().await;
        let mut tx = store.pool().begin().await.map_err(db)?;
        let result = detail_on(&mut tx, &id, today).await?;
        tx.commit().await.map_err(db)?;
        Ok(result)
    }

    pub async fn update_loan_metadata(&self, input: LoanMetadataInput) -> Result<(), AppError> {
        let today = self.today()?;
        let _operation = self.operation_gate.write().await;
        if input.name.trim().is_empty() || input.counterparty.trim().is_empty() {
            return Err(invalid("LOAN_NAME_REQUIRED"));
        }
        let store = self.current_store().await;
        let mut tx = store.pool().begin().await.map_err(db)?;
        let mut detail = detail_on(&mut tx, &input.id, today).await?;
        if let Some(update) = &input.interest {
            if let Some(rule) = &update.rule {
                validate_interest_rule(rule, date(&detail.loan.started_on)?, today)?;
                interest_preview_for(
                    amount(&detail.loan.principal)?,
                    rule,
                    &detail.advances,
                    &detail.payments,
                    today,
                )?;
            }
            save_interest_rule_on(&mut tx, &input.id, update.rule.as_ref()).await?;
            detail = detail_on(&mut tx, &input.id, today).await?;
        }
        if input.archived && detail.loan.status != "SETTLED" {
            return Err(invalid("LOAN_NOT_SETTLED"));
        }
        sqlx::query(
            "UPDATE loans SET name=?,counterparty=?,note=?,archived=?,updated_at=? WHERE id=?",
        )
        .bind(input.name.trim())
        .bind(input.counterparty.trim())
        .bind(normalized(input.note))
        .bind(input.archived)
        .bind(timestamp())
        .bind(&input.id)
        .execute(&mut *tx)
        .await
        .map_err(db)?;
        tx.commit().await.map_err(db)?;
        Ok(())
    }

    pub async fn preview_loan_schedule(
        &self,
        input: LoanScheduleInput,
    ) -> Result<LoanSchedulePreview, AppError> {
        let today = self.today()?;
        let _operation = self.operation_gate.read().await;
        let store = self.current_store().await;
        let mut tx = store.pool().begin().await.map_err(db)?;
        let result = schedule_on(&mut tx, &input, today).await?;
        tx.commit().await.map_err(db)?;
        Ok(result.preview)
    }

    pub async fn save_loan_schedule(&self, input: LoanScheduleInput) -> Result<(), AppError> {
        let _operation = self.operation_gate.write().await;
        let store = self.current_store().await;
        let mut tx = store
            .pool()
            .begin_with("BEGIN IMMEDIATE")
            .await
            .map_err(db)?;
        let today = self.today()?;
        let PreparedLoanSchedule {
            preview,
            corrected_past_ids,
        } = schedule_on(&mut tx, &input, today).await?;
        if input.expected_preview_revision.as_deref() != Some(preview.preview_revision.as_str()) {
            return Err(invalid("LOAN_STALE_RECORD"));
        }
        let now = timestamp();
        let version = Uuid::new_v4().to_string();
        sqlx::query("UPDATE loan_installments SET superseded=1 WHERE loan_id=? AND superseded=0 AND due_on>=?")
            .bind(&input.loan_id).bind(today.to_string()).execute(&mut *tx).await.map_err(db)?;
        for id in corrected_past_ids {
            sqlx::query("UPDATE loan_installments SET superseded=1 WHERE id=?")
                .bind(id)
                .execute(&mut *tx)
                .await
                .map_err(db)?;
        }
        sqlx::query("INSERT INTO loan_schedule_versions (id,loan_id,frequency,interval_count,method,period_rate_percent,note,created_at) VALUES (?,?,?,?,?,?,?,?)")
            .bind(&version).bind(&input.loan_id).bind(frequency_code(input.frequency)).bind(i64::from(input.interval_count))
            .bind(&input.method).bind(&input.period_rate_percent).bind(normalized(input.note)).bind(&now).execute(&mut *tx).await.map_err(db)?;
        // Even an empty replacement after early payoff must consume its preview.
        sqlx::query("UPDATE loans SET updated_at=? WHERE id=?")
            .bind(&now)
            .bind(&input.loan_id)
            .execute(&mut *tx)
            .await
            .map_err(db)?;
        for (index, row) in preview.rows.into_iter().enumerate() {
            sqlx::query("INSERT INTO loan_installments (id,loan_id,version_id,position,due_on,principal_scaled,interest_scaled,fees_scaled) VALUES (?,?,?,?,?,?,?,?)")
                .bind(Uuid::new_v4().to_string()).bind(&input.loan_id).bind(&version).bind(index as i64 + 1).bind(row.due_on.to_string())
                .bind(row.principal.scaled_i64()).bind(row.interest.scaled_i64()).bind(row.fees.scaled_i64()).execute(&mut *tx).await.map_err(db)?;
        }
        tx.commit().await.map_err(db)?;
        Ok(())
    }

    pub async fn preview_loan_payment(
        &self,
        input: LoanPaymentInput,
    ) -> Result<Vec<LoanAllocation>, AppError> {
        let today = self.today()?;
        let _operation = self.operation_gate.read().await;
        let store = self.current_store().await;
        let mut tx = store.pool().begin().await.map_err(db)?;
        let allocations = match prepare_payment_on(&mut tx, &input, today).await? {
            PaymentChange::Retry | PaymentChange::NoteOnly => {
                payment_allocations_for_on(&mut tx, &input.id).await?
            }
            PaymentChange::Replace(payment) => payment.rows,
        };
        // Preview never commits the temporary removal of an existing payment.
        tx.rollback().await.map_err(db)?;
        Ok(allocations)
    }

    pub async fn save_loan_payment(&self, input: LoanPaymentInput) -> Result<(), AppError> {
        if input.allocations.is_empty() {
            return Err(invalid("LOAN_ALLOCATION_MISMATCH"));
        }
        let _operation = self.operation_gate.write().await;
        let store = self.current_store().await;
        let mut tx = store
            .pool()
            .begin_with("BEGIN IMMEDIATE")
            .await
            .map_err(db)?;
        let today = self.today()?;
        let now = timestamp();
        match prepare_payment_on(&mut tx, &input, today).await? {
            PaymentChange::Retry => return Ok(()),
            PaymentChange::NoteOnly => {
                sqlx::query("UPDATE loan_payments SET note=?,updated_at=? WHERE id=?")
                    .bind(normalized(input.note))
                    .bind(&now)
                    .bind(&input.id)
                    .execute(&mut *tx)
                    .await
                    .map_err(db)?;
            }
            PaymentChange::Replace(payment) => {
                sqlx::query("INSERT INTO loan_payments (id,loan_id,occurred_on,principal_scaled,interest_scaled,fees_scaled,merged_payment,note,created_at,updated_at)
                    VALUES (?,?,?,?,?,?,1,?,?,?) ON CONFLICT(id) DO UPDATE SET occurred_on=excluded.occurred_on,
                    principal_scaled=excluded.principal_scaled,interest_scaled=excluded.interest_scaled,fees_scaled=excluded.fees_scaled,
                    merged_payment=1,note=excluded.note,updated_at=excluded.updated_at")
                    .bind(&input.id).bind(&input.loan_id).bind(&input.occurred_on)
                    .bind(payment.principal).bind(payment.amount - payment.principal).bind(payment.fees)
                    .bind(normalized(input.note)).bind(&now).bind(&now).execute(&mut *tx).await.map_err(db)?;
                for (row, principal) in payment.rows.into_iter().zip(payment.principal_by_row) {
                    sqlx::query("INSERT INTO loan_payment_allocations (id,payment_id,installment_id,principal_scaled,interest_scaled,fees_scaled) VALUES (?,?,?,?,?,?)")
                        .bind(Uuid::new_v4().to_string()).bind(&input.id).bind(row.installment_id)
                        .bind(principal).bind(amount(&row.amount)?.scaled_i64() - principal).bind(amount(&row.fees)?.scaled_i64())
                        .execute(&mut *tx).await.map_err(db)?;
                }
                if payment.fees > 0 {
                    post_charges_on(
                        &mut tx,
                        &input.loan_id,
                        &input.id,
                        date(&input.occurred_on)?,
                        payment.fees,
                        &now,
                    )
                    .await?;
                }
            }
        }
        sqlx::query("UPDATE loans SET archived=0,updated_at=? WHERE id=?")
            .bind(&now)
            .bind(&input.loan_id)
            .execute(&mut *tx)
            .await
            .map_err(db)?;
        tx.commit().await.map_err(db)?;
        Ok(())
    }

    pub async fn delete_loan_payment(&self, input: DeleteLoanActualInput) -> Result<(), AppError> {
        let _operation = self.operation_gate.write().await;
        let store = self.current_store().await;
        let mut tx = store.pool().begin().await.map_err(db)?;
        let row = sqlx::query("SELECT loan_id,updated_at FROM loan_payments WHERE id=?")
            .bind(&input.id)
            .fetch_one(&mut *tx)
            .await
            .map_err(db)?;
        if row.get::<String, _>("updated_at") != input.expected_updated_at {
            return Err(invalid("LOAN_STALE_RECORD"));
        }
        detach_payment_on(&mut tx, &input.id).await?;
        sqlx::query("DELETE FROM loan_payments WHERE id=?")
            .bind(&input.id)
            .execute(&mut *tx)
            .await
            .map_err(db)?;
        sqlx::query("UPDATE loans SET archived=0,updated_at=? WHERE id=?")
            .bind(timestamp())
            .bind(row.get::<String, _>("loan_id"))
            .execute(&mut *tx)
            .await
            .map_err(db)?;
        tx.commit().await.map_err(db)?;
        Ok(())
    }

    pub async fn save_loan_advance(&self, input: LoanAdvanceInput) -> Result<(), AppError> {
        let today = self.today()?;
        let _operation = self.operation_gate.write().await;
        let id = parse_uuid(&input.id, "id")?.to_string();
        let loan_id = parse_uuid(&input.loan_id, "loanId")?.to_string();
        let occurred_on = date(&input.occurred_on)?;
        let principal = amount(&input.principal)?.scaled_i64();
        let note = normalized(input.note);
        let store = self.current_store().await;
        let mut tx = store
            .pool()
            .begin_with("BEGIN IMMEDIATE")
            .await
            .map_err(db)?;
        let loan = sqlx::query("SELECT started_on,principal_scaled FROM loans WHERE id=?")
            .bind(&loan_id)
            .fetch_one(&mut *tx)
            .await
            .map_err(db)?;
        if principal == 0
            || occurred_on < date(&loan.get::<String, _>("started_on"))?
            || occurred_on > today
        {
            return Err(invalid("LOAN_ADVANCE_DATE_OR_AMOUNT_INVALID"));
        }
        let mut affected_from = occurred_on;
        let occurred_on = occurred_on.to_string();
        let existing = sqlx::query("SELECT * FROM loan_advances WHERE id=?")
            .bind(&id)
            .fetch_optional(&mut *tx)
            .await
            .map_err(db)?;
        if let Some(row) = existing {
            affected_from = affected_from.min(date(row.get("occurred_on"))?);
            if row.get::<String, _>("loan_id") != loan_id {
                return Err(invalid("LOAN_DUPLICATE_REQUEST"));
            }
            if let Some(revision) = &input.expected_updated_at {
                if *revision != row.get::<String, _>("updated_at") {
                    return Err(invalid("LOAN_STALE_RECORD"));
                }
            } else {
                if row.get::<String, _>("occurred_on") != occurred_on
                    || row.get::<i64, _>("principal_scaled") != principal
                    || row.get::<Option<String>, _>("note") != note
                {
                    return Err(invalid("LOAN_DUPLICATE_REQUEST"));
                }
                return Ok(());
            }
        } else if input.expected_updated_at.is_some() {
            return Err(invalid("LOAN_STALE_RECORD"));
        }
        let other_advances: i64 = sqlx::query_scalar(
            "SELECT COALESCE(SUM(principal_scaled),0) FROM loan_advances WHERE loan_id=? AND id!=?",
        )
        .bind(&loan_id)
        .bind(&id)
        .fetch_one(&mut *tx)
        .await
        .map_err(db)?;
        sum([loan.get("principal_scaled"), other_advances, principal].into_iter())?;
        let now = timestamp();
        sqlx::query(
            "INSERT INTO loan_advances (id,loan_id,occurred_on,principal_scaled,note,created_at,updated_at)
             VALUES (?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET occurred_on=excluded.occurred_on,
             principal_scaled=excluded.principal_scaled,note=excluded.note,updated_at=excluded.updated_at",
        )
        .bind(&id).bind(&loan_id).bind(occurred_on).bind(principal).bind(note).bind(&now).bind(&now)
        .execute(&mut *tx).await.map_err(db)?;
        if input.expected_updated_at.is_some() {
            validate_interest_coverage_on(&mut tx, &loan_id, affected_from, None).await?;
        }
        sqlx::query("UPDATE loans SET archived=0,updated_at=? WHERE id=?")
            .bind(now)
            .bind(loan_id)
            .execute(&mut *tx)
            .await
            .map_err(db)?;
        tx.commit().await.map_err(db)?;
        Ok(())
    }

    pub async fn delete_loan_advance(&self, input: DeleteLoanActualInput) -> Result<(), AppError> {
        let _operation = self.operation_gate.write().await;
        let id = parse_uuid(&input.id, "id")?.to_string();
        let store = self.current_store().await;
        let mut tx = store
            .pool()
            .begin_with("BEGIN IMMEDIATE")
            .await
            .map_err(db)?;
        let removed: Option<(String, String)> = sqlx::query_as(
            "DELETE FROM loan_advances WHERE id=? AND updated_at=? RETURNING loan_id,occurred_on",
        )
        .bind(id)
        .bind(input.expected_updated_at)
        .fetch_optional(&mut *tx)
        .await
        .map_err(db)?;
        let (loan_id, occurred) = removed.ok_or_else(|| invalid("LOAN_STALE_RECORD"))?;
        validate_interest_coverage_on(&mut tx, &loan_id, date(&occurred)?, None).await?;
        sqlx::query("UPDATE loans SET archived=0,updated_at=? WHERE id=?")
            .bind(timestamp())
            .bind(loan_id)
            .execute(&mut *tx)
            .await
            .map_err(db)?;
        tx.commit().await.map_err(db)?;
        Ok(())
    }

    pub async fn loan_month_summary(&self, month: String) -> Result<LoanMonthSummary, AppError> {
        let _operation = self.operation_gate.read().await;
        let month: YearMonth = month
            .parse()
            .map_err(|e| AppError::from_domain(e, Some("month")))?;
        self.loan_month_summary_unlocked(month).await
    }

    pub(crate) async fn loan_month_summary_unlocked(
        &self,
        month: YearMonth,
    ) -> Result<LoanMonthSummary, AppError> {
        let store = self.current_store().await;
        let mut tx = store.pool().begin().await.map_err(db)?;
        let result = month_summary_on(&mut tx, month).await?;
        tx.commit().await.map_err(db)?;
        Ok(result)
    }

    pub(crate) async fn reject_loan_monthly_write(&self, id: Uuid) -> Result<(), AppError> {
        let store = self.current_store().await;
        let count: i64 =
            sqlx::query_scalar("SELECT COUNT(*) FROM loan_monthly_items WHERE monthly_item_id=?")
                .bind(id.to_string())
                .fetch_one(store.pool())
                .await
                .map_err(db)?;
        if count > 0 {
            return Err(invalid("LOAN_MANAGED_ENTRY"));
        }
        Ok(())
    }
}
