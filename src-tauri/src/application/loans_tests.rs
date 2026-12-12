use pfcm_domain::{LoanFrequency, LoanScheduleRow};
use rust_decimal::Decimal;
use uuid::Uuid;

use super::{
    loans::types::*,
    service::{FinanceService, current_natural_date},
};
use crate::{
    application::dto::{ActualEntryInputDto, DeleteManualMonthlyItemInputDto, SettingsInputDto},
    infrastructure::{Store, open_memory_database},
};

async fn service() -> FinanceService {
    let service = FinanceService::new(open_memory_database().await.unwrap()).unwrap();
    service.ensure_default_settings().await.unwrap();
    service
}
fn on_date(store: Store, date: &str) -> FinanceService {
    FinanceService::with_clock(
        store,
        std::sync::Arc::new(super::clock::FixedClock(date.parse().unwrap())),
    )
    .unwrap()
}

async fn commit_schedule(service: &FinanceService, mut input: LoanScheduleInput) {
    input.expected_preview_revision = Some(
        service
            .preview_loan_schedule(input.clone())
            .await
            .unwrap()
            .preview_revision,
    );
    service.save_loan_schedule(input).await.unwrap();
}

async fn commit_payment(service: &FinanceService, mut input: LoanPaymentInput) {
    input.allocations = service.preview_loan_payment(input.clone()).await.unwrap();
    service.save_loan_payment(input).await.unwrap();
}

fn creation(direction: &str, opening_only: bool) -> LoanInput {
    LoanInput {
        id: Uuid::new_v4().to_string(),
        name: "测试借贷".into(),
        counterparty: "对方".into(),
        direction: direction.into(),
        principal: "1000.00".into(),
        started_on: "2000-01-01".into(),
        opening_only,
        note: None,
        interest: None,
    }
}
fn schedule(loan: &LoanDto, frequency: LoanFrequency) -> LoanScheduleInput {
    LoanScheduleInput {
        loan_id: loan.id.clone(),
        frequency,
        interval_count: 1,
        first_date: "2000-01-31".into(),
        count: 4,
        method: "EQUAL_PRINCIPAL".into(),
        period_rate_percent: "1".into(),
        note: None,
        rows: vec![],
        correct_past_installments: false,
        expected_preview_revision: None,
    }
}
fn payment(loan: &LoanDto, principal: &str, interest: &str, fees: &str) -> LoanPaymentInput {
    LoanPaymentInput {
        id: Uuid::new_v4().to_string(),
        loan_id: loan.id.clone(),
        expected_updated_at: None,
        occurred_on: "2000-02-10".into(),
        principal: principal.into(),
        interest: interest.into(),
        fees: fees.into(),
        note: None,
        allocations: vec![],
    }
}

fn unassigned(mut input: LoanPaymentInput) -> LoanPaymentInput {
    input.allocations = vec![LoanAllocation {
        installment_id: None,
        principal: input.principal.clone(),
        interest: input.interest.clone(),
        fees: input.fees.clone(),
    }];
    input
}

fn advance(loan: &LoanDto, principal: &str) -> LoanAdvanceInput {
    LoanAdvanceInput {
        id: Uuid::new_v4().to_string(),
        loan_id: loan.id.clone(),
        expected_updated_at: None,
        occurred_on: "2000-02-12".into(),
        principal: principal.into(),
        note: Some("追加本金".into()),
    }
}

#[tokio::test]
async fn ordinary_schedule_requires_the_same_preview_on_the_same_day_and_contract() {
    let store = service().await.current_store().await;
    let today = on_date(store.clone(), "2026-12-12");
    let tomorrow = on_date(store, "2026-12-13");
    let loan = today.create_loan(creation("BORROWED", true)).await.unwrap();
    let mut plan = schedule(&loan, LoanFrequency::Month);
    plan.first_date = "2026-12-12".into();
    plan.count = 2;
    plan.period_rate_percent = "0".into();
    commit_schedule(&today, plan.clone()).await;

    plan.first_date = "2026-12-13".into();
    let preview = today.preview_loan_schedule(plan.clone()).await.unwrap();
    assert_eq!(preview.rows[0].principal.to_string(), "500.00");
    assert_eq!(
        today
            .save_loan_schedule(plan.clone())
            .await
            .unwrap_err()
            .error_code,
        "LOAN_STALE_RECORD"
    );
    plan.expected_preview_revision = Some(preview.preview_revision);
    assert_eq!(
        tomorrow
            .save_loan_schedule(plan.clone())
            .await
            .unwrap_err()
            .error_code,
        "LOAN_STALE_RECORD"
    );
    let preview = tomorrow.preview_loan_schedule(plan.clone()).await.unwrap();
    assert_eq!(preview.preserved_count, 1);
    assert_eq!(preview.rows[0].principal.to_string(), "250.00");
    plan.expected_preview_revision = Some(preview.preview_revision);
    let mut repayment = payment(&loan, "150", "0", "0");
    repayment.occurred_on = "2026-12-13".into();
    let reviewed = tomorrow
        .preview_loan_payment(repayment.clone())
        .await
        .unwrap();
    assert_eq!(
        tomorrow
            .save_loan_payment(repayment.clone())
            .await
            .unwrap_err()
            .error_code,
        "LOAN_ALLOCATION_MISMATCH"
    );
    assert!(
        tomorrow
            .get_loan(loan.id.clone())
            .await
            .unwrap()
            .payments
            .is_empty()
    );
    repayment.allocations = reviewed.clone();
    tomorrow.save_loan_payment(repayment).await.unwrap();
    assert_eq!(
        tomorrow
            .save_loan_schedule(plan.clone())
            .await
            .unwrap_err()
            .error_code,
        "LOAN_STALE_RECORD"
    );
    let detail = tomorrow.get_loan(loan.id.clone()).await.unwrap();
    assert_eq!(detail.versions.len(), 1);
    assert_eq!(detail.payments[0].allocations, reviewed);
    commit_schedule(&tomorrow, plan).await;
    let detail = tomorrow.get_loan(loan.id).await.unwrap();
    assert_eq!(detail.versions.len(), 2);
    assert_eq!(
        detail
            .installments
            .iter()
            .filter(|row| !row.superseded && row.principal == "250.00")
            .count(),
        2
    );
}

#[tokio::test]
async fn monthly_cash_and_plan_totals_can_exceed_the_per_contract_limit() {
    let service = service().await;
    for _ in 0..2 {
        let mut input = creation("BORROWED", false);
        input.principal = "50000000000000000.00".into();
        let loan = service.create_loan(input).await.unwrap();
        let mut plan = schedule(&loan, LoanFrequency::Month);
        plan.count = 1;
        plan.period_rate_percent = "0".into();
        commit_schedule(&service, plan).await;
    }
    let summary = service.loan_month_summary("2000-01".into()).await.unwrap();
    let total = "100000000000000000.00";
    assert_eq!(summary.actual_principal_in, total);
    assert_eq!(summary.actual_cash_net.as_deref(), Some(total));
    assert_eq!(summary.planned_borrow_total, total);
}

