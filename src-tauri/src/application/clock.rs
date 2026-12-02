use std::fmt::Debug;

use chrono::{Datelike, Local};
use pfcm_domain::CalendarDate;

use super::error::AppError;

/// Calendar decisions use a supplied local date; timestamps remain UTC audit metadata.
pub(crate) trait FinanceClock: Debug + Send + Sync {
    fn today(&self) -> Result<CalendarDate, AppError>;
}

#[derive(Debug)]
pub(crate) struct SystemClock;

impl FinanceClock for SystemClock {
    fn today(&self) -> Result<CalendarDate, AppError> {
        let now = Local::now();
        CalendarDate::new(now.year(), now.month(), now.day())
            .map_err(|error| AppError::from_domain(error, None))
    }
}

#[cfg(test)]
#[derive(Debug)]
pub(crate) struct FixedClock(pub CalendarDate);

#[cfg(test)]
impl FinanceClock for FixedClock {
    fn today(&self) -> Result<CalendarDate, AppError> {
        Ok(self.0)
    }
}
