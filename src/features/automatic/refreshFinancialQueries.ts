import type { QueryClient } from "@tanstack/react-query";

import { queryKeys } from "../../shared/api/finance";

export async function refreshFinancialQueries(queryClient: QueryClient) {
  await Promise.all([
    queryClient.invalidateQueries({ queryKey: ["loan-month"] }),
    queryClient.invalidateQueries({ queryKey: ["loans"] }),
    queryClient.invalidateQueries({ queryKey: ["loan"] }),
    queryClient.invalidateQueries({ queryKey: ["monthly-items"] }),
    queryClient.invalidateQueries({ queryKey: ["actual-entries"] }),
    queryClient.invalidateQueries({ queryKey: ["month-analytics"] }),
    queryClient.invalidateQueries({ queryKey: ["month-preview"] }),
    queryClient.invalidateQueries({ queryKey: ["automatic-occurrences"] }),
    queryClient.invalidateQueries({ queryKey: ["special-projects"] }),
    queryClient.invalidateQueries({ queryKey: ["special-project"] }),
    queryClient.invalidateQueries({ queryKey: queryKeys.existingMonths }),
    queryClient.invalidateQueries({ queryKey: queryKeys.historyAnalytics }),
    queryClient.invalidateQueries({ queryKey: queryKeys.historySummary }),
    queryClient.invalidateQueries({ queryKey: queryKeys.budgetProjection }),
  ]);
}

/** Automatic checks only touch the current month's facts and newly initialized budgets. */
export async function refreshAutomaticChanges(queryClient: QueryClient, months: string[], initialized: boolean, dayChanged: boolean) {
  const invalidations = months.flatMap((month) => [
    queryClient.invalidateQueries({ queryKey: queryKeys.monthly(month) }),
    queryClient.invalidateQueries({ queryKey: queryKeys.monthAnalytics(month) }),
    queryClient.invalidateQueries({ queryKey: ["month-preview", month] }),
    queryClient.invalidateQueries({ queryKey: ["loan-month", month] }),
  ]);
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
