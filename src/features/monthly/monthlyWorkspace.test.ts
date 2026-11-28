import { describe, expect, it } from "vitest";

import type { MonthlyItem } from "../../shared/api/finance";
import {
  hasMonthlyBudgetBaseline,
  monthlyItemCounts,
  specialProjectLink,
} from "./monthlyWorkspace";

function item(overrides: Partial<MonthlyItem>): MonthlyItem {
  return {
    id: overrides.id ?? "item",
    source_plan_item_id: "plan",
    item_name: "项目",
    month: "2026-08",
    category: "ESSENTIAL_EXPENSE",
    flow_type: "EXPENSE",
    recognition_mode: "AMORTIZED",
    item_source: "PLANNED",
    item_origin: "PLAN_LINKED",
    scheduled_date: null,
    planned_amount: "100.00",
    actual_amount: null,
    actual_entry_count: 0,
    variance_amount: null,
    completion_rate_percent: null,
    variance_effect: "UNKNOWN",
    currency: "CNY",
    note: null,
    created_at: "2026-08-01T00:00:00Z",
    updated_at: "2026-08-01T00:00:00Z",
    ...overrides,
  };
}

describe("monthly budget baselines and special project ownership", () => {
  it("counts only actual budget baselines, including zero-valued special snapshots", () => {
    const specialPlanned = item({ id: "special-planned", item_origin: "SPECIAL_PROJECT", source_plan_item_id: null, source_special_project_id: "trip", source_special_allocation_id: "allocation", planned_amount: "0.00" });
    const specialActualOnly = item({ id: "special-actual", item_origin: "SPECIAL_PROJECT", item_source: "ACTUAL_ONLY", source_plan_item_id: null, source_special_project_id: "trip", source_special_allocation_id: null, planned_amount: "0.00", actual_entry_count: 2 });
    const planActualOnly = item({ id: "plan-actual", item_source: "ACTUAL_ONLY", actual_entry_count: 1 });
    expect(monthlyItemCounts([specialPlanned, specialActualOnly, planActualOnly])).toEqual({ total: 3, planned: 1, temporary: 0, entries: 3 });
    expect(hasMonthlyBudgetBaseline(specialPlanned)).toBe(true);
    expect(hasMonthlyBudgetBaseline(specialActualOnly)).toBe(false);
    expect(hasMonthlyBudgetBaseline(planActualOnly)).toBe(false);
  });

  it("links special containers to their single owning project", () => {
    expect(specialProjectLink(item({ item_origin: "SPECIAL_PROJECT", source_special_project_id: "trip /1" }))).toBe("/specials?id=trip%20%2F1");
    expect(specialProjectLink(item({ item_origin: "SPECIAL_PROJECT", source_special_project_id: null }))).toBeNull();
    expect(specialProjectLink(item({ item_origin: "PLAN_LINKED", source_special_project_id: "trip" }))).toBeNull();
  });
});
