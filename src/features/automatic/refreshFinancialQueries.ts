import type { QueryClient, QueryKey } from "@tanstack/react-query";

import { automaticQueryKeys } from "../../shared/api/automatic";
import { queryKeys } from "../../shared/api/finance";
import { loanQueryKeys } from "../../shared/api/loans";
import { specialQueryKeys } from "../../shared/api/specials";

type FinancialChange =
  | { kind: "monthly"; month: string }
  | { kind: "special" | "loan"; id?: string }
  | { kind: "rule"; deleted?: boolean }
  | { kind: "interrupted-check" };

export async function refreshFinancialQueries(client: QueryClient, change: FinancialChange) {
  const keys: QueryKey[] = [];
  if (change.kind === "rule") {
    keys.push(queryKeys.plans, queryKeys.rates, ["month-preview"], queryKeys.budgetProjection, automaticQueryKeys.policies);
    // Removing a source changes the allowed actions on existing snapshots.
    if (change.deleted) keys.push(["monthly-items"], ["automatic-occurrences"], queryKeys.annualCategoryItems());
  } else {
    // Financial writes change the cash summary even when no loan was edited.
    const suffix = change.kind === "monthly" ? [change.month] : [];
    keys.push(
      ["monthly-items", ...suffix], ["month-analytics", ...suffix], ["month-preview", ...suffix],
      ["loan-month", ...suffix], ["actual-entries"],
      queryKeys.existingMonths, queryKeys.historyAnalytics, queryKeys.historySummary,
      change.kind === "monthly" ? queryKeys.annualCategoryItems(change.month.slice(0, 4)) : queryKeys.annualCategoryItems(),
    );
    if (change.kind !== "monthly") keys.push(queryKeys.budgetProjection);
    if (change.kind === "loan") {
      keys.push(loanQueryKeys.list, change.id ? loanQueryKeys.detail(change.id) : ["loan"]);
    } else {
      keys.push(specialQueryKeys.projects, change.kind === "special" && change.id
        ? specialQueryKeys.detail(change.id) : ["special-project"]);
    }
    if (change.kind === "monthly" || change.kind === "interrupted-check") keys.push(["automatic-occurrences"]);
    if (change.kind === "interrupted-check") keys.push(queryKeys.startup, loanQueryKeys.list, ["loan"]);
  }
  await Promise.all(keys.map((queryKey) => client.invalidateQueries({ queryKey })));
}

/** Automatic checks only touch the current month's facts and newly initialized budgets. */
export async function refreshAutomaticChanges(queryClient: QueryClient, months: string[], initialized: boolean, dayChanged: boolean) {
  const invalidations = months.flatMap((month) => [
    queryClient.invalidateQueries({ queryKey: queryKeys.monthly(month) }),
    queryClient.invalidateQueries({ queryKey: queryKeys.monthAnalytics(month) }),
    queryClient.invalidateQueries({ queryKey: ["month-preview", month] }),
    queryClient.invalidateQueries({ queryKey: ["loan-month", month] }),
  ]);
  for (const year of new Set(months.map((month) => month.slice(0, 4)))) {
    invalidations.push(queryClient.invalidateQueries({ queryKey: queryKeys.annualCategoryItems(year) }));
  }
  if (months.length > 0) invalidations.push(
    queryClient.invalidateQueries({ queryKey: ["actual-entries"] }),
    queryClient.invalidateQueries({ queryKey: queryKeys.existingMonths }),
    queryClient.invalidateQueries({ queryKey: queryKeys.historySummary }),
    queryClient.invalidateQueries({ queryKey: queryKeys.historyAnalytics }),
  );
  if (initialized) invalidations.push(
    queryClient.invalidateQueries({ queryKey: ["special-projects"] }),
    queryClient.invalidateQueries({ queryKey: ["special-project"] }),
  );
  if (dayChanged) invalidations.push(
    queryClient.invalidateQueries({ queryKey: ["loans"] }),
    queryClient.invalidateQueries({ queryKey: ["loan"] }),
    queryClient.invalidateQueries({ queryKey: ["loan-month"] }),
    queryClient.invalidateQueries({ queryKey: queryKeys.budgetProjection }),
  );
  await Promise.all(invalidations);
}
