import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { deleteActualEntry, listActualEntries, updateMonthlyNote, type ActualEntry, type MonthlyItem } from "../../shared/api/finance";
import { MonthlyDetailDrawer } from "./MonthlyDetailDrawer";
import { refreshFinancialQueries } from "../automatic/refreshFinancialQueries";

vi.mock("../../shared/api/finance", async () => ({
  ...await vi.importActual<typeof import("../../shared/api/finance")>("../../shared/api/finance"),
  deleteActualEntry: vi.fn(), listActualEntries: vi.fn(), updateMonthlyNote: vi.fn(),
}));

const item: MonthlyItem = {
  id: "monthly-1", source_plan_item_id: "rule-1", item_name: "工资", month: "2026-11",
  category: "FIXED_INCOME", flow_type: "INCOME", recognition_mode: "AMORTIZED", item_source: "PLANNED", has_plan_baseline: true, can_add_entry: true,
  item_origin: "PLAN_LINKED", scheduled_date: null, planned_amount: "1200.00", actual_amount: "1200.00",
  actual_entry_count: 2, variance_amount: "0.00", completion_rate_percent: "100.00", variance_effect: "ON_PLAN",
  currency: "CNY", note: null, created_at: "", updated_at: "",
};
const automatic: ActualEntry = {
  id: "entry-automatic", monthly_item_id: item.id, occurred_on: "2026-11-01", effect: "INCREASE",
  amount: "1200.00", source_amount: "1200.00", source_currency: "CNY", exchange_rate: "1.00000000",
  exchange_rate_source: "BASE_CURRENCY", exchange_rate_observed_on: "2026-11-01", origin: "AUTOMATIC",
  note: "规则自动入账", detail_group: "固定工资", created_at: "", updated_at: "",
};
const migrated: ActualEntry = { ...automatic, id: "entry-migrated", origin: "MIGRATED_AGGREGATE", note: "旧版实际总额迁移", detail_group: null };

function setup(monthlyItem = item) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  const onClose = vi.fn();
  const onSaved = vi.fn(() => refreshFinancialQueries(client, { kind: "monthly", month: monthlyItem.month }));
  const onEditEntry = vi.fn();
  render(<QueryClientProvider client={client}><MemoryRouter><MonthlyDetailDrawer item={monthlyItem} onClose={onClose} onSaved={onSaved} onDeleted={vi.fn()} onAddEntry={vi.fn()} onEditEntry={onEditEntry} /></MemoryRouter></QueryClientProvider>);
  return { onClose, onSaved, onEditEntry };
}

beforeEach(() => {
  vi.mocked(listActualEntries).mockReset().mockResolvedValue([automatic, migrated]);
  vi.mocked(deleteActualEntry).mockReset().mockResolvedValue(undefined);
});
afterEach(cleanup);

