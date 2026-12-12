use pfcm_domain::{Amount, YearMonth};
use sqlx::Row;
use uuid::Uuid;

use super::super::{
    error::AppError,
    service::{FinanceService, parse_uuid, timestamp},
};
use super::{
    allocation::{payment_allocations_on, prepare_payment_on},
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
        if let Some(rule) = &input.interest {
            validate_interest_rule(rule, started, today)?;
            interest_preview_for(principal, rule, &[], &[], today, None)?;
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
                || row.get::<String, _>("started_on") != started.to_string()
                || row.get::<i64, _>("opening_only") != i64::from(input.opening_only)
                || row.get::<Option<String>, _>("note") != normalized(input.note.clone())
                || interest_rule_on(&mut tx, &id).await? != input.interest
            {
                return Err(invalid("LOAN_DUPLICATE_REQUEST"));
            }
        } else {
            let now = timestamp();
            sqlx::query("INSERT INTO loans (id,name,counterparty,direction,currency_code,principal_scaled,started_on,opening_only,note,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)")
                .bind(&id).bind(input.name.trim()).bind(input.counterparty.trim()).bind(&input.direction)
                .bind(settings.value.base_currency().as_str()).bind(principal.scaled_i64()).bind(started.to_string())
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
                    None,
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

    pub async fn preview_loan_interest(
        &self,
        input: LoanInterestPreviewInput,
    ) -> Result<LoanInterestPreview, AppError> {
        let today = self.today()?;
        let _operation = self.operation_gate.read().await;
        parse_uuid(&input.loan_id, "loanId")?;
        let as_of = date(&input.as_of)?;
        if as_of > today {
            return Err(invalid("LOAN_INTEREST_DATE_INVALID"));
        }
        let store = self.current_store().await;
        let mut tx = store.pool().begin().await.map_err(db)?;
        let detail = detail_on(&mut tx, &input.loan_id, today).await?;
        if as_of < date(&detail.loan.started_on)? {
            return Err(invalid("LOAN_INTEREST_DATE_INVALID"));
        }
        if let Some(id) = &input.exclude_payment_id {
            parse_uuid(id, "excludePaymentId")?;
            if !detail.payments.iter().any(|row| row.id == *id) {
                return Err(invalid("NOT_FOUND"));
            }
        }
        let rule = detail
            .loan
            .interest
            .as_ref()
            .ok_or_else(|| invalid("LOAN_INTEREST_NOT_ENABLED"))?;
        let result = interest_preview_for(
            amount(&detail.loan.principal)?,
            rule,
            &detail.advances,
            &detail.payments,
            as_of,
            input.exclude_payment_id.as_deref(),
        )?;
        tx.commit().await.map_err(db)?;
        Ok(result)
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
        let editing = prepare_payment_on(&mut tx, &input).await?;
        let original_allocations = payment_allocations_for_on(&mut tx, &input.id).await?;
        if !editing {
            let existing =
                sqlx::query_scalar::<_, i64>("SELECT COUNT(*) FROM loan_payments WHERE id=?")
                    .bind(&input.id)
                    .fetch_one(&mut *tx)
                    .await
                    .map_err(db)?;
            if existing > 0 {
                tx.rollback().await.map_err(db)?;
                return Ok(original_allocations);
            }
        }
        if editing {
            detach_payment_on(&mut tx, &input.id).await?;
        }
        let allocations =
            payment_allocations_on(&mut tx, &input, &original_allocations, today).await?;
        // Preview never commits the temporary removal of an existing payment.
        tx.rollback().await.map_err(db)?;
        Ok(allocations)
    }

    pub async fn save_loan_payment(&self, input: LoanPaymentInput) -> Result<(), AppError> {
        // Automatic allocation is a preview operation. Saving always applies the
        // exact rows the user reviewed, including an explicit unassigned row.
        if input.allocations.is_empty() {
            return Err(invalid("LOAN_ALLOCATION_MISMATCH"));
        }
        let today = self.today()?;
        let _operation = self.operation_gate.write().await;
        let store = self.current_store().await;
        let mut tx = store.pool().begin().await.map_err(db)?;
        let editing = prepare_payment_on(&mut tx, &input).await?;
        let original_allocations = payment_allocations_for_on(&mut tx, &input.id).await?;
        if editing {
            detach_payment_on(&mut tx, &input.id).await?;
        } else if sqlx::query_scalar::<_, i64>("SELECT COUNT(*) FROM loan_payments WHERE id=?")
            .bind(&input.id)
            .fetch_one(&mut *tx)
            .await
            .map_err(db)?
            > 0
        {
            // A retry of an identical creation is already committed.
            return Ok(());
        }
        let allocations =
            payment_allocations_on(&mut tx, &input, &original_allocations, today).await?;
        let parts = components(&input.principal, &input.interest, &input.fees)?;
        let now = timestamp();
        sqlx::query("INSERT INTO loan_payments (id,loan_id,occurred_on,principal_scaled,interest_scaled,fees_scaled,note,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET occurred_on=excluded.occurred_on,principal_scaled=excluded.principal_scaled,interest_scaled=excluded.interest_scaled,fees_scaled=excluded.fees_scaled,note=excluded.note,updated_at=excluded.updated_at")
            .bind(&input.id).bind(&input.loan_id).bind(&input.occurred_on).bind(parts[0]).bind(parts[1]).bind(parts[2])
            .bind(normalized(input.note)).bind(&now).bind(&now).execute(&mut *tx).await.map_err(db)?;
        for allocation in allocations {
            let values = components(
                &allocation.principal,
                &allocation.interest,
                &allocation.fees,
            )?;
            sqlx::query("INSERT INTO loan_payment_allocations (id,payment_id,installment_id,principal_scaled,interest_scaled,fees_scaled) VALUES (?,?,?,?,?,?)")
                .bind(Uuid::new_v4().to_string()).bind(&input.id).bind(allocation.installment_id).bind(values[0]).bind(values[1]).bind(values[2])
                .execute(&mut *tx).await.map_err(db)?;
        }
        let charge = sum(parts[1..].iter().copied())?;
        if charge > 0 {
            post_charges_on(
                &mut tx,
                &input.loan_id,
                &input.id,
                date(&input.occurred_on)?,
                charge,
                &now,
            )
            .await?;
        }
        // A correction to an archived contract makes it visible again.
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
        let occurred_on = occurred_on.to_string();
        let existing = sqlx::query("SELECT * FROM loan_advances WHERE id=?")
            .bind(&id)
            .fetch_optional(&mut *tx)
            .await
            .map_err(db)?;
        if let Some(row) = existing {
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
        let loan_id: Option<String> = sqlx::query_scalar(
            "DELETE FROM loan_advances WHERE id=? AND updated_at=? RETURNING loan_id",
        )
        .bind(id)
        .bind(input.expected_updated_at)
        .fetch_optional(&mut *tx)
        .await
        .map_err(db)?;
        let loan_id = loan_id.ok_or_else(|| invalid("LOAN_STALE_RECORD"))?;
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
