-- The opening balance includes agreed interest, but only the amount advanced
-- changes hands. Older contracts start with their original principal.
ALTER TABLE loans ADD COLUMN initial_interest_scaled INTEGER NOT NULL DEFAULT 0
  CHECK (initial_interest_scaled >= 0 AND initial_interest_scaled < principal_scaled);

-- Existing payments already posted their interest through loan_actual_links.
-- New payments carry the full repayment in loan cash flow and post only fees.
ALTER TABLE loan_payments ADD COLUMN merged_payment INTEGER NOT NULL DEFAULT 0
  CHECK (merged_payment IN (0, 1));