describe("automatic actual records in monthly details", () => {
  it("identifies automatic entries and allows editing without unlocking migrated aggregates", async () => {
    const user = userEvent.setup();
    const { onEditEntry } = setup();
    expect(await screen.findByText("自动入账")).toBeInTheDocument();
    expect(screen.getByText("分组：固定工资")).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "编辑" })).toHaveLength(1);
    expect(screen.getAllByRole("button", { name: "删除" })).toHaveLength(1);
    await user.click(screen.getByRole("button", { name: "编辑" }));
    expect(onEditEntry).toHaveBeenCalledWith(item, automatic);
  });

  it("displays stored rate derivation for a foreign-currency actual", async () => {
    vi.mocked(listActualEntries).mockResolvedValue([{
      ...automatic, source_currency: "USD", source_amount: "100.00", exchange_rate: "7.20000000",
      exchange_rate_source: "MANUAL", exchange_rate_observed_on: "2026-11-04",
      exchange_rate_rebased_from_currency: "EUR", exchange_rate_rebased_on: "2026-11-04",
    }]);
    setup();
    expect(await screen.findByText(/本位币切换换算 · 原本位币 EUR · 换算日 2026-11-04/)).toBeInTheDocument();
    expect(screen.queryByText(/备用手动汇率|欧洲央行每日参考汇率/)).not.toBeInTheDocument();
  });

  it("guards repeated deletion and keeps its confirmation open until the operation finishes", async () => {
    let complete!: () => void;
    vi.mocked(deleteActualEntry).mockReturnValue(new Promise<void>((resolve) => { complete = resolve; }));
    const { onClose, onSaved } = setup();
    fireEvent.click(await screen.findByRole("button", { name: "删除" }));
    const confirmation = screen.getByRole("dialog", { name: "确认删除这条记录？" });
    expect(confirmation).toHaveTextContent("不会在再次检查或重启时重新生成");
    const confirm = screen.getByRole("button", { name: "确认删除" });
    fireEvent.click(confirm);
    fireEvent.click(confirm);
    await waitFor(() => expect(deleteActualEntry).toHaveBeenCalledTimes(1));
    expect(deleteActualEntry).toHaveBeenCalledWith(automatic.id);
    fireEvent.keyDown(confirmation, { key: "Escape" });
    fireEvent.click(screen.getByRole("button", { name: "关闭项目详情" }));
    expect(onClose).not.toHaveBeenCalled();
    expect(confirmation).toBeInTheDocument();
    vi.mocked(listActualEntries).mockResolvedValue([migrated]);
    await act(async () => { complete(); });
    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole("dialog", { name: "确认删除这条记录？" })).not.toBeInTheDocument();
    expect(screen.queryByText("自动入账")).not.toBeInTheDocument();
  });

  it("blocks duplicate saves, mutation, cancellation and closing until a note is saved", async () => {
    let resolve!: (result: MonthlyItem) => void;
    vi.mocked(updateMonthlyNote).mockReset().mockReturnValue(new Promise((complete) => { resolve = complete; }));
    const { onClose, onSaved } = setup();
    fireEvent.click(screen.getByRole("button", { name: "添加" }));
    const field = screen.getByLabelText("工资 月度备注");
    fireEvent.change(field, { target: { value: "原稿" } });
    const save = screen.getByRole("button", { name: "保存备注" });
    fireEvent.click(save);
    fireEvent.click(save);
    await waitFor(() => expect(field).toBeDisabled());
    expect(screen.getByRole("button", { name: "取消" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "关闭项目详情" })).toBeDisabled();
    await userEvent.setup().type(field, "新稿");
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    fireEvent.mouseDown(screen.getByRole("dialog").parentElement!);
    expect(onClose).not.toHaveBeenCalled();
    expect(field).toHaveValue("原稿");
    expect(updateMonthlyNote).toHaveBeenCalledExactlyOnceWith({ id: item.id, note: "原稿" });
    await act(async () => { resolve({ ...item, note: "原稿" }); });
    await waitFor(() => expect(field).not.toBeInTheDocument());
    expect(onSaved).toHaveBeenCalledOnce();
  });

  it("hides creation on detached rules, shows no baseline and keeps correction and retry available", async () => {
    vi.mocked(listActualEntries).mockRejectedValueOnce(new Error("查询失败"));
    const { onEditEntry } = setup({ ...item, item_source: "ACTUAL_ONLY", has_plan_baseline: false, can_add_entry: false });
    expect(screen.getByLabelText("项目执行摘要")).toHaveTextContent("计划金额计划外");
    expect(screen.queryByRole("button", { name: "添加收入或冲减" })).not.toBeInTheDocument();
    expect(screen.getByText(/原规则已删除/)).toBeVisible();
    fireEvent.click(await screen.findByRole("button", { name: "重试读取条目" }));
    fireEvent.click(await screen.findByRole("button", { name: "编辑" }));
    expect(onEditEntry).toHaveBeenCalledWith(expect.objectContaining({ id: item.id }), automatic);
  });

  it("keeps special actual-only rows distinct from planned amounts and links the owning special", async () => {
    setup({ ...item, item_origin: "SPECIAL_PROJECT", item_source: "ACTUAL_ONLY", has_plan_baseline: false, can_add_entry: true, source_plan_item_id: null, source_special_project_id: "trip /1", source_special_allocation_id: null, planned_amount: "0.00" });
    await screen.findByText("自动入账");
    expect(screen.getByText("专项计划外实际")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "查看专项" })).toHaveAttribute("href", "/specials?id=trip%20%2F1");
    expect(screen.queryByRole("button", { name: "删除临时类目" })).not.toBeInTheDocument();
  });
});