#[tokio::test]
async fn month_summary_includes_both_boundary_dates_and_excludes_adjacent_months() {
    let service = on_date(service().await.current_store().await, "2024-03-01");
    let mut input = creation("BORROWED", false);
    input.started_on = "2023-12-31".into();
    let loan = service.create_loan(input).await.unwrap();
    let mut plan = schedule(&loan, LoanFrequency::Month);
    plan.first_date = "2023-12-31".into();
    plan.period_rate_percent = "0".into();
    commit_schedule(&service, plan).await;
    for date in ["2024-01-01", "2024-02-01", "2024-02-29", "2024-03-01"] {
        let mut repayment = payment(&loan, "10", "1", "2");
        repayment.occurred_on = date.into();
        commit_payment(&service, repayment).await;
    }
    for (month, cash, planned) in [
        ("2023-12", "1000.00", "210.00"),
        ("2024-01", "-13.00", "250.00"),
        ("2024-02", "-26.00", "250.00"),
        ("2024-03", "-13.00", "250.00"),
    ] {
        let summary = service.loan_month_summary(month.into()).await.unwrap();
        assert_eq!(summary.actual_cash_net.as_deref(), Some(cash));
        assert_eq!(summary.planned_borrow_total, planned);
    }
    assert_eq!(
        service
            .loan_month_summary("9999-12".into())
            .await
            .unwrap()
            .actual_cash_net,
        None
    );
}

#[tokio::test]
async fn advances_update_principal_and_cash_months_in_both_directions() {
    for direction in ["BORROWED", "LENT"] {
        let service = service().await;
        let loan = service
            .create_loan(creation(direction, true))
            .await
            .unwrap();
        let mut input = advance(&loan, "200");
        service.save_loan_advance(input.clone()).await.unwrap();
        service.save_loan_advance(input.clone()).await.unwrap();
        let detail = service.get_loan(loan.id.clone()).await.unwrap();
        assert_eq!(detail.advances.len(), 1);
        assert_eq!(detail.loan.principal, "1000.00");
        assert_eq!(detail.loan.total_principal, "1200.00");
        assert_eq!(detail.loan.remaining_principal, "1200.00");
        let february = service.loan_month_summary("2000-02".into()).await.unwrap();
        let (inflow, outflow) = if direction == "BORROWED" {
            ("200.00", "0.00")
        } else {
            ("0.00", "200.00")
        };
        assert_eq!(february.actual_principal_in, inflow);
        assert_eq!(february.actual_principal_out, outflow);
        let report = service.month_analytics("2000-02".into()).await.unwrap();
        assert_eq!(report.income.actual_to_date, None);
        assert_eq!(report.expense.actual_to_date, None);
        assert_eq!(service.list_existing_months().await.unwrap(), ["2000-02"]);

        input.expected_updated_at = Some(detail.advances[0].updated_at.clone());
        input.occurred_on = "2000-03-05".into();
        input.principal = "250".into();
        service.save_loan_advance(input.clone()).await.unwrap();
        assert_eq!(
            service
                .save_loan_advance(input)
                .await
                .unwrap_err()
                .error_code,
            "LOAN_STALE_RECORD"
        );
        let detail = service.get_loan(loan.id.clone()).await.unwrap();
        assert_eq!(detail.loan.remaining_principal, "1250.00");
        assert_eq!(detail.advances[0].occurred_on, "2000-03-05");
        assert_eq!(service.list_existing_months().await.unwrap(), ["2000-03"]);
        let march = service.loan_month_summary("2000-03".into()).await.unwrap();
        assert_eq!(
            march.actual_cash_net.as_deref(),
            Some(if direction == "BORROWED" {
                "250.00"
            } else {
                "-250.00"
            })
        );

        service
            .delete_loan_advance(DeleteLoanActualInput {
                id: detail.advances[0].id.clone(),
                expected_updated_at: detail.advances[0].updated_at.clone(),
            })
            .await
            .unwrap();
        assert_eq!(
            service
                .get_loan(loan.id)
                .await
                .unwrap()
                .loan
                .remaining_principal,
            "1000.00"
        );
        assert!(service.list_existing_months().await.unwrap().is_empty());
    }
}

#[tokio::test]
async fn advances_require_plan_review_and_cannot_fund_earlier_payments() {
    let service = service().await;
    let loan = service
        .create_loan(creation("BORROWED", true))
        .await
        .unwrap();
    let next_month = current_natural_date()
        .unwrap()
        .year_month()
        .next_month()
        .unwrap();
    let mut plan = schedule(&loan, LoanFrequency::Month);
    plan.first_date = next_month.first_date().to_string();
    plan.count = 1;
    plan.period_rate_percent = "0".into();
    commit_schedule(&service, plan.clone()).await;
    let mut input = advance(&loan, "250");
    service.save_loan_advance(input.clone()).await.unwrap();

    let detail = service.get_loan(loan.id.clone()).await.unwrap();
    assert!(detail.loan.plan_review_required);
    assert_eq!(detail.installments[0].principal, "1000.00");
    assert_eq!(
        service.budget_projection().await.unwrap_err().error_code,
        "LOAN_PLAN_REVIEW_REQUIRED"
    );
    let mut repayment = payment(&loan, "1250", "0", "0");
    assert_eq!(
        service
            .preview_loan_payment(repayment.clone())
            .await
            .unwrap_err()
            .error_code,
        "LOAN_PRINCIPAL_OVERPAYMENT"
    );
    assert_eq!(
        service
            .save_loan_payment(unassigned(repayment.clone()))
            .await
            .unwrap_err()
            .error_code,
        "LOAN_PRINCIPAL_OVERPAYMENT"
    );

    assert_eq!(
        service
            .preview_loan_schedule(plan.clone())
            .await
            .unwrap()
            .principal_to_schedule,
        "1250.00"
    );
    commit_schedule(&service, plan).await;
    assert_eq!(
        service
            .budget_projection()
            .await
            .unwrap()
            .loan_principal_due,
        "1250.00"
    );
    repayment.occurred_on = input.occurred_on.clone();
    commit_payment(&service, repayment).await;
    let detail = service.get_loan(loan.id.clone()).await.unwrap();
    assert_eq!(detail.loan.status, "SETTLED");

    let revision = detail.advances[0].updated_at.clone();
    input.expected_updated_at = Some(revision.clone());
    input.occurred_on = "2000-03-01".into();
    assert_eq!(
        service
            .save_loan_advance(input.clone())
            .await
            .unwrap_err()
            .error_code,
        "LOAN_ADVANCE_HAS_REPAYMENTS"
    );
    assert_eq!(
        service
            .delete_loan_advance(DeleteLoanActualInput {
                id: input.id,
                expected_updated_at: revision,
            })
            .await
            .unwrap_err()
            .error_code,
        "LOAN_ADVANCE_HAS_REPAYMENTS"
    );
    let unchanged = service.get_loan(loan.id).await.unwrap();
    assert_eq!(unchanged.advances[0].occurred_on, "2000-02-12");
    assert_eq!(unchanged.loan.remaining_principal, "0.00");
}

