import { formatCents, sharePercent, sumAmounts } from "../../shared/formatting/amounts";
import type { CategoryBreakdown, MonthSummary } from "../../shared/api/finance";

export interface HistoryYearGroup {
  year: string;
  currency: string;
  months: MonthSummary[];
  monthCount: number;
  actualIncome: string | null;
  actualExpense: string | null;
  actualNetBalance: string | null;
  actualSavingsRatePercent: string | null;
  actualMonthCount: number;
  plannedMonthCount: number;
  plannedIncome: string;
  plannedExpense: string;
  plannedNetBalance: string;
  plannedSavingsRatePercent: string | null;
  incomeCompletionPercent: string | null;
  expenseCompletionPercent: string | null;
  netBalanceCompletionPercent: string | null;
  savingsRateCompletionPercent: string | null;
  categories: CategoryBreakdown[];
}

export function groupHistoryByYear(months: MonthSummary[]): HistoryYearGroup[] {
  const grouped = new Map<string, MonthSummary[]>();
  for (const month of months) {
    const year = month.month.slice(0, 4);
    const existing = grouped.get(year) ?? [];
    existing.push(month);
    grouped.set(year, existing);
  }

  return [...grouped.entries()]
    .sort(([left], [right]) => right.localeCompare(left))
    .map(([year, yearMonths]) => buildYearGroup(year, yearMonths));
}

export function defaultExpandedHistoryYears(groups: HistoryYearGroup[]): string[] {
  return groups.length === 0 ? [] : [groups[0].year];
}

function buildYearGroup(year: string, months: MonthSummary[]): HistoryYearGroup {
  const sortedMonths = [...months].sort((left, right) => right.month.localeCompare(left.month));
  const incomeCents = sumAmounts(sortedMonths.map((month) => month.income.actual_to_date));
  const expenseCents = sumAmounts(sortedMonths.map((month) => month.expense.actual_to_date));
  const netCents = sumAmounts(sortedMonths.map((month) => month.net_balance.actual_to_date));
  const plannedIncome = sumAmounts(sortedMonths.map((month) => month.income.planned));
  const plannedExpense = sumAmounts(sortedMonths.map((month) => month.expense.planned));
  const plannedNet = sumAmounts(sortedMonths.map((month) => month.net_balance.planned));

  // Compare the two savings rates before rounding either one for display.
  const savingsRateCompletionPercent =
    incomeCents !== null && incomeCents > 0n && plannedIncome !== null && plannedIncome > 0n &&
    netCents !== null && plannedNet !== null
      ? sharePercent(plannedNet * incomeCents, netCents * plannedIncome)
      : null;

  const categoryGroups = new Map<string, CategoryBreakdown[]>();
  for (const month of sortedMonths) {
    for (const category of month.categories) {
      const key = `${category.flow_type}:${category.category}`;
      const group = categoryGroups.get(key) ?? [];
      group.push(category);
      categoryGroups.set(key, group);
    }
  }
  const categories = [...categoryGroups.values()].map((group) => {
    const first = group[0];
    const planned = sumAmounts(group.map((item) => item.planned_amount));
    const actual = sumAmounts(group.map((item) => item.actual_to_date));
    return {
      category: first.category,
      flow_type: first.flow_type,
      planned_amount: formatCents(planned) ?? "0.00",
      actual_to_date: formatCents(actual),
      planned_share_percent: sharePercent(first.flow_type === "INCOME" ? plannedIncome : plannedExpense, planned),
      actual_share_percent: sharePercent(first.flow_type === "INCOME" ? incomeCents : expenseCents, actual),
    };
  });

  return {
    year,
    currency: sortedMonths[0]?.currency ?? "CNY",
    months: sortedMonths,
    monthCount: sortedMonths.length,
    actualIncome: formatCents(incomeCents),
    actualExpense: formatCents(expenseCents),
    actualNetBalance: formatCents(netCents),
    actualSavingsRatePercent: sharePercent(incomeCents, netCents),
    actualMonthCount: sortedMonths.filter((month) => month.net_balance.actual_to_date !== null).length,
    plannedMonthCount: sortedMonths.filter((month) => month.planned_item_count > 0).length,
    plannedIncome: formatCents(plannedIncome) ?? "0.00",
    plannedExpense: formatCents(plannedExpense) ?? "0.00",
    plannedNetBalance: formatCents(plannedNet) ?? "0.00",
    plannedSavingsRatePercent: sharePercent(plannedIncome, plannedNet),
    incomeCompletionPercent: sharePercent(plannedIncome, incomeCents),
    expenseCompletionPercent: sharePercent(plannedExpense, expenseCents),
    netBalanceCompletionPercent: sharePercent(plannedNet, netCents),
    savingsRateCompletionPercent,
    categories,
  };
}
