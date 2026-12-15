-- The possible-duplicate check (services/expenses.ts) looks up, for each listed expense, another
-- expense of the same company with the same date and total. This index makes that a quick lookup.
CREATE INDEX idx_expenses_dup ON expenses (company_id, expense_date, total_cents);