#[tokio::test]
async fn explicit_past_installment_correction_keeps_original_rows_and_payments() {
    let service = service().await;
    let loan = service
        .create_loan(creation("BORROWED", true))
        .await
        .unwrap();
    service
        .save_loan_advance(advance(&loan, "250"))
        .await
        .unwrap();
    let next_month = current_natural_date()
        .unwrap()
        .year_month()
        .next_month()
        .unwrap();
    let mut plan = schedule(&loan, LoanFrequency::Month);
    plan.method = "MANUAL".into();
    plan.rows = [
        "2000-03-01",
        "2000-04-01",
        "2000-05-01",
        "2000-06-01",
        "2000-07-01",
    ]
    .into_iter()
    .map(|due_on| LoanScheduleRow {
        due_on: due_on.parse().unwrap(),
        principal: "250".parse().unwrap(),
        interest: "10".parse().unwrap(),
        fees: "0".parse().unwrap(),
    })
    .collect();
    plan.rows.push(LoanScheduleRow {
        due_on: next_month.first_date(),
        principal: "0".parse().unwrap(),
        interest: "5".parse().unwrap(),
        fees: "0".parse().unwrap(),
    });
    commit_schedule(&service, plan.clone()).await;
    let mut repayment = payment(&loan, "300", "1", "0");
    repayment.occurred_on = "2000-03-10".into();
    commit_payment(&service, repayment).await;
    let original = service.get_loan(loan.id.clone()).await.unwrap();
    service
        .delete_loan_advance(DeleteLoanActualInput {
            id: original.advances[0].id.clone(),
            expected_updated_at: original.advances[0].updated_at.clone(),
        })
        .await
        .unwrap();
    assert_eq!(
        service.budget_projection().await.unwrap_err().error_code,
        "LOAN_PLAN_REVIEW_REQUIRED"
    );
    assert_eq!(
        service
            .preview_loan_schedule(plan.clone())
            .await
            .unwrap_err()
            .error_code,
        "LOAN_PAST_INSTALLMENTS_CORRECTION_REQUIRED"
    );

    plan.correct_past_installments = true;
    plan.rows = vec![
        LoanScheduleRow {
            due_on: "2000-04-01".parse().unwrap(),
            principal: "200".parse().unwrap(),
            interest: "3".parse().unwrap(),
            fees: "0".parse().unwrap(),
        },
        LoanScheduleRow {
            due_on: next_month.first_date(),
            principal: "500".parse().unwrap(),
            interest: "5".parse().unwrap(),
            fees: "0".parse().unwrap(),
        },
    ];
    let preview = service.preview_loan_schedule(plan.clone()).await.unwrap();
    assert_eq!(preview.principal_to_schedule, "700.00");
    assert_eq!(preview.preserved_count, 1);
    assert_eq!(preview.corrected_past_count, 4);
    assert_eq!(preview.rows, plan.rows);
    assert_eq!(
        service
            .save_loan_schedule(plan.clone())
            .await
            .unwrap_err()
            .error_code,
        "LOAN_STALE_RECORD"
    );
    plan.expected_preview_revision = Some(preview.preview_revision);
    let mut interest_payment = payment(&loan, "0", "1", "0");
    interest_payment.occurred_on = "2000-03-11".into();
    interest_payment.allocations = vec![LoanAllocation {
        installment_id: Some(original.installments.last().unwrap().id.clone()),
        principal: "0".into(),
        interest: "1".into(),
        fees: "0".into(),
    }];
    service.save_loan_payment(interest_payment).await.unwrap();
    assert_eq!(
        service
            .save_loan_schedule(plan.clone())
            .await
            .unwrap_err()
            .error_code,
        "LOAN_STALE_RECORD"
    );
    let original = service.get_loan(loan.id.clone()).await.unwrap();
    assert_eq!(original.versions.len(), 1);

    plan.rows[1].interest = "4".parse().unwrap();
    let preview = service.preview_loan_schedule(plan.clone()).await.unwrap();
    plan.expected_preview_revision = Some(preview.preview_revision);
    service.save_loan_schedule(plan).await.unwrap();
    let detail = service.get_loan(loan.id.clone()).await.unwrap();
    assert_eq!(detail.versions.len(), 2);
    assert!(!detail.loan.plan_review_required);
    assert_eq!(detail.loan.remaining_principal, "700.00");
    assert_eq!(detail.loan.scheduled_remaining_principal, "700.00");
    for (index, old) in original.installments.iter().enumerate() {
        let retained = detail
            .installments
            .iter()
            .find(|row| row.id == old.id)
            .unwrap();
        assert_eq!(retained.due_on, old.due_on);
        assert_eq!(retained.principal, old.principal);
        assert_eq!(retained.paid_principal, old.paid_principal);
        assert_eq!(retained.remaining_interest, old.remaining_interest);
        assert_eq!(retained.superseded, index != 0);
    }
    assert_eq!(detail.payments.len(), original.payments.len());
    for (current, original) in detail.payments.iter().zip(original.payments.iter()) {
        assert_eq!(current.id, original.id);
        assert_eq!(current.allocations, original.allocations);
    }
    assert_eq!(
        service
            .month_analytics("2000-03".into())
            .await
            .unwrap()
            .expense
            .actual_to_date
            .as_deref(),
        Some("2.00")
    );
    let projection = service.budget_projection().await.unwrap();
    assert_eq!(projection.loan_principal_due, "500.00");
    assert_eq!(projection.loan_interest_expenses, "4.00");
}

#[tokio::test]
async fn preview_of_an_already_committed_request_returns_its_original_allocations() {
    let service = service().await;
    let loan = service
        .create_loan(creation("BORROWED", true))
        .await
        .unwrap();
    commit_schedule(&service, schedule(&loan, LoanFrequency::Month)).await;
    let mut input = payment(&loan, "250", "10", "0");
    input.allocations = service.preview_loan_payment(input.clone()).await.unwrap();
    service.save_loan_payment(input.clone()).await.unwrap();
    let preview = service.preview_loan_payment(input.clone()).await.unwrap();
    assert_eq!(preview, input.allocations);
    service.save_loan_payment(input).await.unwrap();
    assert_eq!(service.get_loan(loan.id).await.unwrap().payments.len(), 1);
}

#[tokio::test]
async fn editing_payments_preserves_the_principal_basis_already_used_by_later_plans() {
    for paid_before_plan in [true, false] {
        let service = service().await;
        let loan = service
            .create_loan(creation("BORROWED", true))
            .await
            .unwrap();
        let next = current_natural_date()
            .unwrap()
            .year_month()
            .next_month()
            .unwrap();
        let mut plan = schedule(&loan, LoanFrequency::Month);
        plan.first_date = next.first_date().to_string();
        if !paid_before_plan {
            commit_schedule(&service, plan.clone()).await;
        }
        let mut input = payment(&loan, "250", "0", "0");
        commit_payment(&service, input.clone()).await;
        plan.count = 3;
        commit_schedule(&service, plan).await;
        let recorded = service
            .get_loan(loan.id.clone())
            .await
            .unwrap()
            .payments
            .remove(0);
        input.expected_updated_at = Some(recorded.updated_at);
        input.allocations = recorded.allocations;
        input.note = Some("只修正备注".into());
        service.save_loan_payment(input.clone()).await.unwrap();
        assert!(
            !service
                .get_loan(loan.id.clone())
                .await
                .unwrap()
                .loan
                .plan_review_required
        );
        let recorded = service
            .get_loan(loan.id.clone())
            .await
            .unwrap()
            .payments
            .remove(0);
        input.expected_updated_at = Some(recorded.updated_at);
        input.principal = "350".into();
        input.allocations.clear();
        input.allocations = service.preview_loan_payment(input.clone()).await.unwrap();
        service.save_loan_payment(input).await.unwrap();
        let updated = service.get_loan(loan.id).await.unwrap();
        assert_eq!(updated.loan.remaining_principal, "650.00");
        assert_eq!(updated.loan.scheduled_remaining_principal, "650.00");
        assert!(!updated.loan.plan_review_required);
    }
}

