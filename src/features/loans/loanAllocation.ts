import type { LoanAllocation } from "../../shared/api/loans";
import { formatCents, parseCents } from "../../shared/formatting/amounts";

export const allocationFields = ["principal", "interest", "fees"] as const;
export const allocationLabels = { principal: "本金", interest: "利息", fees: "费用" };

export function validateAllocations(
  rows: LoanAllocation[],
  expected: Pick<LoanAllocation, typeof allocationFields[number]>,
): string | null {
  if (!rows.length) return "分配已清空，请添加分配或重新自动分配。";
  const totals = { principal: 0n, interest: 0n, fees: 0n };
  const assigned = new Set<string | null>();
  for (const [index, row] of rows.entries()) {
    if (assigned.has(row.installmentId)) return `第${index + 1}条的分配期次重复，请合并同一期次的分配。`;
    assigned.add(row.installmentId);
    let hasAmount = false;
    for (const field of allocationFields) {
      const amount = parseCents(row[field]);
      if (amount === null || amount < 0n) return `第${index + 1}条的${allocationLabels[field]}须为非负金额，最多两位小数。`;
      totals[field] += amount;
      if (amount > 0n) hasAmount = true;
    }
    if (!hasAmount) return `第${index + 1}条分配金额须大于零。`;
  }
  const mismatches = allocationFields.filter((field) => totals[field] !== parseCents(expected[field]));
  if (!mismatches.length) return null;
  return mismatches.map((field) =>
    `${allocationLabels[field]}已分配 ${formatCents(totals[field])}，应分配 ${expected[field]}`,
  ).join("。") + "。";
}
