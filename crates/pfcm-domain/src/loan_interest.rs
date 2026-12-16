use std::collections::{BTreeMap, BTreeSet};

use rust_decimal::Decimal;
use serde::{Deserialize, Serialize};

use crate::{Amount, CalendarDate, DomainError, LoanFrequency};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum LoanInterestMode {
    Simple,
    Compound,
    Fixed,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LoanInterestRule {
    pub mode: LoanInterestMode,
    pub frequency: LoanFrequency,
    #[serde(with = "rust_decimal::serde::str")]
    pub rate_percent: Decimal,
    pub fixed_amount: Amount,
    pub started_on: CalendarDate,
}

impl LoanInterestRule {
    pub fn validate(&self) -> Result<(), DomainError> {
        if self.rate_percent < Decimal::ZERO
            || self.rate_percent > Decimal::ONE_HUNDRED
            || self.rate_percent.scale() > 8
        {
            return Err(DomainError::InvalidRatio);
        }
        self.frequency.date(self.started_on, 1, 1)?;
        Ok(())
    }
}

pub struct LoanInterestMovement {
    pub occurred_on: CalendarDate,
    /// Positive for advances, negative for principal repayments, in cents.
    pub principal_delta: i64,
    pub paid_interest: Amount,
    /// Rebase interest on the combined outstanding balance after this payment.
    pub merged_payment: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct LoanInterestAccrual {
    pub accrued_interest: Amount,
    pub paid_interest: Amount,
    pub remaining_interest: Amount,
    pub overpaid_interest: Amount,
}

/// Accrues over [started_on, as_of). Movements apply before accrual on their date.
/// Calendar periods keep the original anchor; partial periods use actual days.
/// A merged payment rolls unpaid interest into the balance at the payable cent.
/// Compound interest also capitalizes at completed period boundaries.
pub fn accrue_loan_interest(
    principal: Amount,
    rule: &LoanInterestRule,
    movements: &[LoanInterestMovement],
    as_of: CalendarDate,
) -> Result<LoanInterestAccrual, DomainError> {
    accrue_loan_interest_checked(principal, rule, movements, as_of, &BTreeSet::new())
}

/// On the specified dates an unscheduled payment draws on accrued interest.
/// Check each such balance during the same replay, including later payoffs
/// affected by a backdated change. Contractual prepayments can still be credits.
pub fn accrue_loan_interest_checked(
    principal: Amount,
    rule: &LoanInterestRule,
    movements: &[LoanInterestMovement],
    as_of: CalendarDate,
    require_earned: &BTreeSet<CalendarDate>,
) -> Result<LoanInterestAccrual, DomainError> {
    rule.validate()?;
    let overflow = || DomainError::ArithmeticOverflow;
    let mut dated = BTreeMap::<CalendarDate, (i64, Decimal, bool)>::new();
    for movement in movements.iter().filter(|row| row.occurred_on <= as_of) {
        let entry = dated.entry(movement.occurred_on).or_default();
        entry.0 = entry
            .0
            .checked_add(movement.principal_delta)
            .ok_or_else(overflow)?;
        entry.1 = entry
            .1
            .checked_add(movement.paid_interest.as_decimal())
            .ok_or_else(overflow)?;
        entry.2 |= movement.merged_payment;
    }
    let mut events = dated.into_iter().peekable();
    let mut balance = principal.scaled_i64();
    let mut paid = Decimal::ZERO;
    let mut capitalized = Decimal::ZERO;
    let mut pending = Decimal::ZERO;
    let mut period_numerator = Decimal::ZERO;
    let mut accrued = Decimal::ZERO;
    let mut cursor = rule.started_on.min(as_of);
    let mut period = 0;
    let mut period_start = rule.started_on;
    let mut boundary = rule.frequency.date(rule.started_on, 1, 1)?;

    loop {
        while events.peek().is_some_and(|(date, _)| *date <= cursor) {
            let (occurred_on, (delta, payment, merged)) = events.next().expect("peeked event");
            balance = balance.checked_add(delta).ok_or_else(overflow)?;
            if balance < 0 {
                return Err(DomainError::NegativeAmount);
            }
            paid = paid.checked_add(payment).ok_or_else(overflow)?;
            let capital_payment = payment.min(capitalized);
            capitalized -= capital_payment;
            // Excess payments remain a credit against subsequent accrual.
            pending = pending
                .checked_sub(payment - capital_payment)
                .ok_or_else(overflow)?;
            // Legacy compound payments clear a fractional residue only at payoff.
            // Merged payments rebase once per day, including any partial period,
            // without moving the original calendar boundary.
            let check_payoff = rule.mode == LoanInterestMode::Compound
                && balance == 0
                && (delta < 0 || payment > Decimal::ZERO);
            if merged || check_payoff {
                let days = Decimal::from(period_start.days_until(boundary)?);
                let earned = period_numerator
                    .checked_div(days)
                    .and_then(|partial| accrued.checked_add(partial))
                    .ok_or_else(overflow)?;
                let payable = Amount::from_decimal(earned)?.as_decimal();
                if paid > payable && require_earned.contains(&occurred_on) {
                    return Err(DomainError::NegativeAmount);
                }
                if merged || payable == paid {
                    accrued = payable;
                    period_numerator = Decimal::ZERO;
                    let unpaid = payable.checked_sub(paid).ok_or_else(overflow)?;
                    capitalized = unpaid.max(Decimal::ZERO);
                    pending = unpaid.min(Decimal::ZERO);
                }
            }
        }
        if cursor >= as_of {
            break;
        }
        let next_event = events.peek().map(|(date, _)| *date).unwrap_or(as_of);
        let next = boundary.min(next_event).min(as_of);
        let days = Decimal::from(cursor.days_until(next)?);
        let period_days = Decimal::from(period_start.days_until(boundary)?);
        let base = Decimal::new(balance, 2)
            .checked_add(capitalized)
            .ok_or_else(overflow)?;
        let full_period = if rule.mode == LoanInterestMode::Fixed {
            if base > Decimal::ZERO {
                rule.fixed_amount.as_decimal()
            } else {
                Decimal::ZERO
            }
        } else {
            base.checked_mul(rule.rate_percent)
                .and_then(|value| value.checked_div(Decimal::ONE_HUNDRED))
                .ok_or_else(overflow)?
        };
        // Keep balance-day contributions exact between merged payments, even
        // when an advance or a legacy payment splits a period.
        period_numerator = full_period
            .checked_mul(days)
            .and_then(|value| period_numerator.checked_add(value))
            .ok_or_else(overflow)?;
        cursor = next;
        if cursor == boundary || cursor == as_of {
            let interest = period_numerator
                .checked_div(period_days)
                .ok_or_else(overflow)?;
            pending = pending.checked_add(interest).ok_or_else(overflow)?;
            accrued = accrued.checked_add(interest).ok_or_else(overflow)?;
            period_numerator = Decimal::ZERO;
            // Fail before huge compound values consume excessive time or precision.
            Amount::from_decimal(accrued)?;
        }
        if cursor == boundary {
            if rule.mode == LoanInterestMode::Compound {
                let unpaid = capitalized.checked_add(pending).ok_or_else(overflow)?;
                capitalized = unpaid.max(Decimal::ZERO);
                pending = unpaid.min(Decimal::ZERO);
            }
            if cursor < as_of {
                period += 1;
                period_start = boundary;
                boundary = rule.frequency.date(rule.started_on, 1, period + 1)?;
            }
        }
    }
    let accrued_interest = Amount::from_decimal(accrued)?;
    let paid_interest = Amount::from_decimal(paid)?;
    let difference = accrued_interest.as_decimal() - paid_interest.as_decimal();
    Ok(LoanInterestAccrual {
        accrued_interest,
        paid_interest,
        remaining_interest: if difference > Decimal::ZERO {
            Amount::from_decimal(difference)?
        } else {
            Amount::zero()
        },
        overpaid_interest: if difference < Decimal::ZERO {
            Amount::from_decimal(-difference)?
        } else {
            Amount::zero()
        },
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rule(mode: LoanInterestMode, frequency: LoanFrequency, started: &str) -> LoanInterestRule {
        LoanInterestRule {
            mode,
            frequency,
            rate_percent: "1".parse().unwrap(),
            fixed_amount: "10".parse().unwrap(),
            started_on: started.parse().unwrap(),
        }
    }
    fn movement(date: &str, principal_delta: i64, paid: &str) -> LoanInterestMovement {
        LoanInterestMovement {
            occurred_on: date.parse().unwrap(),
            principal_delta,
            paid_interest: paid.parse().unwrap(),
            merged_payment: false,
        }
    }
    fn repayment(date: &str, principal_delta: i64, paid: &str) -> LoanInterestMovement {
        LoanInterestMovement {
            merged_payment: true,
            ..movement(date, principal_delta, paid)
        }
    }
    fn calculate(
        rule: &LoanInterestRule,
        movements: &[LoanInterestMovement],
        end: &str,
    ) -> LoanInterestAccrual {
        accrue_loan_interest(
            "1000".parse().unwrap(),
            rule,
            movements,
            end.parse().unwrap(),
        )
        .unwrap()
    }

    #[test]
    fn accrues_two_full_periods_across_modes_and_calendar_units() {
        use LoanFrequency::{Day, Month, Quarter, Year};
        use LoanInterestMode::{Compound, Fixed, Simple};

        let principal = "2000".parse().unwrap();
        for (mode, frequency, end, expected) in [
            (Simple, Day, "2028-02-02", "40.00"),
            (Compound, Month, "2028-03-31", "40.20"),
            (Fixed, Quarter, "2028-07-31", "20.00"),
            (Compound, Year, "2030-01-31", "40.20"),
        ] {
            let rule = rule(mode, frequency, "2028-01-31");
            let result = accrue_loan_interest(principal, &rule, &[], end.parse().unwrap()).unwrap();
            assert_eq!(
                result.accrued_interest.to_string(),
                expected,
                "{mode:?} {frequency:?}"
            );
        }
    }

    #[test]
    fn partial_periods_use_leap_days_and_the_original_month_end_anchor() {
        let rule = rule(LoanInterestMode::Simple, LoanFrequency::Month, "2028-01-31");
        assert_eq!(
            calculate(&rule, &[], "2028-02-15")
                .remaining_interest
                .to_string(),
            "5.17"
        );
        assert_eq!(
            calculate(&rule, &[], "2028-03-31")
                .remaining_interest
                .to_string(),
            "20.00"
        );
        let annual = rule.clone();
        let annual = LoanInterestRule {
            frequency: LoanFrequency::Year,
            ..annual
        };
        assert_eq!(
            calculate(&annual, &[], "2028-07-31")
                .remaining_interest
                .to_string(),
            "4.97"
        );
    }

    #[test]
    fn principal_changes_and_interest_payments_apply_on_their_actual_dates() {
        let rule = rule(LoanInterestMode::Simple, LoanFrequency::Month, "2028-04-01");
        let movements = [
            movement("2028-04-16", 100_000, "0"),
            movement("2028-04-01", -50_000, "0"),
            movement("2028-04-30", 0, "5"),
        ];
        let result = calculate(&rule, &movements, "2028-05-01");
        assert_eq!(result.accrued_interest.to_string(), "10.00");
        assert_eq!(result.remaining_interest.to_string(), "5.00");
        assert_eq!(result.paid_interest.to_string(), "5.00");
    }

    #[test]
    fn merged_payment_rebases_simple_interest_on_the_remaining_balance() {
        let mut rate = rule(LoanInterestMode::Simple, LoanFrequency::Month, "2028-04-01");
        rate.rate_percent = "2".parse().unwrap();
        let estimate = |movements: &[LoanInterestMovement], end: &str| {
            accrue_loan_interest(
                "5000".parse().unwrap(),
                &rate,
                movements,
                end.parse().unwrap(),
            )
            .unwrap()
        };
        let partial = [repayment("2028-05-01", -100_000, "0")];
        // 5000 + 100 - 1000 = 4100; every subsequent simple period earns 82.
        for (date, expected) in [
            ("2028-05-01", "100.00"),
            ("2028-06-01", "182.00"),
            ("2028-07-01", "264.00"),
        ] {
            assert_eq!(
                estimate(&partial, date).accrued_interest.to_string(),
                expected
            );
        }
        let split = [repayment("2028-05-01", -90_000, "100")];
        assert_eq!(
            estimate(&split, "2028-06-01").accrued_interest.to_string(),
            "182.00"
        );
        let closed = [repayment("2028-05-01", -500_000, "100")];
        assert_eq!(
            estimate(&closed, "2029-01-01").remaining_interest,
            Amount::zero()
        );
        let credit = [repayment("2028-05-01", -500_000, "100.01")];
        assert_eq!(
            estimate(&credit, "2029-01-01")
                .overpaid_interest
                .to_string(),
            "0.01"
        );
    }

    #[test]
    fn merged_payments_round_once_per_date_and_keep_the_period_anchor() {
        let rate = rule(LoanInterestMode::Simple, LoanFrequency::Month, "2028-04-01");
        let rows = [
            repayment("2028-04-21", -20_000, "0"),
            repayment("2028-04-11", -5_000, "0"),
            repayment("2028-04-11", -5_000, "0"),
        ];
        // Three ten-day segments, with balances of 1000, 903.33 and 706.34.
        for (date, expected) in [
            ("2028-04-11", "3.33"),
            ("2028-04-21", "6.34"),
            ("2028-05-01", "8.69"),
        ] {
            assert_eq!(
                calculate(&rate, &rows, date).accrued_interest.to_string(),
                expected
            );
        }
        let rate = LoanInterestRule {
            mode: LoanInterestMode::Compound,
            ..rate
        };
        let rows = [repayment("2028-04-16", -20_000, "0")];
        // April earns 5 + 4.025. The next full month compounds on 809.025.
        assert_eq!(
            calculate(&rate, &rows, "2028-06-01")
                .accrued_interest
                .to_string(),
            "17.12"
        );
    }

    #[test]
    fn fixed_interest_follows_the_merged_balance_until_payoff() {
        let rate = rule(LoanInterestMode::Fixed, LoanFrequency::Month, "2028-04-01");
        let rows = [
            repayment("2028-04-16", -100_000, "0"),
            repayment("2028-05-01", 0, "10"),
        ];
        let result = calculate(&rate, &rows, "2028-06-01");
        assert_eq!(result.accrued_interest.to_string(), "10.00");
        assert_eq!(result.remaining_interest, Amount::zero());
    }

    #[test]
    fn compound_interest_capitalizes_only_unpaid_completed_periods() {
        let rule = rule(
            LoanInterestMode::Compound,
            LoanFrequency::Month,
            "2028-04-01",
        );
        let result = calculate(&rule, &[movement("2028-05-01", 0, "5")], "2028-06-01");
        assert_eq!(result.accrued_interest.to_string(), "20.05");
        assert_eq!(result.remaining_interest.to_string(), "15.05");
        let result = calculate(&rule, &[movement("2028-05-01", 0, "25")], "2028-06-01");
        assert_eq!(result.accrued_interest.to_string(), "20.00");
        assert_eq!(result.remaining_interest.to_string(), "0.00");
        assert_eq!(result.overpaid_interest.to_string(), "5.00");
    }

    #[test]
    fn compound_settlement_discards_only_subcent_residue_and_replays_new_facts() {
        let rate = rule(
            LoanInterestMode::Compound,
            LoanFrequency::Month,
            "2026-01-01",
        );
        let estimate = |rows: &[LoanInterestMovement], date: &str| {
            accrue_loan_interest(
                "100.49".parse().unwrap(),
                &rate,
                rows,
                date.parse().unwrap(),
            )
            .unwrap()
        };
        let paid = movement("2026-02-01", -10_049, "1");
        let closed = [paid];
        for date in ["2026-02-01", "2026-05-01", "2036-01-01"] {
            let result = estimate(&closed, date);
            assert_eq!(result.remaining_interest, Amount::zero());
            assert_eq!(result.accrued_interest, result.paid_interest);
        }
        let short = [movement("2026-02-01", -10_049, "0.99")];
        assert_eq!(
            estimate(&short, "2026-05-01")
                .remaining_interest
                .to_string(),
            "0.02"
        );
        let credit = [movement("2026-02-01", -10_049, "1.01")];
        assert_eq!(
            estimate(&credit, "2026-05-01")
                .overpaid_interest
                .to_string(),
            "0.01"
        );
        // A fresh advance after a partial-period payoff uses only its own interest.
        let reopened = [
            movement("2026-01-16", -10_049, "0.49"),
            movement("2026-03-01", 10_051, "0"),
        ];
        assert_eq!(
            estimate(&reopened, "2026-04-01")
                .remaining_interest
                .to_string(),
            "1.01"
        );
        let late = [
            movement("2026-01-01", 10_000, "0"),
            movement("2026-02-01", -10_049, "1"),
        ];
        assert_eq!(
            estimate(&late, "2026-03-01").remaining_interest.to_string(),
            "2.01"
        );
    }

    #[test]
    fn fixed_interest_stops_at_principal_settlement_and_future_records_are_ignored() {
        let rule = rule(LoanInterestMode::Fixed, LoanFrequency::Month, "2028-04-01");
        let result = calculate(
            &rule,
            &[
                movement("2028-04-16", -100_000, "0"),
                movement("2029-01-01", 100_000, "0"),
            ],
            "2028-06-01",
        );
        assert_eq!(result.accrued_interest.to_string(), "5.00");
    }

    #[test]
    fn a_later_interest_start_uses_the_then_outstanding_principal_and_prior_paid_credit() {
        let rule = rule(LoanInterestMode::Simple, LoanFrequency::Month, "2028-04-01");
        let result = calculate(&rule, &[movement("2028-03-01", -50_000, "1")], "2028-05-01");
        assert_eq!(result.remaining_interest.to_string(), "4.00");
        assert_eq!(
            calculate(&rule, &[], "2028-03-01")
                .accrued_interest
                .to_string(),
            "0.00"
        );
        assert_eq!(
            calculate(&rule, &[], "2028-04-01")
                .accrued_interest
                .to_string(),
            "0.00"
        );
    }

    #[test]
    fn overflow_and_invalid_rates_are_errors() {
        let mut rule = rule(LoanInterestMode::Compound, LoanFrequency::Day, "2028-01-01");
        rule.rate_percent = Decimal::ONE_HUNDRED;
        assert!(
            accrue_loan_interest(
                "1000".parse().unwrap(),
                &rule,
                &[],
                "2028-04-01".parse().unwrap()
            )
            .is_err()
        );
        rule.rate_percent = "0.123456789".parse().unwrap();
        assert_eq!(rule.validate(), Err(DomainError::InvalidRatio));
    }

    #[test]
    fn splitting_a_period_does_not_change_final_half_cent_rounding() {
        let mut rule = rule(LoanInterestMode::Simple, LoanFrequency::Month, "2028-04-01");
        rule.rate_percent = "0.5".parse().unwrap();
        for movements in [vec![], vec![movement("2028-04-11", 0, "0")]] {
            let result = accrue_loan_interest(
                "1".parse().unwrap(),
                &rule,
                &movements,
                "2028-05-01".parse().unwrap(),
            )
            .unwrap();
            assert_eq!(result.remaining_interest.to_string(), "0.01");
        }
    }
}