#[tokio::test]
async fn correcting_a_payment_used_by_a_replacement_plan_requires_plan_review_before_forecasting() {
    let service = service().await;
    let loan = service
        .create_loan(creation("BORROWED", true))
        .await
        .unwrap();
    let next = current_natural_date()
        .unwrap()
        .year_month()
        .next_month()
        .unwrap();
    let mut original = schedule(&loan, LoanFrequency::Month);
    original.first_date = next.first_date().to_string();
    commit_schedule(&service, original.clone()).await;
    let input = payment(&loan, "250", "0", "0");
    commit_payment(&service, input.clone()).await;
    let mut replacement = original.clone();
    replacement.count = 3;
    commit_schedule(&service, replacement).await;
    let recorded = service
        .get_loan(loan.id.clone())
        .await
        .unwrap()
        .payments
        .remove(0);
    service
        .delete_loan_payment(DeleteLoanActualInput {
            id: input.id,
            expected_updated_at: recorded.updated_at,
        })
        .await
        .unwrap();
    assert_eq!(
        service
            .get_loan(loan.id.clone())
            .await
            .unwrap()
            .loan
            .remaining_principal,
        "1000.00"
    );
    assert_eq!(
        service.budget_projection().await.unwrap_err().error_code,
        "LOAN_PLAN_REVIEW_REQUIRED"
    );
    commit_schedule(&service, original).await;
    assert_eq!(
        service
            .budget_projection()
            .await
            .unwrap()
            .loan_principal_due,
        "250.00"
    );
}

#[tokio::test]
async fn full_principal_payment_can_be_corrected_without_bypassing_the_database_limit() {
    let service = service().await;
    let loan = service
        .create_loan(creation("BORROWED", true))
        .await
        .unwrap();
    let mut input = payment(&loan, "1000", "0", "0");
    commit_payment(&service, input.clone()).await;
    let recorded = service
        .get_loan(loan.id.clone())
        .await
        .unwrap()
        .payments
        .remove(0);
    input.expected_updated_at = Some(recorded.updated_at);
    input.note = Some("修正备注".into());
    commit_payment(&service, input).await;
    assert_eq!(
        service
            .get_loan(loan.id)
            .await
            .unwrap()
            .loan
            .remaining_principal,
        "0.00"
    );
}

#[tokio::test]
async fn loan_migrations_preserve_existing_financial_rows() {
    let pool = sqlx::sqlite::SqlitePoolOptions::new()
        .max_connections(1)
        .connect("sqlite::memory:")
        .await
        .unwrap();
    sqlx::raw_sql("PRAGMA foreign_keys=ON;")
        .execute(&pool)
        .await
        .unwrap();
    for sql in [
        include_str!("../../migrations/0001_initial_release.sql"),
        include_str!("../../migrations/0002_remove_monthly_item_status.sql"),
        include_str!("../../migrations/0003_remove_next_month_goal.sql"),
        include_str!("../../migrations/0004_add_automatic_rate_refresh.sql"),
        include_str!("../../migrations/0005_add_software_update_preferences.sql"),
        include_str!("../../tests/fixtures/schema5_budget_specials.sql"),
        include_str!("../../migrations/0006_budget_specials.sql"),
    ] {
        sqlx::raw_sql(sql).execute(&pool).await.unwrap();
    }
    let before: Vec<(String, i64, i64, i64, String)> = sqlx::query_as("SELECT id,amount_scaled,source_amount_scaled,exchange_rate_scaled,note FROM actual_entries ORDER BY id").fetch_all(&pool).await.unwrap();
    let snapshots: Vec<(String, String, i64)> = sqlx::query_as(
        "SELECT id,snapshot_name,planned_amount_scaled FROM monthly_items ORDER BY id",
    )
    .fetch_all(&pool)
    .await
    .unwrap();
    sqlx::raw_sql(include_str!("../../migrations/0007_loans.sql"))
        .execute(&pool)
        .await
        .unwrap();
    let loan_id = Uuid::new_v4().to_string();
    let payment_id = Uuid::new_v4().to_string();
    sqlx::query(
        "INSERT INTO loans (id,name,counterparty,direction,currency_code,principal_scaled,started_on,opening_only,created_at,updated_at)
         VALUES (?,'旧合同','对方','BORROWED','CNY',100000,'2000-01-01',1,'2000-01-01','2000-01-01')",
    )
    .bind(&loan_id)
    .execute(&pool)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO loan_payments (id,loan_id,occurred_on,principal_scaled,interest_scaled,fees_scaled,created_at,updated_at)
         VALUES (?,?,'2000-02-10',20000,0,0,'2000-02-10','2000-02-10')",
    )
    .bind(&payment_id)
    .bind(&loan_id)
    .execute(&pool)
    .await
    .unwrap();
    sqlx::raw_sql(include_str!("../../migrations/0008_loan_advances.sql"))
        .execute(&pool)
        .await
        .unwrap();
    sqlx::raw_sql(include_str!("../../migrations/0010_loan_interest.sql"))
        .execute(&pool)
        .await
        .unwrap();
    let after: Vec<(String, i64, i64, i64, String)> = sqlx::query_as("SELECT id,amount_scaled,source_amount_scaled,exchange_rate_scaled,note FROM actual_entries ORDER BY id").fetch_all(&pool).await.unwrap();
    assert_eq!(before, after);
    assert_eq!(
        snapshots,
        sqlx::query_as::<_, (String, String, i64)>(
            "SELECT id,snapshot_name,planned_amount_scaled FROM monthly_items ORDER BY id"
        )
        .fetch_all(&pool)
        .await
        .unwrap()
    );
    let service = FinanceService::new(Store::new(pool.clone())).unwrap();
    let detail = service.get_loan(loan_id).await.unwrap();
    assert!(detail.advances.is_empty());
    assert!(detail.loan.interest.is_none());
    assert_eq!(detail.loan.remaining_principal, "800.00");
    assert_eq!(detail.payments[0].id, payment_id);
    assert!(
        sqlx::query("PRAGMA foreign_key_check")
            .fetch_all(&pool)
            .await
            .unwrap()
            .is_empty()
    );
}

