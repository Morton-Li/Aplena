import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { invoke } from "@tauri-apps/api/core";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { ActualEntryInput, AnnualFlow, MonthAnalytics, MonthlyItem } from "../../shared/api/finance";
import { MonthlyPage } from "../monthly/MonthlyPage";
import { HistoryPage } from "./HistoryPage";
import { buildAnnualRanking } from "./annualRanking";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("../../shared/components/AnalyticsChart", () => ({ AnalyticsChart: ({ option, label }: { option: unknown; label: string }) => <div role="img" aria-label={label} data-option={JSON.stringify(option)} /> }));
beforeEach(() => { vi.mocked(invoke).mockReset(); });

const metric = { planned: "0.00", actual_to_date: "0.00", variance: null, completion_percent: null, variance_effect: "UNKNOWN" as const };
const previous: MonthAnalytics = {
  month: "2026-01", currency: "CNY", total_item_count: 1, planned_item_count: 0,
  income: metric, expense: metric, net_balance: metric, planned_savings_rate_percent: null,
  actual_savings_rate_percent: null, savings_rate_percentage_point_variance: null, savings_rate_plan_completion_percent: null,
  categories: [], projects: [], important_variances: [],
};
const monthly: MonthlyItem = {
  id: "historical-item", source_plan_item_id: null, item_name: "历史维修", month: "2026-02",
  category: "ESSENTIAL_EXPENSE", flow_type: "EXPENSE", recognition_mode: "AMORTIZED",
  item_source: "ACTUAL_ONLY", has_plan_baseline: false, can_add_entry: true, item_origin: "MANUAL", scheduled_date: null, planned_amount: "0.00",
  actual_amount: null, actual_entry_count: 0, variance_amount: null, completion_rate_percent: null,
  variance_effect: "UNKNOWN", currency: "CNY", note: null, created_at: "", updated_at: "",
};

function Location() {
  const location = useLocation();
  return <output aria-label="当前地址">{location.pathname}{location.search}</output>;
}

