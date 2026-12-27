import type { MonthlyItem } from "../../shared/api/finance";
import { sharePercent, sumAmounts } from "../../shared/formatting/amounts";

export type RankingBasis = "ACTUAL" | "PLANNED";

// Keep the chart and the ranking in sync even if a non-positive slice is omitted.
export const annualCategoryColors: Record<string, string> = {
  FIXED_INCOME: "#5070dd",
  VARIABLE_INCOME: "#b6d634",
  ESSENTIAL_EXPENSE: "#5070dd",
  FIXED_COMMITMENT_EXPENSE: "#b6d634",
  DISCRETIONARY_BUDGET: "#505372",
};

// Names and categories can change between snapshots. Only stable rule and
// special-project references join months within the selected scope.
function sourceKey(item: MonthlyItem): string {
  if (item.source_plan_item_id) return "rule:" + item.source_plan_item_id;
  if (item.source_special_project_id) return "special:" + item.source_special_project_id;
  return "item:" + item.id;
}

export function buildAnnualRanking(items: MonthlyItem[], basis: RankingBasis, merge: boolean) {
  const sources = new Map<string, MonthlyItem[]>();
  for (const item of items) {
    const key = sourceKey(item);
    const members = sources.get(key) ?? [];
    members.push(item);
    sources.set(key, members);
  }
  const groups = merge ? [...sources.values()] : items.map((item) => [item]);
  const planned = (item: MonthlyItem) => item.has_plan_baseline ? item.planned_amount : null;
  const total = sumAmounts(items.map((item) => basis === "ACTUAL" ? item.actual_amount : planned(item)));
  const rows = groups.map((members) => {
    members.sort((a, b) => b.month.localeCompare(a.month));
    const plan = sumAmounts(members.map(planned));
    const actual = sumAmounts(members.map((item) => item.actual_amount));
    const amount = basis === "ACTUAL" ? actual : plan;
    return {
      key: merge ? sourceKey(members[0]) : members[0].id,
      name: members[0].item_name,
      category: members.every((item) => item.category === members[0].category) ? members[0].category : null,
      members, plan, actual, amount, share: sharePercent(total, amount),
    };
  });
  rows.sort((a, b) => {
    if (a.amount !== b.amount) {
      if (a.amount === null) return 1;
      if (b.amount === null) return -1;
      return a.amount > b.amount ? -1 : 1;
    }
    return a.name.localeCompare(b.name, "zh-CN")
      || b.members[0].month.localeCompare(a.members[0].month)
      || a.key.localeCompare(b.key);
  });
  const categoryCount = new Set(items.map((item) => item.category)).size;
  const missingCount = rows.filter((row) => row.amount === null).length;
  return { rows, total, categoryCount, missingCount, canMerge: sources.size < items.length };
}

export type AnnualRankingRow = ReturnType<typeof buildAnnualRanking>["rows"][number];