#[tokio::test]
async fn repayments_in_both_directions_separate_principal_from_income_and_expense() {
    for (direction, frequency, stored_frequency, second_due) in [
        ("BORROWED", LoanFrequency::Day, "DAY", "2000-02-01"),
        ("LENT", LoanFrequency::Year, "YEAR", "2001-01-31"),
    ] {
        let service = service().await;
        let loan = service
            .create_loan(creation(direction, false))
            .await
            .unwrap();
        let input = schedule(&loan, frequency);
        let preview = service.preview_loan_schedule(input.clone()).await.unwrap();
        assert_eq!(preview.rows.len(), 4);
        assert_eq!(preview.principal_to_schedule, "1000.00");
        commit_schedule(&service, input).await;

        let mut actual = payment(&loan, "400.00", "10.00", "2.00");
        actual.allocations = service.preview_loan_payment(actual.clone()).await.unwrap();
        service.save_loan_payment(actual.clone()).await.unwrap();
        service.save_loan_payment(actual).await.unwrap(); // retry cannot post twice
        let detail = service.get_loan(loan.id.clone()).await.unwrap();
        assert_eq!(detail.versions[0].frequency, stored_frequency);
        assert_eq!(detail.installments[1].due_on, second_due);
        assert_eq!(detail.installments[0].paid_principal, "250.00");
        assert_eq!(detail.installments[1].paid_principal, "150.00");
        assert_eq!(detail.loan.remaining_principal, "600.00");
        assert_eq!(detail.payments.len(), 1);
        assert_eq!(detail.payments[0].total, "412.00");
        assert_eq!(
            detail.payments[0]
                .allocations
                .iter()
                .filter(|a| a.installment_id.is_some())
                .count(),
            2
        );

        let report = service.month_analytics("2000-02".into()).await.unwrap();
        let initial = service.loan_month_summary("2000-01".into()).await.unwrap();
        let repayment = service.loan_month_summary("2000-02".into()).await.unwrap();
        if direction == "BORROWED" {
            assert_eq!(report.expense.actual_to_date.as_deref(), Some("12.00"));
            assert_eq!(report.income.actual_to_date, None);
            assert_eq!(initial.actual_cash_net.as_deref(), Some("1000.00"));
            assert_eq!(repayment.actual_cash_net.as_deref(), Some("-412.00"));
        } else {
            assert_eq!(report.income.actual_to_date.as_deref(), Some("12.00"));
            assert_eq!(report.expense.actual_to_date, None);
            assert_eq!(initial.actual_cash_net.as_deref(), Some("-1000.00"));
            assert_eq!(repayment.actual_cash_net.as_deref(), Some("412.00"));
        }
        assert_eq!(
            service.list_monthly_items("2000-02".into()).await.unwrap()[0]
                .source_loan_id
                .as_deref(),
            Some(loan.id.as_str())
        );
    }
}

#[tokio::test]
async fn opening_balance_and_partial_repayments_keep_absence_and_cross_month_corrections_atomic() {
    let service = service().await;
    let loan = service
        .create_loan(creation("BORROWED", true))
        .await
        .unwrap();
    assert_eq!(
        service
            .loan_month_summary("2000-01".into())
            .await
            .unwrap()
            .actual_cash_net,
        None
    );
    commit_schedule(&service, schedule(&loan, LoanFrequency::Month)).await;
    let first = payment(&loan, "100.00", "5.00", "0.00");
    commit_payment(&service, first.clone()).await;
    let detail = service.get_loan(loan.id.clone()).await.unwrap();
    assert_eq!(detail.installments[0].paid_principal, "100.00");
    assert_eq!(detail.installments[0].paid_interest, "5.00");
    assert_eq!(detail.installments[0].remaining_total, "155.00");
    assert_eq!(detail.installments[0].state, "OVERDUE");
    let revision = detail.payments[0].updated_at.clone();
    let mut edit = first.clone();
    edit.expected_updated_at = Some(revision.clone());
    edit.occurred_on = "2000-03-10".into();
    edit.principal = "300.00".into();
    edit.interest = "15.00".into();
    let preview = service.preview_loan_payment(edit.clone()).await.unwrap();
    assert!(!preview.is_empty());
    assert_eq!(
        service
            .month_analytics("2000-02".into())
            .await
            .unwrap()
            .expense
            .actual_to_date
            .as_deref(),
        Some("5.00")
    );
    edit.allocations = preview;
    service.save_loan_payment(edit.clone()).await.unwrap();
    assert_eq!(
        service
            .month_analytics("2000-02".into())
            .await
            .unwrap()
            .expense
            .actual_to_date,
        None
    );
    assert_eq!(
        service
            .month_analytics("2000-03".into())
            .await
            .unwrap()
            .expense
            .actual_to_date
            .as_deref(),
        Some("15.00")
    );
    assert_eq!(
        service
            .get_loan(loan.id.clone())
            .await
            .unwrap()
            .loan
            .remaining_principal,
        "700.00"
    );
    assert_eq!(
        service
            .save_loan_payment(edit)
            .await
            .unwrap_err()
            .error_code,
        "LOAN_STALE_RECORD"
    );
    let updated = service.get_loan(loan.id.clone()).await.unwrap().payments[0].clone();
    service
        .delete_loan_payment(DeleteLoanActualInput {
            id: first.id,
            expected_updated_at: updated.updated_at,
        })
        .await
        .unwrap();
    assert_eq!(
        service
            .get_loan(loan.id)
            .await
            .unwrap()
            .loan
            .remaining_principal,
        "1000.00"
    );
    assert_eq!(
        service
            .month_analytics("2000-03".into())
            .await
            .unwrap()
            .expense
            .actual_to_date,
        None
    );
}

#[tokio::test]
async fn rejects_overpayments_wrong_contract_allocations_and_partial_linked_edits() {
    let service = service().await;
    let loan = service.create_loan(creation("LENT", true)).await.unwrap();
    let other = service.create_loan(creation("LENT", true)).await.unwrap();
    commit_schedule(&service, schedule(&loan, LoanFrequency::Month)).await;
    commit_schedule(&service, schedule(&other, LoanFrequency::Month)).await;
    assert_eq!(
        service
            .save_loan_payment(unassigned(payment(&loan, "1000.01", "0", "0")))
            .await
            .unwrap_err()
            .error_code,
        "LOAN_PRINCIPAL_OVERPAYMENT"
    );
    let mut wrong = payment(&loan, "100", "0", "0");
    wrong.allocations = vec![LoanAllocation {
        installment_id: Some(
            service.get_loan(other.id).await.unwrap().installments[0]
                .id
                .clone(),
        ),
        principal: "100".into(),
        interest: "0".into(),
        fees: "0".into(),
    }];
    assert_eq!(
        service
            .save_loan_payment(wrong)
            .await
            .unwrap_err()
            .error_code,
        "LOAN_ALLOCATION_MISMATCH"
    );
    commit_payment(&service, payment(&loan, "100", "10", "0")).await;
    let monthly = service
        .list_monthly_items("2000-02".into())
        .await
        .unwrap()
        .remove(0);
    let entry = service
        .list_actual_entries(monthly.id.clone())
        .await
        .unwrap()
        .remove(0);
    assert_eq!(
        service
            .delete_actual_entry(entry.id.clone())
            .await
            .unwrap_err()
            .error_code,
        "LOAN_MANAGED_ENTRY"
    );
    assert_eq!(
        service
            .delete_manual_monthly_item(DeleteManualMonthlyItemInputDto {
                id: monthly.id.clone()
            })
            .await
            .unwrap_err()
            .error_code,
        "LOAN_MANAGED_ENTRY"
    );
    let input = ActualEntryInputDto {
        id: None,
        monthly_item_id: monthly.id.clone(),
        occurred_on: "2000-02-11".into(),
        effect: "INCREASE".into(),
        amount: "1".into(),
        currency: "CNY".into(),
        exchange_rate: "1".into(),
        exchange_rate_source: "BASE_CURRENCY".into(),
        exchange_rate_observed_on: "2000-02-11".into(),
        exchange_rate_rebased_from_currency: None,
        exchange_rate_rebased_on: None,
        note: None,
        detail_group: None,
    };
    assert_eq!(
        service
            .create_actual_entry(input)
            .await
            .unwrap_err()
            .error_code,
        "LOAN_MANAGED_ENTRY"
    );
    let store = service.test_store().await;
    assert!(
        sqlx::query("UPDATE actual_entries SET amount_scaled=1 WHERE id=?")
            .bind(&entry.id)
            .execute(store.pool())
            .await
            .is_err()
    );
    assert_eq!(
        service
            .get_loan(loan.id)
            .await
            .unwrap()
            .loan
            .remaining_principal,
        "900.00"
    );
}

