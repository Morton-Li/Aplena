import { QueryClient } from "@tanstack/react-query";
import { expect, it } from "vitest";

import { queryKeys } from "../../shared/api/finance";
import { loanQueryKeys } from "../../shared/api/loans";
import { specialQueryKeys } from "../../shared/api/specials";
import { refreshAutomaticChanges, refreshFinancialQueries } from "./refreshFinancialQueries";

it("refreshes shared facts for the edited month without expiring loans or unrelated history details", async () => {
  const client = new QueryClient();
  const changed = [queryKeys.monthly("2026-11"), queryKeys.monthAnalytics("2026-11"),
    specialQueryKeys.projects, queryKeys.historySummary, queryKeys.annualCategoryItems("2026", "FIXED_INCOME")];
  const untouched = [queryKeys.monthly("2026-10"), loanQueryKeys.month("2026-11"), loanQueryKeys.list,
    queryKeys.budgetProjection, queryKeys.annualCategoryItems("2025", "FIXED_INCOME")];
  for (const key of [...changed, ...untouched]) client.setQueryData(key, {});
  await refreshFinancialQueries(client, { kind: "monthly", month: "2026-11" });
  for (const key of changed) expect(client.getQueryState(key)?.isInvalidated).toBe(true);
  for (const key of untouched) expect(client.getQueryState(key)?.isInvalidated).toBe(false);
});

it("refreshes annual rankings for posted months and detached plan sources", async () => {
  const client = new QueryClient();
  const previous = queryKeys.annualCategoryItems("2025", "ESSENTIAL_EXPENSE");
  const current = queryKeys.annualCategoryItems("2026", "ESSENTIAL_EXPENSE");
  const loanMonth = loanQueryKeys.month("2026-10");
  for (const key of [current, previous, loanMonth]) client.setQueryData(key, []);
  await refreshAutomaticChanges(client, ["2026-09", "2026-10"], false, false);
  expect(client.getQueryState(current)?.isInvalidated).toBe(true);
  expect(client.getQueryState(previous)?.isInvalidated).toBe(false);
  expect(client.getQueryState(loanMonth)?.isInvalidated).toBe(false);
  await refreshFinancialQueries(client, { kind: "rule", deleted: true });
  expect(client.getQueryState(previous)?.isInvalidated).toBe(true);
});

it("expires entry permissions after deleting a rule and limits contract refresh to its own detail", async () => {
  const client = new QueryClient();
  const snapshots = queryKeys.monthly("2026-11");
  const selected = loanQueryKeys.detail("selected");
  const other = loanQueryKeys.detail("other");
  const loanMonth = loanQueryKeys.month("2026-11");
  for (const key of [snapshots, selected, other, loanMonth]) client.setQueryData(key, {});
  await refreshFinancialQueries(client, { kind: "rule" });
  expect(client.getQueryState(snapshots)?.isInvalidated).toBe(false);
  await refreshFinancialQueries(client, { kind: "rule", deleted: true });
  expect(client.getQueryState(snapshots)?.isInvalidated).toBe(true);
  await refreshFinancialQueries(client, { kind: "loan", id: "selected" });
  expect(client.getQueryState(selected)?.isInvalidated).toBe(true);
  expect(client.getQueryState(loanMonth)?.isInvalidated).toBe(true);
  expect(client.getQueryState(other)?.isInvalidated).toBe(false);
});
