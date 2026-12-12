import { QueryClient } from "@tanstack/react-query";
import { expect, it } from "vitest";

import { queryKeys } from "../../shared/api/finance";
import { loanQueryKeys } from "../../shared/api/loans";
import { specialQueryKeys } from "../../shared/api/specials";
import { refreshFinancialQueries } from "./refreshFinancialQueries";

it("refreshes cash and shared facts for the edited month without expiring unrelated history details", async () => {
  const client = new QueryClient();
  const changed = [queryKeys.monthly("2026-11"), queryKeys.monthAnalytics("2026-11"), loanQueryKeys.month("2026-11"),
    specialQueryKeys.projects, queryKeys.historySummary];
  const untouched = [queryKeys.monthly("2026-10"), loanQueryKeys.month("2026-10"), loanQueryKeys.list, queryKeys.budgetProjection];
  for (const key of [...changed, ...untouched]) client.setQueryData(key, {});
  await refreshFinancialQueries(client, { kind: "monthly", month: "2026-11" });
  for (const key of changed) expect(client.getQueryState(key)?.isInvalidated).toBe(true);
  for (const key of untouched) expect(client.getQueryState(key)?.isInvalidated).toBe(false);
});

it("expires entry permissions after deleting a rule and limits contract refresh to its own detail", async () => {
  const client = new QueryClient();
  const snapshots = queryKeys.monthly("2026-11");
  const selected = loanQueryKeys.detail("selected");
  const other = loanQueryKeys.detail("other");
  for (const key of [snapshots, selected, other]) client.setQueryData(key, {});
  await refreshFinancialQueries(client, { kind: "rule" });
  expect(client.getQueryState(snapshots)?.isInvalidated).toBe(false);
  await refreshFinancialQueries(client, { kind: "rule", deleted: true });
  expect(client.getQueryState(snapshots)?.isInvalidated).toBe(true);
  await refreshFinancialQueries(client, { kind: "loan", id: "selected" });
  expect(client.getQueryState(selected)?.isInvalidated).toBe(true);
  expect(client.getQueryState(other)?.isInvalidated).toBe(false);
});