#[tokio::test]
async fn plan_replacement_keeps_history_and_paid_facts_and_can_remove_unearned_future_interest() {
    let service = service().await;
    let loan = service
        .create_loan(creation("BORROWED", true))
        .await
        .unwrap();
    let mut initial = schedule(&loan, LoanFrequency::Month);
    initial.first_date = "2000-01-31".into();
    commit_schedule(
        &on_date(service.current_store().await, "2000-01-01"),
        initial,
    )
    .await;
    let mut actual = payment(&loan, "1000", "10", "0");
    actual.occurred_on = "2000-01-15".into();
    commit_payment(&service, actual).await;
    let mut replacement = schedule(&loan, LoanFrequency::Month);
    replacement.method = "MANUAL".into();
    replacement.rows = vec![];
    replacement.note = Some("提前结清，取消后续未发生利息".into());
    commit_schedule(
        &on_date(service.current_store().await, "2000-01-20"),
        replacement,
    )
    .await;
    let detail = service.get_loan(loan.id.clone()).await.unwrap();
    assert_eq!(detail.loan.status, "SETTLED");
    assert_eq!(detail.payments.len(), 1);
    assert_eq!(detail.installments.len(), 4);
    assert!(detail.installments.iter().all(|row| row.superseded));
    assert_eq!(detail.versions.len(), 2);
    assert_eq!(
        service
            .month_analytics("2000-01".into())
            .await
            .unwrap()
            .expense
            .actual_to_date
            .as_deref(),
        Some("10.00")
    );
    service
        .update_loan_metadata(LoanMetadataInput {
            id: loan.id.clone(),
            name: loan.name.clone(),
            counterparty: loan.counterparty.clone(),
            note: None,
            archived: true,
            interest: None,
        })
        .await
        .unwrap();
}

#[tokio::test]
async fn daily_schedules_aggregate_due_dates_into_months_and_budget_includes_only_charges_as_expense()
 {
    let service = service().await;
    let loan = service
        .create_loan(creation("BORROWED", true))
        .await
        .unwrap();
    let next = current_natural_date()
        .unwrap()
        .year_month()
        .next_month()
        .unwrap();
    let mut input = schedule(&loan, LoanFrequency::Day);
    input.first_date = next.first_date().to_string();
    input.count = 4;
    commit_schedule(&service, input).await;
    let month = service.loan_month_summary(next.to_string()).await.unwrap();
    assert_eq!(month.planned_borrow_principal, "1000.00");
    assert_eq!(month.planned_borrow_charges, "25.00");
    let projection = service.budget_projection().await.unwrap();
    assert_eq!(projection.projected_expenses, "25.00");
    assert_eq!(projection.loan_principal_due, "1000.00");
    assert_eq!(projection.projected_cash_net, "-1025.00");
    assert_eq!(projection.projected_savings, "-25.00");
}

#[tokio::test]
async fn loan_only_cash_months_appear_in_history_and_currency_is_locked_even_with_no_monthly_items()
{
    let service = service().await;
    let loan = service.create_loan(creation("LENT", false)).await.unwrap();
    service
        .upsert_exchange_rate(super::dto::ExchangeRateUpsertDto {
            currency: "USD".into(),
            rate: "7.00".into(),
        })
        .await
        .unwrap();
    assert!(
        service
            .list_existing_months()
            .await
            .unwrap()
            .contains(&"2000-01".into())
    );
    let error = service
        .save_settings(SettingsInputDto {
            base_currency: "USD".into(),
            auto_update_exchange_rates: false,
        })
        .await
        .unwrap_err();
    assert_eq!(error.error_code, "BASE_CURRENCY_LOCKED");
    assert_eq!(
        service
            .get_loan(loan.id)
            .await
            .unwrap()
            .loan
            .remaining_principal,
        "1000.00"
    );
}

#[tokio::test]
async fn manual_plan_checks_principal_sum_and_preserves_past_unpaid_installments() {
    let service = service().await;
    let loan = service.create_loan(creation("LENT", true)).await.unwrap();
    commit_schedule(
        &on_date(service.current_store().await, "2000-01-01"),
        schedule(&loan, LoanFrequency::Month),
    )
    .await;
    let mut replacement = schedule(&loan, LoanFrequency::Quarter);
    replacement.first_date = "2000-04-30".into();
    replacement.count = 3;
    replacement.period_rate_percent = Decimal::ZERO.to_string();
    commit_schedule(
        &on_date(service.current_store().await, "2000-02-01"),
        replacement,
    )
    .await;
    let detail = service.get_loan(loan.id.clone()).await.unwrap();
    assert_eq!(
        detail.installments.iter().filter(|v| !v.superseded).count(),
        4
    );
    let preserved = detail
        .installments
        .iter()
        .find(|v| v.due_on == "2000-01-31")
        .unwrap();
    assert!(!preserved.superseded);
    let mut manual = schedule(&loan, LoanFrequency::Year);
    manual.method = "MANUAL".into();
    manual.rows = vec![LoanScheduleRow {
        due_on: "2001-01-01".parse().unwrap(),
        principal: "1".parse().unwrap(),
        interest: "0".parse().unwrap(),
        fees: "0".parse().unwrap(),
    }];
    assert_eq!(
        on_date(service.current_store().await, "2000-02-01")
            .save_loan_schedule(manual)
            .await
            .unwrap_err()
            .error_code,
        "LOAN_SCHEDULE_PRINCIPAL_MISMATCH"
    );
}

fn interest_rule(mode: pfcm_domain::LoanInterestMode) -> pfcm_domain::LoanInterestRule {
    pfcm_domain::LoanInterestRule {
        mode,
        frequency: LoanFrequency::Month,
        rate_percent: "1".parse().unwrap(),
        fixed_amount: "10".parse().unwrap(),
        started_on: "2000-04-01".parse().unwrap(),
    }
}

fn metadata(loan: &LoanDto) -> LoanMetadataInput {
    LoanMetadataInput {
        id: loan.id.clone(),
        name: loan.name.clone(),
        counterparty: loan.counterparty.clone(),
        note: loan.note.clone(),
        archived: loan.archived,
        interest: None,
    }
}

