import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";

import type { MonthlyItem } from "../../shared/api/finance";
import { MonthlyWorkspace } from "./MonthlyWorkspaceView";
import { defaultMonthlyWorkspaceFilters, filterAndSortMonthlyItems } from "./monthlyWorkspace";

const special: MonthlyItem = {
  id: "special", source_plan_item_id: null, source_special_project_id: "trip", source_special_allocation_id: null,
  item_name: "旅行", month: "2026-10", category: "DISCRETIONARY_BUDGET", flow_type: "EXPENSE", recognition_mode: "AMORTIZED",
  item_source: "ACTUAL_ONLY", has_plan_baseline: false, can_add_entry: true, item_origin: "SPECIAL_PROJECT", scheduled_date: null, planned_amount: "0.00", actual_amount: "80.00", actual_entry_count: 1,
  variance_amount: "80.00", completion_rate_percent: "100.00", variance_effect: "UNFAVORABLE", currency: "CNY", note: null,
  created_at: "2026-10-01T00:00:00Z", updated_at: "2026-10-02T00:00:00Z",
};

function renderWorkspace(...items: MonthlyItem[]) {
  const onSelectItem = vi.fn();
  render(<MemoryRouter><MonthlyWorkspace month="2026-10" items={items} visibleItems={items} filters={defaultMonthlyWorkspaceFilters} onFiltersChange={vi.fn()} onSelectItem={onSelectItem} selectedItemId={null} /></MemoryRouter>);
  return onSelectItem;
}

describe("special project monthly workspace rows", () => {
  it("shows no budget baseline for actual-only containers and opens the owning project independently", async () => {
    const onSelectItem = renderWorkspace({ ...special, source_special_project_id: "trip /1" });
    const row = screen.getByRole("row", { name: "打开 旅行 详情" });
    expect(within(row).getAllByText("—")).toHaveLength(2);
    expect(within(row).getByText("计划外")).toBeInTheDocument();
    expect(within(row).getByText("暂无预算基准")).toBeInTheDocument();
    const link = within(row).getByRole("link", { name: "打开专项" });
    expect(link).toHaveAttribute("href", "/specials?id=trip%20%2F1");
    await userEvent.setup().click(link);
    expect(onSelectItem).not.toHaveBeenCalled();
  });

  it("counts a zero allocation as a budget baseline alongside actual-only entries", () => {
    renderWorkspace(
      { ...special, item_source: "PLANNED", has_plan_baseline: true, can_add_entry: true, source_special_allocation_id: "allocation", completion_rate_percent: null },
      { ...special, id: "unlinked", item_name: "无归属专项", source_special_project_id: null, actual_entry_count: 3 },
      { ...special, id: "rule-fact", item_name: "计划外支出", item_origin: "PLAN_LINKED", source_plan_item_id: "rule", source_special_project_id: "stale-owner" },
    );
    const summary = within(screen.getByLabelText("2026-10类目摘要"));
    for (const [label, count] of [["类目总数", "3"], ["预算类目", "1"], ["临时类目", "0"], ["实际条目", "5"]]) {
      expect(within(summary.getByText(label).parentElement!).getByText(count)).toBeInTheDocument();
    }
    const row = screen.getByRole("row", { name: "打开 旅行 详情" });
    expect(within(row).getByText("¥ 0.00")).toBeInTheDocument();
    expect(within(row).queryByText("暂无预算基准")).not.toBeInTheDocument();
    for (const name of ["无归属专项", "计划外支出"]) {
      const actualOnly = within(screen.getByRole("row", { name: `打开 ${name} 详情` }));
      expect(actualOnly.getByText("暂无预算基准")).toBeInTheDocument();
      expect(actualOnly.queryByRole("link", { name: "打开专项" })).not.toBeInTheDocument();
    }
  });
});

it("distinguishes no plan, a pending result and a zero budget in filters and sorting", () => {
  const pending: MonthlyItem = {
    ...special, id: "pending", item_source: "PLANNED", has_plan_baseline: true, planned_amount: "100.00",
    actual_amount: null, variance_amount: null, variance_effect: "UNKNOWN", actual_entry_count: 0, completion_rate_percent: null,
  };
  const zero: MonthlyItem = {
    ...special, id: "zero", item_source: "PLANNED", has_plan_baseline: true, variance_amount: "20.00",
    actual_amount: "20.00", completion_rate_percent: null,
  };
  const items = [special, pending, zero];
  expect(filterAndSortMonthlyItems(items, { ...defaultMonthlyWorkspaceFilters, variance: "NO_BASELINE" })).toEqual([special]);
  expect(filterAndSortMonthlyItems(items, { ...defaultMonthlyWorkspaceFilters, variance: "UNKNOWN" })).toEqual([pending]);
  expect(filterAndSortMonthlyItems(items, { ...defaultMonthlyWorkspaceFilters, variance: "UNFAVORABLE" })).toEqual([zero]);
  expect(filterAndSortMonthlyItems(items, { ...defaultMonthlyWorkspaceFilters, sort: "VARIANCE" })[0]).toEqual(zero);
});

it("shows the number of collapsed filters and removes one condition without resetting the others", async () => {
  const filters = { ...defaultMonthlyWorkspaceFilters, category: special.category, flow: "EXPENSE" as const };
  const change = vi.fn();
  render(<MemoryRouter><MonthlyWorkspace items={[special]} visibleItems={[special]} filters={filters}
    onFiltersChange={change} onSelectItem={vi.fn()} selectedItemId={null} /></MemoryRouter>);
  const user = userEvent.setup();
  const toggle = screen.getByRole("button", { name: "筛选与排序（2）" });
  expect(toggle).toHaveAttribute("aria-expanded", "false");
  await user.click(toggle);
  expect(toggle).toHaveAttribute("aria-expanded", "true");
  await user.click(screen.getByRole("button", { name: "移除支出" }));
  expect(change).toHaveBeenCalledWith({ ...filters, flow: "ALL" });
});