function setup({ route = "/history", needsInitialization = false, historyMonths = [], annualItems, flowItems }: {
  route?: string;
  needsInitialization?: boolean;
  historyMonths?: MonthAnalytics[];
  annualItems?: (category: string) => MonthlyItem[];
  flowItems?: (flow: AnnualFlow) => MonthlyItem[];
} = {}) {
  let items: MonthlyItem[] = [];
  let initialized = false;
  const entries: object[] = [];
  vi.mocked(invoke).mockImplementation(async (command, args) => {
    switch (command) {
      case "get_history_summary": return { months: historyMonths } as never;
      case "list_annual_category_items": return annualItems?.((args as { category: string }).category) as never;
      case "list_annual_flow_items": return flowItems?.((args as { flowType: AnnualFlow }).flowType) as never;
      case "list_existing_months": return historyMonths.map((month) => month.month) as never;
      case "get_month_analytics": return (historyMonths.find((month) => month.month === (args as { month: string }).month) ?? { ...previous, month: (args as { month: string }).month, total_item_count: 0 }) as never;
      case "get_startup_status": return { current_month: "2026-11", initialization: null, error: null } as never;
      case "get_loan_month_summary": return { has_loans: false } as never;
      case "list_exchange_rates": return [{ currency: "CNY", base_currency: "CNY", rate: "1.00000000", is_base_currency: true, source: "BASE_CURRENCY", observed_on: null, plan_reference_count: 0, updated_at: "" }] as never;
      case "list_monthly_items": return items as never;
      case "list_actual_entries": return entries as never;
      case "list_automatic_occurrences": return [] as never;
      case "get_domain_contract": return { categories: [{ code: "ESSENTIAL_EXPENSE", label: "必要支出" }] } as never;
      case "preview_month": return {
        month: "2026-02", direction: "HISTORICAL", requires_confirmation: true, existing_count: initialized ? 1 : 0,
        candidate_count: 0, excluded_count: 0, missing_currencies: needsInitialization && !initialized ? ["USD"] : [], warnings: [], items: [],
      } as never;
      case "initialize_month": {
        const { input } = args as { input: { rateOverrides: { rate: string }[] } };
        if (input.rateOverrides[0]?.rate === "0") throw { error_code: "INVALID_EXCHANGE_RATE", message_key: "error.invalid_exchange_rate" };
        initialized = true;
        items = [{ ...monthly, item_source: "PLANNED", has_plan_baseline: true, item_origin: "PLAN_LINKED", source_plan_item_id: "rule", planned_amount: "700.00" }];
        return { month: "2026-02", created_count: 1, skipped_existing_count: 0, excluded_count: 0, warnings: [] } as never;
      }
      case "create_manual_monthly_item": items = [monthly]; return monthly as never;
      case "create_actual_entry": {
        const input = (args as { input: ActualEntryInput }).input;
        const entry = { id: "actual", monthly_item_id: input.monthlyItemId, occurred_on: input.occurredOn, effect: input.effect,
          amount: input.amount, source_amount: input.amount, source_currency: input.currency, exchange_rate: input.exchangeRate,
          exchange_rate_source: input.exchangeRateSource, exchange_rate_observed_on: input.exchangeRateObservedOn, origin: "USER", note: null, detail_group: null, created_at: "", updated_at: "" };
        entries.push(entry);
        return entry as never;
      }
      default: throw new Error(`Unexpected command: ${command}`);
    }
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  render(<QueryClientProvider client={client}><MemoryRouter initialEntries={[route]}><Location /><Routes>
    <Route path="/history" element={<HistoryPage />} /><Route path="/history/:month" element={<HistoryPage />} />
    <Route path="/history/year/:year" element={<HistoryPage />} />
    <Route path="/monthly" element={<MonthlyPage />} />
  </Routes></MemoryRouter></QueryClientProvider>);
}

function writes() {
  return vi.mocked(invoke).mock.calls.filter(([command]) => !/^(get_|list_|preview_)/.test(command));
}

async function chooseHistoricalMonth(month = "2026-02") {
  const button = await screen.findByRole("button", { name: "补录历史月份" });
  await waitFor(() => expect(button).toBeEnabled());
  fireEvent.click(button);
  fireEvent.change(screen.getByLabelText("补录月份"), { target: { value: month } });
  fireEvent.click(screen.getByRole("button", { name: "补录这个历史月份" }));
  await waitFor(() => expect(screen.getByLabelText("当前地址")).toHaveTextContent(`/monthly?month=${month}`));
}

describe("historical month backfill", () => {
  it("records the first historical expense from an empty archive", async () => {
    setup();
    expect(await screen.findByRole("heading", { name: "还没有可查看的月份" })).toBeInTheDocument();
    await chooseHistoricalMonth();
    await screen.findByRole("heading", { name: "2026 年 2 月" });
    expect(writes()).toHaveLength(0);
    expect(vi.mocked(invoke).mock.calls.some(([command]) => command === "check_automatic_entries")).toBe(false);
    fireEvent.click(screen.getAllByRole("button", { name: "添加临时类目" })[0]);
    fireEvent.change(screen.getByLabelText("类目名称"), { target: { value: "历史维修" } });
    fireEvent.click(screen.getByRole("button", { name: "创建临时类目" }));
    fireEvent.click(await screen.findByRole("button", { name: "添加支出或退款" }));
    fireEvent.change(screen.getByLabelText("原币金额"), { target: { value: "12.50" } });
    fireEvent.click(screen.getByRole("button", { name: "保存条目" }));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith("create_actual_entry", { input: expect.objectContaining({ monthlyItemId: monthly.id, occurredOn: "2026-02-01", amount: "12.50", effect: "INCREASE" }) }));
    expect(writes().map(([command]) => command)).toEqual(["create_manual_monthly_item", "create_actual_entry"]);
  });

  it("validates the month, rejects current/future dates and cancels without writes", async () => {
    setup();
    const button = await screen.findByRole("button", { name: "补录历史月份" });
    await waitFor(() => expect(button).toBeEnabled());
    fireEvent.click(button);
    for (const value of ["", "0000-01", "2026-13", "2026-11", "2026-12"]) {
      fireEvent.change(screen.getByLabelText("补录月份"), { target: { value } });
      fireEvent.click(screen.getByRole("button", { name: "补录这个历史月份" }));
      expect(screen.getByRole("alert")).toHaveTextContent("请选择当前自然月之前的有效月份");
      expect(screen.getByLabelText("当前地址")).toHaveTextContent("/history");
    }
    fireEvent.click(screen.getByRole("button", { name: "取消" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(writes()).toHaveLength(0);
  });

  it("offers existing month adjustments through its report without the archive picker", async () => {
    setup({ historyMonths: [previous] });
    const report = await screen.findByRole("link", { name: /查看 2026 年 1 月 详细报告/ });
    expect(screen.queryByRole("button", { name: "补录历史月份" })).not.toBeInTheDocument();
    const archive = within(screen.getByRole("table", { name: "2026 年月度详细报告" }));
    expect(archive.getAllByRole("columnheader").map((header) => header.textContent))
      .toEqual(["月份", "实际收入", "实际支出", "实际净结余", "储蓄率", "操作"]);
    expect(archive.getByRole("row", { name: /2026 年 1 月/ }).children).toHaveLength(6);
    fireEvent.click(report);
    expect(await screen.findByRole("link", { name: "调整该月数据" })).toHaveAttribute("href", "/monthly?month=2026-01");
    expect(screen.queryByText(/计划基准|仅实际/)).not.toBeInTheDocument();
    const summary = screen.getByRole("region", { name: "2026-01 核心指标" });
    expect(within(summary).getAllByText("¥ 0.00")).toHaveLength(3);
    const statement = within(screen.getByRole("table", { name: "2026-01 月度执行结果" }));
    const income = within(statement.getByRole("row", { name: /总收入/ }));
    expect(income.getAllByRole("cell").map((cell) => cell.textContent)).toEqual(["—", "¥ 0.00", "—", "—"]);
    expect(writes()).toHaveLength(0);
  });

  it("offers backfill directly from a missing report", async () => {
    setup({ route: "/history/2026-02" });
    fireEvent.click(await screen.findByRole("link", { name: "补录这个历史月份" }));
    await screen.findByRole("heading", { name: "2026 年 2 月" });
    expect(writes()).toHaveLength(0);
  });

  it.each(["2026-13", "0000-01", "2026-12"])("does not offer historical backfill for invalid or future report %s", async (month) => {
    setup({ route: `/history/${month}` });
    await screen.findByRole("heading", { name: "没有找到这个月份" });
    expect(screen.queryByRole("link", { name: "补录这个历史月份" })).not.toBeInTheDocument();
    expect(writes()).toHaveLength(0);
  });

  it("retains explicit initialization confirmation, historical warning and temporary rate validation", async () => {
    setup({ needsInitialization: true });
    await chooseHistoricalMonth();
    fireEvent.click(await screen.findByRole("button", { name: "初始化该月" }));
    const dialog = screen.getByRole("dialog", { name: "初始化 2026-02" });
    expect(dialog).toHaveTextContent("当前汇率不一定代表当时汇率");
    const confirm = within(dialog).getByRole("button", { name: "确认创建月度快照" });
    expect(confirm).toBeDisabled();
    expect(writes()).toHaveLength(0);
    fireEvent.click(within(dialog).getByRole("checkbox"));
    expect(confirm).toBeDisabled();
    fireEvent.change(screen.getByLabelText("USD 临时汇率（必填）"), { target: { value: "0" } });
    fireEvent.click(confirm);
    await within(dialog).findByRole("alert");
    expect(dialog).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("USD 临时汇率（必填）"), { target: { value: "7" } });
    fireEvent.click(confirm);
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(invoke).toHaveBeenCalledWith("initialize_month", { input: { month: "2026-02", confirmed: true, rateOverrides: [{ currency: "USD", rate: "7" }] } });
    expect(writes().every(([command]) => command === "initialize_month")).toBe(true);
  });
});

describe("history overview", () => {
  const missing = { ...metric, actual_to_date: null };

  it("summarizes all years before the report index using one read and a ratio of totals", async () => {
    setup({ historyMonths: [
      { ...previous, month: "2026-02", income: { ...metric, actual_to_date: "899.99" }, expense: { ...metric, actual_to_date: "800.00" }, net_balance: { ...metric, actual_to_date: "99.99" } },
      { ...previous, month: "2025-11", income: { ...metric, actual_to_date: "100.01" }, expense: { ...metric, actual_to_date: "60.00" }, net_balance: { ...metric, actual_to_date: "40.01" } },
      { ...previous, month: "2026-03", income: missing, expense: missing, net_balance: missing },
    ] });
    const overview = await screen.findByRole("region", { name: "历史总览" });
    expect(overview.nextElementSibling).toHaveAccessibleName("年度与月度报告");
    expect(overview).toHaveTextContent("2025 年 11 月 至 2026 年 3 月 · 2 个月有实际收支");
    expect(within(overview).getAllByRole("article").map((card) => card.textContent)).toEqual([
      "累计收入¥ 1,000.00", "累计支出¥ 860.00", "累计净结余¥ 140.00", "整体储蓄率14.00%",
    ]);
    expect(vi.mocked(invoke).mock.calls.map(([command]) => command)).toEqual(["get_history_summary"]);
  });

  it("keeps missing actuals empty and distinguishes them from recorded zeroes", async () => {
    setup({ historyMonths: [{ ...previous, income: missing, expense: missing, net_balance: missing }] });
    const overview = await screen.findByRole("region", { name: "历史总览" });
    expect(overview).toHaveTextContent("2026 年 1 月 · 尚无实际收支");
    expect(within(overview).getAllByText("—")).toHaveLength(4);
  });

  it("shows zero amounts and leaves the savings rate empty when income is zero", async () => {
    setup({ historyMonths: [previous] });
    const overview = await screen.findByRole("region", { name: "历史总览" });
    expect(within(overview).getAllByText("¥ 0.00")).toHaveLength(3);
    expect(within(overview).getByText("整体储蓄率").parentElement).toHaveTextContent("—");
  });
});

describe("annual reports", () => {
  const months: MonthAnalytics[] = [
    { ...previous, month: "2025-12" },
    { ...previous, month: "2026-01", income: { ...metric, actual_to_date: "100.00" }, expense: { ...metric, actual_to_date: "50.00" }, net_balance: { ...metric, actual_to_date: "50.00" } },
    { ...previous, month: "2026-02", income: { ...metric, actual_to_date: "900.00" }, expense: { ...metric, actual_to_date: "810.00" }, net_balance: { ...metric, actual_to_date: "90.00" } },
  ];

  it("opens an annual report from the archive and drills down to a monthly report without writes", async () => {
    setup({ historyMonths: months });
    fireEvent.click(await screen.findByRole("link", { name: "查看 2026 年年度报告" }));
    await screen.findByRole("heading", { name: "2026 年" });
    const summary = screen.getByRole("region", { name: "2026 年核心指标" });
    expect(summary).toHaveTextContent("1,000.00");
    expect(summary).toHaveTextContent("860.00");
    expect(summary).toHaveTextContent("140.00");
    expect(summary).toHaveTextContent("14.00%");
    const trend = JSON.parse(screen.getByRole("img", { name: "2026 年收入、支出与净结余趋势图" }).getAttribute("data-option")!);
    expect(trend.series[0].data).toEqual([100, 900, null, null, null, null, null, null, null, null, null, null]);
    expect(screen.getByRole("heading", { name: "年度分类结构" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "← 2025 年" })).toHaveAttribute("href", "/history/year/2025");
    fireEvent.click(screen.getByRole("link", { name: "2026 年 2 月" }));
    await screen.findByRole("heading", { name: "2026 年 2 月" });
    expect(writes()).toHaveLength(0);
  });

  it("opens an annual report directly and preserves months with no actual data", async () => {
    setup({ historyMonths: [{ ...previous, income: { ...metric, actual_to_date: null }, expense: { ...metric, actual_to_date: null }, net_balance: { ...metric, actual_to_date: null } }], route: "/history/year/2026" });
    await screen.findByRole("heading", { name: "2026 年" });
    expect(screen.getByText(/该年度尚无实际记录/)).toBeInTheDocument();
    expect(screen.getByRole("table", { name: "2026 年各月执行明细" })).toHaveTextContent("—");
    expect(writes()).toHaveLength(0);
  });

  it.each(["2024", "invalid"])("shows a missing annual report for %s without creating data", async (year) => {
    setup({ historyMonths: months, route: `/history/year/${year}` });
    await screen.findByRole("heading", { name: "没有找到这个年度" });
    expect(writes()).toHaveLength(0);
  });
});

describe("annual project rankings", () => {
  const planned: MonthlyItem = {
    ...monthly, id: "jan", month: "2026-01", source_plan_item_id: "rule-1", item_name: "旧名称",
    item_source: "PLANNED", item_origin: "PLAN_LINKED", has_plan_baseline: true, planned_amount: "80.00", actual_amount: "50.00",
  };
  const items = [
    planned,
    { ...planned, id: "feb", month: "2026-02", item_name: "水电费", actual_amount: "70.00" },
    { ...planned, id: "other", source_plan_item_id: "rule-2", item_name: "通勤", planned_amount: "180.00", actual_amount: "80.00" },
    { ...monthly, item_name: "维修" },
  ];
  const report = {
    ...previous, planned_item_count: 3,
    income: { ...metric, planned: "500.00", actual_to_date: "600.00" },
    expense: { ...metric, planned: "340.00", actual_to_date: "200.00" },
    net_balance: { ...metric, planned: "160.00", actual_to_date: "400.00" },
    categories: [
      { category: "ESSENTIAL_EXPENSE", flow_type: "EXPENSE", planned_amount: "340.00", actual_to_date: "200.00", planned_share_percent: "100.00", actual_share_percent: "100.00" },
      { category: "FIXED_INCOME", flow_type: "INCOME", planned_amount: "500.00", actual_to_date: "600.00", planned_share_percent: "100.00", actual_share_percent: "100.00" },
    ],
  };

  it("opens either total on demand, ranks all categories against that flow and reuses the data when sorting or splitting", async () => {
    const expenses = [
      ...items,
      { ...planned, id: "fixed", source_plan_item_id: "insurance", category: "FIXED_COMMITMENT_EXPENSE",
        item_name: "商业保险", planned_amount: "60.00", actual_amount: "240.00" },
      { ...monthly, id: "trip", category: "DISCRETIONARY_BUDGET", item_name: "旅行", actual_amount: "60.00" },
    ];
    const income = [
      { ...planned, category: "FIXED_INCOME", flow_type: "INCOME", item_name: "工资", planned_amount: "500.00", actual_amount: "540.00" },
      { ...monthly, category: "VARIABLE_INCOME", flow_type: "INCOME", item_name: "奖金", actual_amount: "60.00" },
    ];
    setup({
      route: "/history/year/2026",
      historyMonths: [{ ...report, expense: { ...metric, planned: "400.00", actual_to_date: "500.00" } }],
      flowItems: (flow) => flow === "EXPENSE" ? expenses : income,
    });
    const summary = within(await screen.findByRole("region", { name: "2026 年核心指标" }));
    expect(invoke).toHaveBeenCalledTimes(1);
    fireEvent.click(summary.getByRole("button", { name: "查看支出综合排名" }));
    const dialog = within(screen.getByRole("dialog", { name: "项目综合排名" }));
    const table = within(await dialog.findByRole("table", { name: "支出综合排名" }));
    expect(invoke).toHaveBeenCalledWith("list_annual_flow_items", { year: "2026", flowType: "EXPENSE" });
    expect(dialog.getByText("实际支出合计 · 3 个类别 · 5 项")).toBeInTheDocument();
    expect(dialog.getByText("¥ 500.00")).toBeInTheDocument();
    expect(table.getAllByRole("row")[1]).toHaveTextContent(/商业保险.*固定承诺支出.*48.00%/);
    expect(table.getByRole("row", { name: /水电费/ })).toHaveTextContent(/必要支出.*24.00%/);
    expect(table.getByRole("row", { name: /旅行/ })).toHaveTextContent(/自主性预算.*计划外.*12.00%/);
    expect(dialog.getByText("1 项未录入实际金额，不参与实际排名。")).toBeInTheDocument();
    fireEvent.click(table.getByRole("button", { name: "计划金额" }));
    expect(table.getAllByRole("row")[1]).toHaveTextContent(/通勤.*45.00%/);
    expect(dialog.getByText("2 项没有计划基准，不参与计划排名。")).toBeInTheDocument();
    fireEvent.click(dialog.getByRole("button", { name: "按月分列" }));
    expect(table.getAllByRole("row")).toHaveLength(7);
    expect(table.getByRole("row", { name: /旧名称/ })).toHaveTextContent("20.00%");
    expect(invoke).toHaveBeenCalledTimes(2);
    fireEvent.click(dialog.getByRole("button", { name: "收入" }));
    const incomeTable = within(await dialog.findByRole("table", { name: "收入综合排名" }));
    expect(invoke).toHaveBeenCalledWith("list_annual_flow_items", { year: "2026", flowType: "INCOME" });
    expect(incomeTable.getByRole("button", { name: "计划金额" })).toHaveAttribute("aria-pressed", "true");
    expect(incomeTable.getAllByRole("row")[1]).toHaveTextContent(/工资.*固定收入.*100.00%/);
    fireEvent.click(dialog.getByRole("button", { name: "关闭" }));
    fireEvent.click(summary.getByRole("button", { name: "查看收入综合排名" }));
    expect(await screen.findByRole("row", { name: /奖金.*浮动收入/ })).toHaveTextContent("10.00%");
    expect(writes()).toHaveLength(0);
  });

  it("inherits the structure basis, keeps one source across category changes and shows the original monthly categories", async () => {
    const changed = { ...items[1], category: "FIXED_COMMITMENT_EXPENSE" };
    setup({ route: "/history/year/2026", historyMonths: [report], flowItems: () => [planned, changed] });
    fireEvent.click(await screen.findByRole("button", { name: "计划占比" }));
    fireEvent.click(screen.getByRole("button", { name: "支出综合排名" }));
    const table = within(await screen.findByRole("table", { name: "支出综合排名" }));
    expect(table.getByRole("columnheader", { name: "计划金额" })).toHaveAttribute("aria-sort", "descending");
    expect(table.getByRole("row", { name: /多个类别/ })).toHaveTextContent(/水电费.*160.00.*120.00.*100.00%/);
    fireEvent.click(table.getByRole("button", { name: /水电费/ }));
    expect(table.getByRole("row", { name: /旧名称/ })).toHaveTextContent("必要支出");
    expect(table.getByRole("row", { name: /固定承诺支出/ })).toHaveTextContent("70.00");
    fireEvent.click(table.getByRole("link", { name: "查看 2026 年 1 月 详细报告" }));
    expect(screen.getByLabelText("当前地址")).toHaveTextContent("/history/2026-01");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("retries a flow read, falls back to signed actuals without plans and lets users leave an empty direction", async () => {
    const read = vi.fn().mockRejectedValueOnce(new Error("offline")).mockReturnValueOnce([])
      .mockReturnValueOnce([{ ...monthly, actual_amount: "120.00" }, {
        ...monthly, id: "return", item_name: "退款", category: "DISCRETIONARY_BUDGET", actual_amount: "-20.00",
      }]);
    setup({ route: "/history/year/2026", historyMonths: [report], flowItems: read });
    fireEvent.click(await screen.findByRole("button", { name: "收入结构" }));
    fireEvent.click(screen.getByRole("button", { name: "计划占比" }));
    fireEvent.click(screen.getByRole("button", { name: "收入综合排名" }));
    const dialog = within(screen.getByRole("dialog"));
    fireEvent.click(await dialog.findByRole("button", { name: "重试" }));
    expect(await dialog.findByText("该年度暂无收入项目。")).toBeInTheDocument();
    fireEvent.click(dialog.getByRole("button", { name: "支出" }));
    const table = within(await dialog.findByRole("table", { name: "支出综合排名" }));
    expect(table.queryByText("计划金额")).not.toBeInTheDocument();
    expect(table.getByText("120.00%")).toBeInTheDocument();
    expect(table.getByText("−20.00%")).toBeInTheDocument();
    expect(read.mock.calls).toEqual([["INCOME"], ["INCOME"], ["EXPENSE"]]);
  });

  it("reads a single category on demand and ranks combined or separate months by either amount", async () => {
    setup({ route: "/history/year/2026", historyMonths: [report], annualItems: () => items });
    const statement = within(await screen.findByRole("table", { name: "2026 年度执行结果" }));
    expect(statement.getByRole("columnheader", { name: "达成率" })).toBeInTheDocument();
    expect(statement.getAllByRole("row").slice(1).map((row) => row.lastElementChild?.textContent))
      .toEqual(["120.00%", "58.82%", "250.00%", "208.33%"]);
    expect(vi.mocked(invoke).mock.calls.map(([command]) => command)).toEqual(["get_history_summary"]);
    fireEvent.click(screen.getByRole("button", { name: "查看必要支出项目排名" }));
    const table = within(await screen.findByRole("table", { name: "必要支出项目排名" }));
    expect(invoke).toHaveBeenCalledWith("list_annual_category_items", { year: "2026", category: "ESSENTIAL_EXPENSE" });
    const first = table.getAllByRole("row")[1];
    expect(first).toHaveTextContent("水电费");
    expect(first).toHaveTextContent("¥ 160.00");
    expect(first).toHaveTextContent("¥ 120.00");
    expect(first).toHaveTextContent("60.00%");
    expect(table.getByRole("row", { name: /维修/ })).toHaveTextContent("未录入");
    expect(table.queryByText("旧名称")).not.toBeInTheDocument();
    fireEvent.click(table.getByRole("button", { name: /水电费/ }));
    const january = table.getByRole("row", { name: /旧名称/ });
    expect(january).toHaveTextContent("¥ 50.00");
    expect(within(january).getByRole("link", { name: "查看 2026 年 1 月 详细报告" })).toHaveAttribute("href", "/history/2026-01");
    fireEvent.click(table.getByRole("button", { name: "计划金额" }));
    expect(table.getAllByRole("row")[1]).toHaveTextContent("通勤");
    expect(table.getAllByRole("row")[1]).toHaveTextContent("52.94%");
    fireEvent.click(screen.getByRole("button", { name: "按月分列" }));
    expect(table.getAllByRole("row")).toHaveLength(5);
    fireEvent.click(table.getByRole("button", { name: "实际金额" }));
    expect(table.getAllByRole("row")[1]).toHaveTextContent("40.00%");
    fireEvent.click(screen.getByRole("button", { name: "合并同一计划" }));
    expect(table.getAllByRole("row")).toHaveLength(4);
    expect(vi.mocked(invoke).mock.calls.map(([command]) => command)).toEqual(["get_history_summary", "list_annual_category_items"]);
  });

  it("opens the selected income category, inherits the plan basis and retries a failed read in place", async () => {
    const read = vi.fn().mockImplementationOnce(() => { throw new Error("offline"); })
      .mockReturnValueOnce([{ ...planned, item_name: "工资", category: "FIXED_INCOME", flow_type: "INCOME" }])
      .mockReturnValueOnce([]);
    setup({ route: "/history/year/2026", historyMonths: [report], annualItems: read });
    fireEvent.click(await screen.findByRole("button", { name: "收入结构" }));
    fireEvent.click(screen.getByRole("button", { name: "计划占比" }));
    fireEvent.click(screen.getByRole("button", { name: "查看固定收入项目排名" }));
    expect(await screen.findByRole("alert")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    const income = within(await screen.findByRole("table", { name: "固定收入项目排名" }));
    expect(income.getByRole("button", { name: "计划金额" })).toHaveAttribute("aria-pressed", "true");
    expect(income.getByText("工资")).toBeInTheDocument();
    expect(read).toHaveBeenCalledWith("FIXED_INCOME");
    fireEvent.click(screen.getByRole("button", { name: "关闭" }));
    fireEvent.click(screen.getByRole("button", { name: "支出结构" }));
    fireEvent.click(screen.getByRole("button", { name: "查看必要支出项目排名" }));
    expect(await screen.findByText("该年度此类别下暂无项目。")).toBeInTheDocument();
    expect(read).toHaveBeenLastCalledWith("ESSENTIAL_EXPENSE");
    expect(writes()).toHaveLength(0);
  });

  it("only merges matching sources and preserves zeroes, refunds, missing values and large cent differences", () => {
    const special = { ...planned, source_plan_item_id: null, source_special_project_id: "rule-1", item_origin: "SPECIAL_PROJECT" as const };
    const ranking = buildAnnualRanking([
      { ...planned, actual_amount: "90071992547409.93" },
      { ...planned, id: "another", source_plan_item_id: "other", actual_amount: "90071992547409.92" },
      { ...special, id: "s1", actual_amount: "-4.01" },
      { ...special, id: "s2", month: "2026-03", actual_amount: "1.00" },
      { ...monthly, id: "manual", item_name: planned.item_name, actual_amount: "0.00" },
      { ...planned, id: "detached", source_plan_item_id: null, actual_amount: null },
    ], "ACTUAL", true);
    expect(ranking.rows.map((row) => row.actual)).toEqual([9007199254740993n, 9007199254740992n, 0n, -301n, null]);
    expect(ranking.rows[3].plan).toBe(16000n);
    expect(ranking.rows[2].plan).toBeNull();
    expect(buildAnnualRanking([{ ...monthly, actual_amount: "-0.01" }], "ACTUAL", true).rows[0].share).toBeNull();
  });
});

describe("monthly project share charts", () => {
  it("distinguishes an explicit zero allocation from an unplanned actual in the same report", async () => {
    const zero = {
      has_plan_baseline: true, monthly_item_id: "planned", name: "住宿", category: "ESSENTIAL_EXPENSE",
      flow_type: "EXPENSE", planned_amount: "0.00", actual_amount: "80.00", variance_amount: "80.00",
      variance_effect: "UNFAVORABLE" as const, planned_share_percent: null, actual_share_percent: "50.00",
      planned_rank: 1, actual_rank: 1,
    };
    setup({ route: "/history/2026-01", historyMonths: [{
      ...previous, planned_item_count: 1, important_variances: [zero], projects: [
        zero,
        { ...zero, name: "交通", monthly_item_id: "unplanned", has_plan_baseline: false, variance_amount: null, variance_effect: "UNKNOWN" },
      ],
    }] });
    const ranking = within(await screen.findByRole("table", { name: "项目计划与实际对照数据" }));
    const row = ranking.getByRole("row", { name: /住宿/ });
    expect(row).toHaveTextContent("¥ 0.00");
    expect(within(row).getAllByText("¥ 80.00")).toHaveLength(2);
    expect(row).not.toHaveTextContent("计划外");
    const unplanned = ranking.getByRole("row", { name: /交通/ });
    expect(within(unplanned).getByRole("cell", { name: "计划外" })).toBeInTheDocument();
    expect(within(unplanned).getByRole("cell", { name: "—" })).toBeInTheDocument();
    expect(screen.queryByText(/计划基准|仅实际/)).not.toBeInTheDocument();
    expect(screen.getByRole("region", { name: "2026-01 核心指标" })).toHaveTextContent("计划 ¥ 0.00");
    const variances = screen.getByRole("table", { name: "2026-01 重要偏差" });
    expect(variances).toHaveTextContent("住宿");
    expect(variances).not.toHaveTextContent("交通");
  });

  it("switches direction and basis, omitting missing, zero and negative amounts from the pie", async () => {
    const project = { has_plan_baseline: true, monthly_item_id: "expense", name: "房租", category: "ESSENTIAL_EXPENSE", flow_type: "EXPENSE", planned_amount: "200.00", actual_amount: "150.00", variance_amount: "-50.00", variance_effect: "FAVORABLE" as const, planned_share_percent: "100.00", actual_share_percent: "100.00", planned_rank: 1, actual_rank: 1 };
    setup({ route: "/history/2026-01", historyMonths: [{ ...previous, planned_item_count: 1, projects: [
      project,
      { ...project, monthly_item_id: "missing", name: "未录入", planned_amount: "0.00", actual_amount: null, actual_rank: null },
      { ...project, monthly_item_id: "refund", name: "退款", planned_amount: "0.00", actual_amount: "-10.00" },
      { ...project, monthly_item_id: "zero", name: "零金额", planned_amount: "0.00", actual_amount: "0.00" },
      { ...project, monthly_item_id: "income", name: "工资", category: "FIXED_INCOME", flow_type: "INCOME", planned_amount: "1000.00", actual_amount: "900.00" },
    ] }] });
    const actual = await screen.findByRole("img", { name: "2026-01支出项目实际占比饼图" });
    expect(screen.queryByRole("heading", { name: "重要偏差" })).not.toBeInTheDocument();
    expect(JSON.parse(actual.getAttribute("data-option")!).series[0].data).toEqual([{ id: "expense", name: "房租", value: 150 }]);
    fireEvent.click(within(screen.getByRole("group", { name: "项目占比口径" })).getByRole("button", { name: "计划占比" }));
    const planned = screen.getByRole("img", { name: "2026-01支出项目计划占比饼图" });
    expect(JSON.parse(planned.getAttribute("data-option")!).series[0].data[0].value).toBe(200);
    fireEvent.click(screen.getByRole("button", { name: "收入结构" }));
    expect(screen.getByRole("img", { name: "2026-01收入项目计划占比饼图" })).toBeInTheDocument();
    expect(writes()).toHaveLength(0);
  });
});