#[tokio::test]
async fn interest_settings_persist_and_previews_use_actual_principal_and_prior_interest_without_posting()
 {
    for direction in ["BORROWED", "LENT"] {
        let service = service().await;
        let mut input = creation(direction, true);
        input.started_on = "2000-04-01".into();
        input.interest = Some(interest_rule(pfcm_domain::LoanInterestMode::Simple));
        let loan = service.create_loan(input.clone()).await.unwrap();
        assert_eq!(loan.interest, input.interest);
        service.create_loan(input.clone()).await.unwrap();
        input.interest.as_mut().unwrap().rate_percent = "2".parse().unwrap();
        assert_eq!(
            service.create_loan(input).await.unwrap_err().error_code,
            "LOAN_DUPLICATE_REQUEST"
        );
        assert!(service.list_existing_months().await.unwrap().is_empty());

        let mut extra = advance(&loan, "1000");
        extra.occurred_on = "2000-04-16".into();
        service.save_loan_advance(extra).await.unwrap();
        let mut actual = payment(&loan, "500", "5", "0");
        actual.occurred_on = "2000-04-16".into();
        commit_payment(&service, actual.clone()).await;
        let preview = service
            .preview_loan_interest(LoanInterestPreviewInput {
                loan_id: loan.id.clone(),
                as_of: "2000-05-01".into(),
                exclude_payment_id: None,
            })
            .await
            .unwrap();
        assert_eq!(preview.amounts.accrued_interest.to_string(), "12.50");
        assert_eq!(preview.amounts.paid_interest.to_string(), "5.00");
        assert_eq!(preview.amounts.remaining_interest.to_string(), "7.50");
        let edited = service
            .preview_loan_interest(LoanInterestPreviewInput {
                loan_id: loan.id.clone(),
                as_of: "2000-04-16".into(),
                exclude_payment_id: Some(actual.id.clone()),
            })
            .await
            .unwrap();
        assert_eq!(edited.amounts.remaining_interest.to_string(), "5.00");
        let report = service.month_analytics("2000-04".into()).await.unwrap();
        let charges = if direction == "BORROWED" {
            report.expense
        } else {
            report.income
        };
        assert_eq!(charges.actual_to_date.as_deref(), Some("5.00"));

        let mut unchanged = metadata(&loan);
        unchanged.name = "更名但保留计息".into();
        service.update_loan_metadata(unchanged).await.unwrap();
        assert_eq!(
            service
                .get_loan(loan.id.clone())
                .await
                .unwrap()
                .loan
                .interest,
            loan.interest
        );
        let mut disable = metadata(&loan);
        disable.interest = Some(LoanInterestUpdate { rule: None });
        service.update_loan_metadata(disable).await.unwrap();
        let detail = service.get_loan(loan.id.clone()).await.unwrap();
        assert!(detail.loan.interest.is_none());
        assert!(detail.interest_summary.is_none());
        assert_eq!(detail.payments[0].id, actual.id);
        assert_eq!(detail.loan.remaining_principal, "1500.00");
        assert_eq!(
            service
                .preview_loan_interest(LoanInterestPreviewInput {
                    loan_id: loan.id,
                    as_of: "2000-05-01".into(),
                    exclude_payment_id: None,
                })
                .await
                .unwrap_err()
                .error_code,
            "LOAN_INTEREST_NOT_ENABLED"
        );
    }
}

#[tokio::test]
async fn enabling_or_changing_interest_validates_and_rolls_back_metadata_together() {
    let service = service().await;
    let mut input = creation("LENT", true);
    input.started_on = "2000-04-01".into();
    let loan = service.create_loan(input).await.unwrap();
    for mode in [
        pfcm_domain::LoanInterestMode::Simple,
        pfcm_domain::LoanInterestMode::Compound,
        pfcm_domain::LoanInterestMode::Fixed,
    ] {
        let mut update = metadata(&loan);
        let mut rule = interest_rule(mode);
        // Keep long historical compound estimates in the supported currency range.
        rule.rate_percent = "0.01".parse().unwrap();
        update.interest = Some(LoanInterestUpdate {
            rule: Some(rule.clone()),
        });
        service.update_loan_metadata(update).await.unwrap();
        assert_eq!(
            service
                .get_loan(loan.id.clone())
                .await
                .unwrap()
                .loan
                .interest,
            Some(rule)
        );
    }
    let mut invalid = metadata(&loan);
    invalid.name = "不应保存的名称".into();
    let mut rule = interest_rule(pfcm_domain::LoanInterestMode::Simple);
    rule.started_on = "2000-03-31".parse().unwrap();
    invalid.interest = Some(LoanInterestUpdate { rule: Some(rule) });
    assert_eq!(
        service
            .update_loan_metadata(invalid)
            .await
            .unwrap_err()
            .error_code,
        "LOAN_INTEREST_DATE_INVALID"
    );
    let detail = service.get_loan(loan.id.clone()).await.unwrap();
    assert_eq!(detail.loan.name, loan.name);
    assert_eq!(
        detail.loan.interest.unwrap().mode,
        pfcm_domain::LoanInterestMode::Fixed
    );
    assert_eq!(
        service
            .preview_loan_interest(LoanInterestPreviewInput {
                loan_id: loan.id,
                as_of: "2000-05-01".into(),
                exclude_payment_id: Some(Uuid::new_v4().to_string()),
            })
            .await
            .unwrap_err()
            .error_code,
        "NOT_FOUND"
    );
}

#[tokio::test]
async fn compound_contract_stays_settled_after_archive_when_the_payable_cent_was_paid() {
    let store = service().await.current_store().await;
    let february = on_date(store.clone(), "2026-02-01");
    let mut input = creation("BORROWED", true);
    input.started_on = "2026-01-01".into();
    input.principal = "100.49".into();
    let mut rule = interest_rule(pfcm_domain::LoanInterestMode::Compound);
    rule.started_on = input.started_on.parse().unwrap();
    input.interest = Some(rule);
    let loan = february.create_loan(input).await.unwrap();
    let mut actual = payment(&loan, "100.49", "1.00", "0");
    actual.occurred_on = "2026-02-01".into();
    commit_payment(&february, actual).await;
    let mut archive = metadata(&loan);
    archive.archived = true;
    february.update_loan_metadata(archive).await.unwrap();
    let may = on_date(store, "2026-05-01");
    let detail = may.get_loan(loan.id).await.unwrap();
    assert!(detail.loan.archived);
    assert_eq!(detail.loan.status, "SETTLED");
    assert_eq!(
        detail
            .interest_summary
            .unwrap()
            .amounts
            .remaining_interest
            .to_string(),
        "0.00"
    );
    assert_eq!(may.list_loans().await.unwrap()[0].status, "SETTLED");
}

#[tokio::test]
async fn unpaid_estimated_interest_prevents_settlement_and_archiving_preserves_the_rule() {
    let service = service().await;
    let mut input = creation("BORROWED", true);
    input.started_on = "2000-04-01".into();
    input.interest = Some(interest_rule(pfcm_domain::LoanInterestMode::Simple));
    let loan = service.create_loan(input).await.unwrap();
    let mut actual = payment(&loan, "1000", "0", "0");
    actual.occurred_on = "2000-05-01".into();
    commit_payment(&service, actual).await;
    let detail = service.get_loan(loan.id.clone()).await.unwrap();
    assert_eq!(detail.loan.remaining_principal, "0.00");
    assert_eq!(detail.loan.status, "ACTIVE");
    assert_eq!(
        detail
            .interest_summary
            .unwrap()
            .amounts
            .remaining_interest
            .to_string(),
        "10.00"
    );
    let mut archive = metadata(&loan);
    archive.archived = true;
    assert_eq!(
        service
            .update_loan_metadata(archive.clone())
            .await
            .unwrap_err()
            .error_code,
        "LOAN_NOT_SETTLED"
    );
    let mut interest = payment(&loan, "0", "10", "0");
    interest.occurred_on = "2000-05-01".into();
    commit_payment(&service, interest).await;
    service.update_loan_metadata(archive).await.unwrap();
    let detail = service.get_loan(loan.id).await.unwrap();
    assert!(detail.loan.archived);
    assert_eq!(detail.loan.status, "SETTLED");
    assert_eq!(detail.loan.interest, loan.interest);
}

#[tokio::test]
async fn interest_overflow_does_not_hide_contracts_or_prevent_disabling_estimation() {
    let service = service().await;
    let loan = service.create_loan(creation("LENT", true)).await.unwrap();
    let store = service.current_store().await;
    sqlx::query("INSERT INTO loan_interest_rules (loan_id,mode,frequency,rate_percent,fixed_amount_scaled,started_on) VALUES (?,'COMPOUND','DAY','100',0,'2000-01-01')")
        .bind(&loan.id).execute(store.pool()).await.unwrap();
    let detail = service.get_loan(loan.id.clone()).await.unwrap();
    assert!(detail.interest_summary.is_none());
    assert_eq!(
        detail.interest_error.unwrap().error_code,
        "LOAN_INTEREST_CALCULATION_FAILED"
    );
    assert_eq!(service.list_loans().await.unwrap().len(), 1);
    let mut disable = metadata(&loan);
    disable.interest = Some(LoanInterestUpdate { rule: None });
    service.update_loan_metadata(disable).await.unwrap();
    assert!(
        service
            .get_loan(loan.id)
            .await
            .unwrap()
            .loan
            .interest
            .is_none()
    );
}

#[tokio::test]
async fn batch_loan_summaries_match_details_across_a_large_mixed_ledger() {
    let service = service().await;
    let store = service.current_store().await;
    let mut tx = store.pool().begin().await.unwrap();
    let mut fixtures = Vec::new();
    for index in 0..48 {
        let id = Uuid::new_v4().to_string();
        let version = Uuid::new_v4().to_string();
        let variant = index % 4;
        let archived = index % 8 == 4;
        sqlx::query("INSERT INTO loans (id,name,counterparty,direction,currency_code,principal_scaled,started_on,opening_only,archived,created_at,updated_at) VALUES (?,?,?,?, 'CNY',240000,'2000-01-01',0,?,'2000-01-01','2000-01-01')")
            .bind(&id).bind(format!("合同 {index}")).bind("对方")
            .bind(if index % 2 == 0 { "BORROWED" } else { "LENT" }).bind(archived)
            .execute(&mut *tx).await.unwrap();
        sqlx::query("INSERT INTO loan_schedule_versions (id,loan_id,frequency,interval_count,method,period_rate_percent,created_at) VALUES (?,?,'DAY',1,'MANUAL','0','2000-01-01')")
            .bind(&version).bind(&id).execute(&mut *tx).await.unwrap();
        for day in 0..24 {
            let installment = Uuid::new_v4().to_string();
            let date = format!("2000-01-{:02}", day + 2);
            let (interest, fees) = if variant == 1 { (100, 50) } else { (0, 0) };
            sqlx::query("INSERT INTO loan_installments (id,loan_id,version_id,position,due_on,principal_scaled,interest_scaled,fees_scaled,superseded) VALUES (?,?,?,?,?,10000,?,?,?)")
                .bind(&installment).bind(&id).bind(&version).bind(day+1).bind(&date)
                .bind(interest).bind(fees).bind(variant == 3).execute(&mut *tx).await.unwrap();
            if variant == 0 || day < 12 {
                let payment = Uuid::new_v4().to_string();
                sqlx::query("INSERT INTO loan_payments (id,loan_id,occurred_on,principal_scaled,interest_scaled,fees_scaled,created_at,updated_at) VALUES (?,?,?,10000,?,?,'2000-01-01','2000-01-01')")
                    .bind(&payment).bind(&id).bind(&date).bind(interest).bind(fees)
                    .execute(&mut *tx).await.unwrap();
                sqlx::query("INSERT INTO loan_payment_allocations (id,payment_id,installment_id,principal_scaled,interest_scaled,fees_scaled) VALUES (?,?,?,10000,?,?)")
                    .bind(Uuid::new_v4().to_string()).bind(&payment).bind(&installment).bind(interest).bind(fees)
                    .execute(&mut *tx).await.unwrap();
            }
        }
        if variant == 2 {
            sqlx::query("INSERT INTO loan_advances (id,loan_id,occurred_on,principal_scaled,created_at,updated_at) VALUES (?,?,'2000-01-01',120000,'2000-01-01','2000-01-01')")
                .bind(Uuid::new_v4().to_string()).bind(&id).execute(&mut *tx).await.unwrap();
        }
        if variant == 3 {
            let replacement = Uuid::new_v4().to_string();
            sqlx::query("INSERT INTO loan_schedule_versions (id,loan_id,frequency,interval_count,method,period_rate_percent,created_at) VALUES (?,?,'DAY',1,'MANUAL','0','2000-02-01')")
                .bind(&replacement).bind(&id).execute(&mut *tx).await.unwrap();
            for day in 0..12 {
                sqlx::query("INSERT INTO loan_installments (id,loan_id,version_id,position,due_on,principal_scaled,interest_scaled,fees_scaled) VALUES (?,?,?,?,?,10000,0,0)")
                    .bind(Uuid::new_v4().to_string()).bind(&id).bind(&replacement).bind(day+1)
                    .bind(format!("2000-02-{:02}",day+1)).execute(&mut *tx).await.unwrap();
            }
        }
        if index % 8 == 0 || variant == 2 {
            sqlx::query("INSERT INTO loan_interest_rules (loan_id,mode,frequency,rate_percent,fixed_amount_scaled,started_on) VALUES (?,?,?,?,0,'2000-01-01')")
                .bind(&id).bind(if variant == 2 { "COMPOUND" } else { "SIMPLE" })
                .bind(if variant == 2 { "DAY" } else { "MONTH" })
                .bind(if variant == 2 { "100" } else { "1" }).execute(&mut *tx).await.unwrap();
        }
        fixtures.push((id, variant, archived));
    }
    tx.commit().await.unwrap();
    let summaries = service.list_loans().await.unwrap();
    assert_eq!(summaries.len(), 48);
    assert!(
        summaries
            .windows(2)
            .all(|pair| !pair[0].archived || pair[1].archived)
    );
    for (id, variant, archived) in fixtures {
        let summary = summaries.iter().find(|loan| loan.id == id).unwrap();
        let detail = service.get_loan(id).await.unwrap();
        assert_eq!(
            serde_json::to_value(summary).unwrap(),
            serde_json::to_value(&detail.loan).unwrap()
        );
        assert_eq!(
            summary.remaining_principal,
            match variant {
                0 => "0.00",
                2 => "2400.00",
                _ => "1200.00",
            }
        );
        assert_eq!(summary.plan_review_required, variant == 2);
        assert_eq!(summary.status, if archived { "SETTLED" } else { "ACTIVE" });
        assert_eq!(detail.payments.len(), if variant == 0 { 24 } else { 12 });
        assert!(
            detail
                .payments
                .iter()
                .all(|payment| payment.allocations.len() == 1)
        );
    }
}
