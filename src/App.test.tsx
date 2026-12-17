import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  actualEntry, baseRate, cachedUsdRate, examplePlan, installHarness, invokeMock,
  listenMock, monthAnalytics, monthlyItem, projection, settings, type HarnessOptions,
} from "./test/appHarness";
import { App, ApplicationErrorBoundary } from "./App";
import { defaultActualEntryDate } from "./features/monthly/monthlyWorkspace";

function BrokenScreen(): never {
  throw new Error("sensitive diagnostic must not reach the UI");
}

it("replaces unexpected render failures with a path-safe recovery message", () => {
  const errorOutput = vi.spyOn(console, "error").mockImplementation(() => undefined);
  render(
    <ApplicationErrorBoundary>
      <BrokenScreen />
    </ApplicationErrorBoundary>,
  );

  expect(screen.getByRole("heading", { name: "界面资源加载失败" })).toBeInTheDocument();
  expect(screen.queryByText(/sensitive diagnostic/)).not.toBeInTheDocument();
  errorOutput.mockRestore();
});

it("defaults actual-entry dates to today when today belongs to the active month", () => {
  expect(defaultActualEntryDate("2026-08", new Date(2026, 7, 31, 23, 30))).toBe("2026-08-31");
  expect(defaultActualEntryDate("2026-07", new Date(2026, 7, 31, 23, 30))).toBe("2026-07-01");
});

describe("planning workflows", () => {
  beforeEach(() => {
    vi.unstubAllGlobals();
    invokeMock.mockReset();
    listenMock.mockReset();
    listenMock.mockResolvedValue(() => undefined);
    window.location.hash = "";
  });

  it("creates the default CNY baseline and opens the dashboard without a setup screen", async () => {
    installHarness({ settings: null });
    render(<App />);

    await screen.findByRole("heading", { name: "2026 年 8 月" });
    expect(screen.queryByText("建立你的财务基准")).not.toBeInTheDocument();
    expect(invokeMock).toHaveBeenCalledWith("get_domain_contract");
    expect(invokeMock).toHaveBeenCalledWith("ensure_default_settings");
  });

  it("reads and saves local entries offline without replaying the write on reconnect", async () => {
    installHarness();
    const user = userEvent.setup();
    render(<App />);
    await screen.findByRole("heading", { name: "2026 年 8 月" });
    const writes = () => invokeMock.mock.calls.filter(([command]) => command === "create_manual_monthly_item");
    try {
      act(() => { window.dispatchEvent(new Event("offline")); });
      await user.click(screen.getByRole("link", { name: "月度执行" }));
      await user.click(await screen.findByRole("button", { name: "添加临时类目" }));
      expect(invokeMock).toHaveBeenCalledWith("list_monthly_items", { month: "2026-08" });
      await user.type(screen.getByLabelText("类目名称"), "离线交通");
      await user.click(screen.getByRole("button", { name: "创建临时类目" }));
      expect(await screen.findByRole("dialog", { name: "离线交通" })).toBeInTheDocument();
      expect(writes()).toHaveLength(1);
    } finally {
      await act(async () => { window.dispatchEvent(new Event("online")); });
    }
    expect(writes()).toHaveLength(1);
  });

  it("keeps the unsaved amount through a background settings failure and blocks stale writes", async () => {
    const options: HarnessOptions = { monthly: { "2026-08": [monthlyItem()] } };
    installHarness(options);
    const user = userEvent.setup();
    window.location.hash = "#/monthly";
    render(<App />);
    await user.click(await screen.findByRole("button", { name: "查看 电费 详情" }));
    await user.click(await screen.findByRole("button", { name: "添加支出或退款" }));
    const editor = within(screen.getByRole("dialog", { name: "添加支出或退款" }));
    await user.type(editor.getByLabelText("原币金额"), "42");
    options.rejectCommand = { command: "ensure_default_settings", error: new Error("refresh failed") };
    const later = Date.now() + 20_000;
    const clock = vi.spyOn(Date, "now").mockReturnValue(later);
    try {
      await act(async () => { document.dispatchEvent(new Event("visibilitychange", { bubbles: true })); });
      const retry = await editor.findByRole("button", { name: "重试读取" });
      expect(editor.getByRole("button", { name: "保存条目" })).toBeDisabled();
      await user.click(editor.getByRole("button", { name: "保存条目" }));
      expect(invokeMock.mock.calls.some(([name]) => name === "create_actual_entry")).toBe(false);
      delete options.rejectCommand;
      await user.click(retry);
      await waitFor(() => expect(retry).not.toBeInTheDocument());
      expect(editor.getByLabelText("原币金额")).toHaveValue("42");
      await user.click(editor.getByRole("button", { name: "保存条目" }));
      await waitFor(() => expect(invokeMock.mock.calls.filter(([command]) => command === "create_actual_entry")).toHaveLength(1));
    } finally {
      clock.mockRestore();
    }
  });

  it("shows the required installer without opening finance or passing a URL to native code", async () => {
    installHarness();
    const original = invokeMock.getMockImplementation()!;
    invokeMock.mockImplementation((command: string, args?: Record<string, unknown>) => {
      if (command === "get_native_startup_status") return Promise.resolve({
        ready: false, required_version: "1.3.10", diagnostic_saved: false,
        diagnostic: null,
      });
      if (command === "open_required_release") return Promise.reject("unavailable");
      return original(command, args);
    });
    const user = userEvent.setup();
    render(<App />);
    await screen.findByRole("heading", { name: "请先安装 Aplena 1.3.10" });
    expect(screen.getByText(/本次未迁移账本/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "重试打开账本" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "打开 1.3.10 下载页" }));
    expect(invokeMock).toHaveBeenCalledWith("open_required_release");
    expect(await screen.findByRole("alert")).toHaveTextContent("https://github.com/Morton-Li/Aplena/releases/tag/v1.3.10");
    expect(invokeMock).not.toHaveBeenCalledWith("get_startup_status");
    expect(invokeMock).not.toHaveBeenCalledWith("ensure_default_settings");
    expect(invokeMock).not.toHaveBeenCalledWith("check_software_update", { trigger: "STARTUP" });
    await user.click(screen.getByRole("button", { name: "退出应用" }));
    expect(invokeMock).toHaveBeenCalledWith("exit_after_startup_failure");
  });

  it("keeps database startup failures visible, copies safe diagnostics and retries before enabling finance", async () => {
    installHarness();
    const original = invokeMock.getMockImplementation()!;
    invokeMock.mockImplementation((command: string, args?: Record<string, unknown>) => {
      if (command === "get_native_startup_status") return Promise.resolve({
        ready: false,
        diagnostic_saved: true,
        data_location: "/Users/local-test/Aplena-data",
        diagnostic: {
          id: "diagnostic-test-id", occurred_at: "2026-12-03T08:00:00Z",
          stage: "database_open", error_code: "DATABASE_SCHEMA_TOO_NEW", app_version: "1.2.3",
          platform: "macos", architecture: "aarch64", supported_schema: 10,
          source_error: "/Users/private/private-ledger.sqlite3",
        },
      });
      return original(command, args);
    });
    const user = userEvent.setup();
    render(<App />);
    await screen.findByRole("heading", { name: "本地账本暂时无法打开" });
    expect(invokeMock).not.toHaveBeenCalledWith("ensure_default_settings");
    expect(invokeMock).not.toHaveBeenCalledWith("get_startup_status");
    expect(screen.queryByText(/private-ledger/)).not.toBeInTheDocument();
    expect(screen.getByText("/Users/local-test/Aplena-data")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "复制数据位置" }));
    await screen.findByText("数据位置已复制。");
    expect(await navigator.clipboard.readText()).toBe("/Users/local-test/Aplena-data");
    await user.click(screen.getByText("查看诊断信息"));
    await user.click(screen.getByRole("button", { name: "复制诊断信息" }));
    await screen.findByText("诊断信息已复制。");
    expect(await navigator.clipboard.readText()).toContain("diagnostic-test-id");
    expect(await navigator.clipboard.readText()).not.toContain("private-ledger");
    expect(await navigator.clipboard.readText()).not.toContain("Aplena-data");
    await user.click(screen.getByRole("button", { name: "退出应用" }));
    expect(invokeMock).toHaveBeenCalledWith("exit_after_startup_failure");
    await user.click(screen.getByRole("button", { name: "重试打开账本" }));
    await screen.findByRole("heading", { name: "2026 年 8 月" });
    expect(invokeMock).toHaveBeenCalledWith("retry_native_startup");
    expect(invokeMock).toHaveBeenCalledWith("ensure_default_settings");
  });

  it("updates official exchange rates once during startup when enabled", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response([
      "KEY,FREQ,CURRENCY,CURRENCY_DENOM,EXR_TYPE,EXR_SUFFIX,TIME_PERIOD,OBS_VALUE",
      "EXR.D.CNY.EUR.SP00.A,D,CNY,EUR,SP00,A,2026-08-28,7.8251",
      "EXR.D.USD.EUR.SP00.A,D,USD,EUR,SP00,A,2026-08-28,1.1643",
      "EXR.D.HKD.EUR.SP00.A,D,HKD,EUR,SP00,A,2026-08-28,9.1000",
      "EXR.D.JPY.EUR.SP00.A,D,JPY,EUR,SP00,A,2026-08-28,172.0000",
      "EXR.D.GBP.EUR.SP00.A,D,GBP,EUR,SP00,A,2026-08-28,0.8600",
    ].join("\n"), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    installHarness({ settings: { ...settings, auto_update_exchange_rates: true } });
    render(<App />);

    await screen.findByRole("heading", { name: "2026 年 8 月" });
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("import_reference_rates", expect.anything()));
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("does not block the application when an automatic startup update fails", async () => {
    const fetchMock = vi.fn().mockRejectedValue(new Error("offline"));
    vi.stubGlobal("fetch", fetchMock);
    installHarness({ settings: { ...settings, auto_update_exchange_rates: true } });
    render(<App />);

    expect(await screen.findByRole("heading", { name: "2026 年 8 月" })).toBeInTheDocument();
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole("heading", { name: "本地财务服务暂不可用" })).not.toBeInTheDocument();
  });

  it("updates saved and rule currencies from the latest ECB observation date", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response([
      "KEY,FREQ,CURRENCY,CURRENCY_DENOM,EXR_TYPE,EXR_SUFFIX,TIME_PERIOD,OBS_VALUE",
      "EXR.D.USD.EUR.SP00.A,D,USD,EUR,SP00,A,2026-08-28,1.1643",
      "EXR.D.CNY.EUR.SP00.A,D,CNY,EUR,SP00,A,2026-08-28,7.8251",
      "EXR.D.EUR.EUR.SP00.A,D,EUR,EUR,SP00,A,2026-08-28,1",
    ].join("\n"), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    installHarness({
      rates: [baseRate, cachedUsdRate],
      plans: [{ ...examplePlan, currency: "EUR" }],
    });
    const user = userEvent.setup();
    window.location.hash = "#/settings";
    render(<App />);

    await user.click(await screen.findByRole("button", { name: "更新官方汇率" }));
    expect(await screen.findByText(/已更新 2 个币种的欧洲央行每日参考汇率.*参考日期 2026-08-28.*既有费用的汇率快照未作修改/)).toBeInTheDocument();
    expect(invokeMock).toHaveBeenCalledWith("import_reference_rates", {
      input: expect.objectContaining({ currencies: ["USD", "EUR"] }),
    });
  });

  it("imports every supported foreign currency on a fresh database", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response([
      "KEY,FREQ,CURRENCY,CURRENCY_DENOM,EXR_TYPE,EXR_SUFFIX,TIME_PERIOD,OBS_VALUE",
      "EXR.D.CNY.EUR.SP00.A,D,CNY,EUR,SP00,A,2026-08-28,7.8251",
      "EXR.D.USD.EUR.SP00.A,D,USD,EUR,SP00,A,2026-08-28,1.1643",
      "EXR.D.HKD.EUR.SP00.A,D,HKD,EUR,SP00,A,2026-08-28,9.1000",
      "EXR.D.JPY.EUR.SP00.A,D,JPY,EUR,SP00,A,2026-08-28,172.0000",
      "EXR.D.GBP.EUR.SP00.A,D,GBP,EUR,SP00,A,2026-08-28,0.8600",
    ].join("\n"), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    installHarness({ rates: [baseRate], plans: [] });
    const user = userEvent.setup();
    window.location.hash = "#/settings";
    render(<App />);

    await user.click(await screen.findByRole("button", { name: "更新官方汇率" }));
    expect(await screen.findByText(/已更新 5 个币种.*参考日期 2026-08-28/)).toBeInTheDocument();
    expect(invokeMock).toHaveBeenCalledWith("import_reference_rates", {
      input: expect.objectContaining({ currencies: ["USD", "EUR", "HKD", "JPY", "GBP"] }),
    });
    for (const currency of ["USD", "EUR", "HKD", "JPY", "GBP"]) {
      expect(screen.getByText(currency)).toBeInTheDocument();
    }
  });

  it("derives the next-month budget projection and expense mix from recurring rules", async () => {
    installHarness({ plans: [examplePlan] });
    const user = userEvent.setup();
    window.location.hash = "#/goals";
    render(<App />);

    await screen.findByRole("heading", { name: "配置预算" });
    await screen.findByText("2026-09", { selector: ".goal-month-badge strong" });
    expect(screen.getByRole("heading", { name: "配置预算" }).parentElement).toHaveTextContent("2026 年 9 月");
    expect(screen.getByRole("heading", { name: "下月预算概览" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "支出类型占比" })).toBeInTheDocument();
    expect(screen.queryByLabelText("下月目标储蓄率")).not.toBeInTheDocument();
    expect(screen.queryByText("剩余能力")).not.toBeInTheDocument();
    const rulesTable = screen.getByRole("table", { name: "周期规则" });
    const ruleRow = within(rulesTable).getByRole("row", { name: /年度保险/ });
    expect(ruleRow).toHaveTextContent("¥ 1,200.00");
    expect(ruleRow).toHaveTextContent("12 个月");
    expect(ruleRow).toHaveTextContent("按支付月份确认");
    expect(ruleRow).toHaveTextContent("2026-08-31");
    expect(ruleRow).toHaveTextContent("长期有效");
    expect(within(ruleRow).getByRole("button", { name: "编辑" })).toBeInTheDocument();
    expect(within(ruleRow).getByRole("button", { name: "删除" })).toBeInTheDocument();
    expect(within(ruleRow).queryByRole("button", { name: "停止" })).not.toBeInTheDocument();
    const projectionChart = screen.getByRole("img", { name: "2026-09预计收入、支出与储蓄柱状图" });
    const projectionOption = JSON.parse(projectionChart.dataset.chartOption ?? "{}") as {
      series: Array<{ data: number[] }>;
    };
    expect(projectionOption.series[0].data).toEqual([33000, 11000, 22000]);
    const categoryChart = screen.getByRole("img", { name: "2026-09支出类型金额占比饼图" });
    const categoryOption = JSON.parse(categoryChart.dataset.chartOption ?? "{}") as {
      series: Array<{ data: Array<{ name: string; value: number }> }>;
    };
    expect(categoryOption.series[0].data.map(({ name, value }) => [name, value])).toEqual([
      ["必要支出", 6000],
      ["固定承诺", 3000],
      ["自主预算", 2000],
    ]);
    const overviewCard = screen.getByRole("heading", { name: "下月预算概览" }).closest("section");
    expect(overviewCard).not.toBeNull();
    await user.click(within(overviewCard!).getByRole("button", { name: "查看精确数据" }));
    expect(within(overviewCard!).getByRole("table", { name: "2026-09预算测算明细" })).toBeInTheDocument();
    expect(invokeMock).not.toHaveBeenCalledWith("get_next_month_goal");
    expect(invokeMock).not.toHaveBeenCalledWith("save_next_month_goal", expect.anything());
  });

  it("creates an AMORTIZED plan with one save and no preview command", async () => {
    installHarness();
    const user = userEvent.setup();
    window.location.hash = "#/goals";
    render(<App />);
    await user.click(await screen.findByRole("button", { name: "新建周期规则" }));
    await user.type(screen.getByLabelText("项目名称"), "云服务器");
    await user.type(screen.getByLabelText("计划金额"), "1200");
    expect(screen.queryByRole("button", { name: /预览|确认保存/ })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "保存" }));
    expect(await screen.findByText(/周期规则已保存/)).toBeInTheDocument();
    expect(invokeMock).not.toHaveBeenCalledWith("preview_plan_item", expect.anything());
    expect(invokeMock).toHaveBeenCalledWith(
      "create_plan_item",
      expect.objectContaining({
        input: expect.objectContaining({ recognitionMode: "AMORTIZED" }),
      }),
    );
  });

  it("hides confirmation mode for a one-month period and restores it for longer periods", async () => {
    installHarness();
    const user = userEvent.setup();
    window.location.hash = "#/goals";
    render(<App />);
    await user.click(await screen.findByRole("button", { name: "新建周期规则" }));

    const period = screen.getByLabelText("周期（月）");
    expect(period).toHaveValue(1);
    expect(screen.queryByRole("group", { name: "月度计划计入方式" })).not.toBeInTheDocument();

    await user.clear(period);
    await user.type(period, "12");
    expect(screen.getByRole("group", { name: "月度计划计入方式" })).toBeInTheDocument();
    await user.click(screen.getByRole("radio", { name: /按支付月份确认/ }));

    await user.clear(period);
    await user.type(period, "1");
    expect(screen.queryByRole("group", { name: "月度计划计入方式" })).not.toBeInTheDocument();

    await user.clear(period);
    await user.type(period, "12");
    expect(screen.getByRole("radio", { name: /按支付月份确认/ })).toBeChecked();
  });

  it("saves changes to the existing recurring rule directly", async () => {
    installHarness({ plans: [examplePlan] });
    const user = userEvent.setup();
    window.location.hash = "#/goals";
    render(<App />);

    const rulesTable = await screen.findByRole("table", { name: "周期规则" });
    await user.click(within(rulesTable).getByRole("button", { name: "编辑" }));
    const amount = screen.getByLabelText("计划金额");
    await user.clear(amount);
    await user.type(amount, "2400");
    await user.click(screen.getByRole("button", { name: "保存" }));
    expect(await screen.findByText(/周期规则已保存/)).toBeInTheDocument();
    expect(invokeMock).toHaveBeenCalledWith(
      "update_plan_item",
      expect.objectContaining({
        input: expect.objectContaining({
          id: examplePlan.id,
          plannedAmount: "2400",
        }),
      }),
    );
  });

  it("explains PAYMENT mode and saves the selected period directly", async () => {
    installHarness();
    const user = userEvent.setup();
    window.location.hash = "#/goals";
    render(<App />);
    await user.click(await screen.findByRole("button", { name: "新建周期规则" }));
    await user.type(screen.getByLabelText("项目名称"), "年度保险");
    await user.type(screen.getByLabelText("计划金额"), "1200");
    await user.clear(screen.getByLabelText("周期（月）"));
    await user.type(screen.getByLabelText("周期（月）"), "12");
    await user.click(screen.getByRole("radio", { name: /按支付月份确认/ }));
    expect(screen.getByText("只在以开始日期为锚点的支付月计入完整金额。")).toBeInTheDocument();
    expect(screen.getByText("无论哪种模式，下月预算概览都按月均等价金额计算。")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "保存" }));
    expect(await screen.findByText(/周期规则已保存/)).toBeInTheDocument();
    expect(invokeMock).toHaveBeenCalledWith("create_plan_item", {
      input: expect.objectContaining({ recognitionMode: "PAYMENT", periodMonths: 12 }),
    });
  });

  it("keeps the detail drawer open and saves a refund expression with the default date", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    installHarness({
      plans: [examplePlan],
      startupCreated: 2,
      monthly: {
        "2026-08": [
          monthlyItem(),
        ],
      },
    });
    const user = userEvent.setup();
    window.location.hash = "#/monthly";
    render(<App />);

    expect(await screen.findByText(/当前月已自动检查：新增 2 项/)).toBeInTheDocument();
    await user.click(await screen.findByRole("button", { name: "查看 电费 详情" }));
    expect(await screen.findByRole("dialog", { name: "电费" })).toBeInTheDocument();
    expect(await screen.findByText("还没有实际条目")).toBeInTheDocument();
    expect(screen.getAllByText("¥ 300.00").length).toBeGreaterThan(0);
    await user.click(screen.getByRole("button", { name: "添加支出或退款" }));
    expect(screen.getByRole("dialog", { name: "电费" })).toBeInTheDocument();
    expect(screen.getByRole("dialog", { name: "添加支出或退款" })).toBeInTheDocument();
    const expectedDate = defaultActualEntryDate("2026-08");
    expect(screen.getByLabelText("日期")).toHaveValue(expectedDate);
    expect(screen.queryByText("本次换算基准")).not.toBeInTheDocument();
    const amountInput = screen.getByLabelText("原币金额");
    expect(amountInput).toHaveFocus();
    await user.type(amountInput, "120.25+30*2");
    expect(screen.getByText("计算结果：¥ 180.25；保存时仅记录结果。")).toBeInTheDocument();
    await user.click(screen.getByLabelText("类型"));
    await user.click(screen.getByRole("option", { name: "退款" }));
    await user.click(screen.getByRole("button", { name: "保存条目" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "添加支出或退款" })).not.toBeInTheDocument());
    expect(screen.getByRole("dialog", { name: "电费" })).toBeInTheDocument();
    expect(invokeMock.mock.calls.filter(([command]) => command === "create_actual_entry")).toEqual([
      ["create_actual_entry", { input: expect.objectContaining({ amount: "180.25", effect: "DECREASE", occurredOn: expectedDate }) }],
    ]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("saves the confirmed reference rate without silently fetching a second quote", async () => {
    const fetchMock = vi.fn().mockImplementation(() => Promise.resolve(new Response([
      "KEY,FREQ,CURRENCY,CURRENCY_DENOM,EXR_TYPE,EXR_SUFFIX,TIME_PERIOD,OBS_VALUE",
      "EXR.D.USD.EUR.SP00.A,D,USD,EUR,SP00,A,2026-08-28,1.1643",
      "EXR.D.CNY.EUR.SP00.A,D,CNY,EUR,SP00,A,2026-08-28,7.8251",
    ].join("\n"), { status: 200 })));
    vi.stubGlobal("fetch", fetchMock);
    installHarness({
      rates: [baseRate, cachedUsdRate],
      monthly: { "2026-08": [monthlyItem()] },
    });
    const user = userEvent.setup();
    window.location.hash = "#/monthly";
    render(<App />);

    await user.click(await screen.findByRole("button", { name: "查看 电费 详情" }));
    await user.click(await screen.findByRole("button", { name: "添加支出或退款" }));
    await user.click(screen.getByLabelText("实际条目币种"));
    await user.click(screen.getByRole("option", { name: /USD/ }));
    expect(await screen.findByText("1 USD = 6.72086232 CNY")).toBeInTheDocument();
    expect(await screen.findByText(/欧洲央行每日参考汇率 · 2026-08-28(?: · 数据日期较早)? · 保存后固定/)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("原币金额"), { target: { value: "100.00" } });
    await user.click(screen.getByRole("button", { name: "保存条目" }));

    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("create_actual_entry", {
      input: expect.objectContaining({
        amount: "100.00",
        currency: "USD",
        exchangeRate: "6.72086232",
        exchangeRateSource: "ECB_REFERENCE",
        exchangeRateObservedOn: "2026-08-28",
      }),
    }));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(invokeMock.mock.calls.some(([command]) => command === "import_reference_rates")).toBe(false);
  });

  it("keeps the dated cached rate as a visible fallback when ECB is unavailable", async () => {
    const fetchMock = vi.fn().mockRejectedValue(new Error("offline"));
    vi.stubGlobal("fetch", fetchMock);
    installHarness({
      rates: [baseRate, cachedUsdRate],
      monthly: { "2026-08": [monthlyItem()] },
    });
    const user = userEvent.setup();
    window.location.hash = "#/monthly";
    render(<App />);

    await user.click(await screen.findByRole("button", { name: "查看 电费 详情" }));
    await user.click(await screen.findByRole("button", { name: "添加支出或退款" }));
    await user.click(screen.getByLabelText("实际条目币种"));
    await user.click(screen.getByRole("option", { name: /USD/ }));
    expect(await screen.findByText("1 USD = 7.10 CNY")).toBeInTheDocument();
    expect(await screen.findByText(/备用手动汇率 · 2026-08-01 · 保存后固定/)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("原币金额"), { target: { value: "25.00" } });
    await user.click(screen.getByRole("button", { name: "保存条目" }));

    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("create_actual_entry", {
      input: expect.objectContaining({
        amount: "25.00",
        currency: "USD",
        exchangeRate: "7.10000000",
        exchangeRateSource: "MANUAL",
        exchangeRateObservedOn: "2026-08-01",
      }),
    }));
  });

  it("creates a temporary category without synthesizing an actual entry", async () => {
    installHarness({ plans: [], monthly: { "2026-08": [] } });
    const user = userEvent.setup();
    window.location.hash = "#/monthly";
    render(<App />);

    await user.click(await screen.findByRole("button", { name: "添加临时类目" }));
    await user.type(screen.getByLabelText("类目名称"), "本月房租");
    await user.click(screen.getByRole("button", { name: "创建临时类目" }));

    await waitFor(() => {
      expect(invokeMock).toHaveBeenCalledWith("create_manual_monthly_item", {
        input: {
          name: "本月房租",
          month: "2026-08",
          category: "ESSENTIAL_EXPENSE",
        },
      });
    });
    expect(await screen.findByRole("dialog", { name: "本月房租" })).toBeInTheDocument();
    expect(invokeMock.mock.calls.some(([command]) => command === "create_actual_entry")).toBe(false);
  });

  it("deletes a temporary category only after explicit confirmation", async () => {
    const temporary = monthlyItem({
      source_plan_item_id: null,
      item_name: "临时维修",
      item_origin: "MANUAL",
      item_source: "ACTUAL_ONLY",
      planned_amount: "0.00",
      actual_entry_count: 1,
    });
    installHarness({ monthly: { "2026-08": [temporary] }, actualEntries: { [temporary.id]: [actualEntry()] } });
    const user = userEvent.setup();
    window.location.hash = "#/monthly";
    render(<App />);

    await user.click(await screen.findByRole("button", { name: "查看 临时维修 详情" }));
    await user.click(screen.getByRole("button", { name: "删除临时类目" }));
    expect(screen.getByRole("dialog", { name: "临时维修" })).toBeInTheDocument();
    expect(screen.getByRole("dialog", { name: "确认删除“临时维修”？" })).toHaveTextContent("1 条实际记录");
    await user.click(screen.getByRole("button", { name: "取消" }));
    expect(invokeMock.mock.calls.some(([command]) => command === "delete_manual_monthly_item")).toBe(false);
    await user.click(screen.getByRole("button", { name: "删除临时类目" }));
    await user.click(screen.getByRole("button", { name: "确认删除临时类目" }));
    expect(invokeMock).toHaveBeenCalledWith("delete_manual_monthly_item", { input: { id: temporary.id } });
  });

  it("adds refunds to an existing manual expense even when an income rule exists", async () => {
    const manualExpense = monthlyItem({
      source_plan_item_id: null,
      item_name: "临时维修",
      item_origin: "MANUAL",
      item_source: "ACTUAL_ONLY",
      planned_amount: "0.00",
    });
    installHarness({
      plans: [{ ...examplePlan, category: "FIXED_INCOME", flow_type: "INCOME" }],
      monthly: { "2026-08": [manualExpense] },
      actualEntries: { [manualExpense.id]: [actualEntry()] },
    });
    const user = userEvent.setup();
    window.location.hash = "#/monthly";
    render(<App />);

    await user.click(await screen.findByRole("button", { name: "查看 临时维修 详情" }));
    await user.click(await screen.findByRole("button", { name: "添加支出或退款" }));
    await user.click(screen.getByLabelText("类型"));
    expect(screen.getByRole("option", { name: "退款" })).toBeInTheDocument();
    expect(screen.queryByRole("option", { name: "冲减" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("option", { name: "退款" }));
    const refundAmount = screen.getByLabelText("原币金额");
    fireEvent.change(refundAmount, { target: { value: "20.00" } });
    expect(refundAmount).toHaveValue("20.00");
    const save = screen.getByRole("button", { name: "保存条目" });
    expect(save).toBeEnabled();
    await user.click(save);

    expect(invokeMock).toHaveBeenCalledWith("create_actual_entry", {
      input: expect.objectContaining({
        monthlyItemId: manualExpense.id,
        effect: "DECREASE",
        amount: "20.00",
      }),
    });
  });

  it("uses an existing manual income flow and edits its amount and note without a plan", async () => {
    const manualIncome = monthlyItem({
      source_plan_item_id: null,
      item_name: "临时收入",
      category: "VARIABLE_INCOME",
      flow_type: "INCOME",
      item_origin: "MANUAL",
      item_source: "ACTUAL_ONLY",
      planned_amount: "0.00",
      actual_amount: "120.00",
      actual_entry_count: 1,
    });
    const incomeEntry = actualEntry({ monthly_item_id: manualIncome.id });
    installHarness({
      plans: [],
      monthly: { "2026-08": [manualIncome] },
      actualEntries: { [manualIncome.id]: [incomeEntry] },
    });
    const user = userEvent.setup();
    window.location.hash = "#/monthly";
    render(<App />);

    await user.click(await screen.findByRole("button", { name: "查看 临时收入 详情" }));
    await user.click((await screen.findAllByRole("button", { name: "编辑" }))[0]);
    await user.click(screen.getByLabelText("类型"));
    expect(screen.getByRole("option", { name: "冲减" })).toBeInTheDocument();
    await user.click(screen.getByRole("option", { name: "冲减" }));
    const editedAmount = screen.getByLabelText("原币金额");
    fireEvent.change(editedAmount, { target: { value: "135.50" } });
    expect(editedAmount).toHaveValue("135.50");
    const editedNote = screen.getByLabelText("备注（可选）");
    fireEvent.change(editedNote, { target: { value: "核对后调整" } });
    expect(editedNote).toHaveValue("核对后调整");
    expect(screen.getByRole("button", { name: "保存条目" })).toBeEnabled();
    await user.click(screen.getByRole("button", { name: "保存条目" }));

    expect(invokeMock).toHaveBeenCalledWith("update_actual_entry", {
      input: expect.objectContaining({
        id: incomeEntry.id,
        amount: "135.50",
        note: "核对后调整",
        exchangeRate: "1.00000000",
      }),
    });
  });

  it("shows supported foreign currencies on a fresh database and resolves the selected rate", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response([
      "KEY,FREQ,CURRENCY,CURRENCY_DENOM,EXR_TYPE,EXR_SUFFIX,TIME_PERIOD,OBS_VALUE",
      "EXR.D.USD.EUR.SP00.A,D,USD,EUR,SP00,A,2026-08-28,1.1643",
      "EXR.D.CNY.EUR.SP00.A,D,CNY,EUR,SP00,A,2026-08-28,7.8251",
    ].join("\n"), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    installHarness({ rates: [baseRate], monthly: { "2026-08": [monthlyItem()] } });
    const user = userEvent.setup();
    window.location.hash = "#/monthly";
    render(<App />);

    await user.click(await screen.findByRole("button", { name: "查看 电费 详情" }));
    await user.click(await screen.findByRole("button", { name: "添加支出或退款" }));
    await user.click(screen.getByLabelText("实际条目币种"));
    await user.click(screen.getByRole("option", { name: /USD/ }));
    expect(await screen.findByText(/1 USD = 6\.72086232 CNY/)).toBeInTheDocument();
  });

  it("confirms actual-entry deletion in-app and keeps cancel and Escape non-destructive", async () => {
    const item = monthlyItem({ actual_amount: "120.00", actual_entry_count: 1 });
    const entry = actualEntry({ monthly_item_id: item.id });
    installHarness({
      monthly: { "2026-08": [item] },
      actualEntries: { [item.id]: [entry] },
    });
    const user = userEvent.setup();
    window.location.hash = "#/monthly";
    render(<App />);

    await user.click(await screen.findByRole("button", { name: "查看 电费 详情" }));
    await user.click((await screen.findAllByRole("button", { name: "删除" }))[0]);
    expect(await screen.findByRole("dialog", { name: "确认删除这条记录？" })).toHaveTextContent("2026-08-10");
    expect(screen.getByRole("dialog", { name: "电费" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "取消" }));
    expect(invokeMock.mock.calls.some(([command]) => command === "delete_actual_entry")).toBe(false);

    await user.click(screen.getByRole("button", { name: "删除" }));
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog", { name: "确认删除这条记录？" })).not.toBeInTheDocument();
    expect(invokeMock.mock.calls.some(([command]) => command === "delete_actual_entry")).toBe(false);

    await user.click(screen.getByRole("button", { name: "删除" }));
    const confirmDelete = screen.getByRole("button", { name: "确认删除" });
    confirmDelete.focus();
    await user.keyboard("{Enter}");
    await waitFor(() => expect(invokeMock.mock.calls.filter(([command]) => command === "delete_actual_entry")).toHaveLength(1));
    expect(await screen.findByText("还没有实际条目")).toBeInTheDocument();
  });

  it("keeps monthly execution fixed to the current natural month", async () => {
    installHarness({
      settings,
      monthly: { "2026-08": [monthlyItem()] },
    });
    window.location.hash = "#/monthly";
    render(<App />);
    expect(await screen.findByRole("heading", { name: "2026 年 8 月" })).toBeInTheDocument();
    expect(screen.queryByLabelText("查看月份")).not.toBeInTheDocument();
    expect(invokeMock).toHaveBeenCalledWith("list_monthly_items", { month: "2026-08" });
    expect(invokeMock.mock.calls.some(([command, args]) => command === "list_monthly_items" && (args as { month?: string })?.month === "2026-01")).toBe(false);
  });

  it.each([
    ["#/plans", "#/goals", "配置预算"],
    ["#/analysis", "#/history/2026-08", "月度执行结果"],
  ])("redirects %s to %s", async (legacy, target, heading) => {
    installHarness();
    window.location.hash = legacy;
    render(<App />);
    expect(await screen.findByRole("heading", { name: heading })).toBeInTheDocument();
    expect(window.location.hash).toBe(target);
  });

  it("searches monthly projects and opens an accessible lazy detail drawer", async () => {
    installHarness({
      monthly: {
        "2026-08": [
          monthlyItem(),
          monthlyItem({
            id: "00000000-0000-0000-0000-000000000202",
            item_name: "餐饮",
            note: "工作餐",
            actual_amount: "240.00",
            actual_entry_count: 2,
            variance_amount: "-60.00",
            completion_rate_percent: "80.00",
            variance_effect: "FAVORABLE",
          }),
          monthlyItem({
            id: "00000000-0000-0000-0000-000000000203",
            item_name: "房租",
            actual_amount: "300.00",
            actual_entry_count: 1,
            variance_amount: "0.00",
            completion_rate_percent: "100.00",
            variance_effect: "ON_PLAN",
          }),
        ],
      },
    });
    const user = userEvent.setup();
    window.location.hash = "#/monthly";
    render(<App />);

    const search = await screen.findByLabelText("搜索项目、分类或备注");
    await user.type(search, "工作餐");
    expect(screen.getByRole("button", { name: "查看 餐饮 详情" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "查看 电费 详情" })).not.toBeInTheDocument();

    await user.clear(search);
    await user.click(screen.getByRole("button", { name: "查看 电费 详情" }));
    const drawer = await screen.findByRole("dialog", { name: "电费" });
    expect(invokeMock).toHaveBeenCalledWith("list_actual_entries", {
      monthlyItemId: "00000000-0000-0000-0000-000000000201",
    });
    await waitFor(() => expect(screen.getByRole("button", { name: "关闭项目详情" })).toHaveFocus());
    await user.keyboard("{Escape}");
    expect(drawer).not.toBeInTheDocument();
    expect(search).toHaveValue("");
  });

  it("displays stable Rust structured errors instead of raw transport details", async () => {
    installHarness({
      rejectCommand: {
        command: "ensure_default_settings",
        error: {
          error_code: "BASE_CURRENCY_LOCKED",
          message_key: "error.base_currency_locked",
        },
      },
    });
    render(<App />);
    expect((await screen.findAllByText("已有月度数据、专项预算或借贷，本位币已锁定。")).length).toBeGreaterThan(0);
  });

});

describe("dashboard and budget projection analytics", () => {
  beforeEach(() => {
    invokeMock.mockReset();
    window.location.hash = "";
  });

  it("keeps partial actual chart values available without a dashboard completeness metric", async () => {
    installHarness({ plans: [examplePlan] });
    render(<App />);

    expect(await screen.findByRole("heading", { name: "2026 年 8 月" })).toBeInTheDocument();
    expect(screen.queryByText("66.67%")).not.toBeInTheDocument();
    expect(screen.getAllByText("当前实际").length).toBeGreaterThan(0);
    expect(
      screen.getByRole("img", {
        name: "2026-08收入、支出与净结余计划实际分组柱状图",
      }),
    ).toBeInTheDocument();
    const comparisonTable = screen.getByRole("table", { name: "本月计划执行表" });
    expect(within(comparisonTable).getByText("¥ 28,700.00")).toBeInTheDocument();
    expect(within(comparisonTable).getByText("¥ 8,427.00")).toBeInTheDocument();
    expect(screen.getAllByText("需关注").length).toBeGreaterThan(0);
    expect(screen.queryByText("¥ 13,000.00")).not.toBeInTheDocument();
  });

  it("plots missing bars as zero while completed trend months use zero and the current month stays disconnected", async () => {
    installHarness({
      analytics: monthAnalytics({
        income: {
          planned: "30000.00",
          actual_to_date: null,
          variance: null,
          completion_percent: null,
          variance_effect: "UNKNOWN",
        },
      }),
      history: [
        monthAnalytics({
          month: "2026-06",
        }),
        monthAnalytics({
          month: "2026-07",
          income: {
            planned: "30000.00",
            actual_to_date: null,
            variance: null,
            completion_percent: null,
            variance_effect: "UNKNOWN",
          },
          expense: {
            planned: "10000.00",
            actual_to_date: null,
            variance: null,
            completion_percent: null,
            variance_effect: "UNKNOWN",
          },
          net_balance: {
            planned: "20000.00",
            actual_to_date: null,
            variance: null,
            completion_percent: null,
            variance_effect: "UNKNOWN",
          },
          planned_savings_rate_percent: null,
          actual_savings_rate_percent: null,
        }),
        monthAnalytics({
          month: "2026-08",
          income: {
            planned: "30000.00",
            actual_to_date: null,
            variance: null,
            completion_percent: null,
            variance_effect: "UNKNOWN",
          },
          expense: {
            planned: "10000.00",
            actual_to_date: null,
            variance: null,
            completion_percent: null,
            variance_effect: "UNKNOWN",
          },
          net_balance: {
            planned: "20000.00",
            actual_to_date: null,
            variance: null,
            completion_percent: null,
            variance_effect: "UNKNOWN",
          },
          planned_savings_rate_percent: null,
          actual_savings_rate_percent: null,
        }),
      ],
    });
    render(<App />);

    const chart = await screen.findByRole("img", {
      name: "2026-08收入、支出与净结余计划实际分组柱状图",
    });
    const option = JSON.parse(chart.dataset.chartOption ?? "{}") as {
      series: Array<{ name: string; data: number[] }>;
    };
    expect(option.series.find((series) => series.name === "实际")?.data).toEqual([0, 8427, 20273]);
    const categoryChart = screen.getByRole("img", {
      name: "2026-08支出分类计划与实际横向条形图",
    });
    const categoryOption = JSON.parse(categoryChart.dataset.chartOption ?? "{}") as {
      series: Array<{ name: string; data: number[] }>;
    };
    expect(categoryOption.series.find((series) => series.name === "实际")?.data).toEqual([6427, 2000, 0]);
    const trendChart = screen.getByRole("img", {
      name: "近八个月实际收入、支出与净结余趋势图",
    });
    const trendOption = JSON.parse(trendChart.dataset.chartOption ?? "{}") as {
      series: Array<{ name: string; data: Array<number | null> }>;
    };
    expect(trendOption.series.find((series) => series.name === "收入")?.data).toEqual([28700, 0, null]);
    expect(trendOption.series.find((series) => series.name === "支出")?.data).toEqual([8427, 0, null]);
    expect(trendOption.series.find((series) => series.name === "净结余")?.data).toEqual([20273, 0, null]);
    const savingsChart = screen.getByRole("img", {
      name: "近八个月计划储蓄率与实际储蓄率趋势图",
    });
    const savingsOption = JSON.parse(savingsChart.dataset.chartOption ?? "{}") as {
      series: Array<{ name: string; data: Array<number | null> }>;
    };
    expect(savingsOption.series.find((series) => series.name === "计划储蓄率")?.data).toEqual([69, 0, null]);
    expect(savingsOption.series.find((series) => series.name === "实际储蓄率")?.data).toEqual([70.64, 0, null]);
    expect(screen.getByText("灰蓝代表计划，蓝色代表当前实际；没有实际数据的指标按 0 绘制。")).toBeInTheDocument();
  });

  it("opens both trend tables newest first and keeps the charts chronological", async () => {
    const months = ["2025-12", "2026-01", "2026-02", "2026-03", "2026-04", "2026-05", "2026-06", "2026-07", "2026-08"];
    installHarness({ history: months.map((month) => monthAnalytics({ month })) });
    render(<App />);
    for (const name of ["收入、支出与净结余", "计划与实际储蓄率趋势"]) {
      const heading = await screen.findByRole("heading", { name });
      const card = within(heading.closest("section")!);
      const chart = await card.findByRole("img");
      const option = JSON.parse(chart.dataset.chartOption ?? "{}");
      expect(option.xAxis.data).toEqual(months.slice(-8).map((month) => month.slice(2)));
      fireEvent.click(card.getByRole("button", { name: "查看精确数据" }));
      const rows = within(card.getByRole("table")).getAllByRole("link");
      expect(rows.map((link) => link.textContent)).toEqual(months.slice(-8).reverse());
      expect(rows[0]).toHaveAttribute("href", "#/history/2026-08");
    }
  });

  it("omits the variance section when there are no income shortfalls or overruns", async () => {
    installHarness({
      analytics: monthAnalytics({
        important_variances: [
          monthAnalytics().projects[1],
          { ...monthAnalytics().projects[0], actual_amount: "31000.00", variance_amount: "1000.00", variance_effect: "FAVORABLE" },
        ],
      }),
    });
    render(<App />);

    await screen.findByRole("table", { name: "本月计划执行表" });
    expect(screen.queryByRole("heading", { name: "收入缺口与超支明细" })).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "进入月度执行" })).not.toBeInTheDocument();
  });

  it("lists only adverse comparisons with the amounts and no status column", async () => {
    const [salary, rent, electricity] = monthAnalytics().projects;
    installHarness({ analytics: monthAnalytics({
      important_variances: [
        { ...rent, actual_amount: "5000.00", variance_amount: "-1000.00", variance_effect: "FAVORABLE" },
        salary, electricity,
      ],
    }) });
    render(<App />);
    const table = within(await screen.findByRole("table", { name: "收入缺口与超支明细" }));
    expect(table.getAllByRole("columnheader").map((header) => header.textContent)).toEqual(["项目", "分类", "计划", "实际", "差额"]);
    expect(table.getAllByRole("rowheader").map((row) => row.textContent)).toEqual(["工资", "电费"]);
    expect(table.getByRole("row", { name: /电费/ })).toHaveTextContent("127.00");
    expect(screen.queryByRole("button", { name: /查看.*项偏差/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "录入本月实际" })).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "进入月度执行" })).toHaveAttribute("href", "#/monthly");
  });

  it("uses a truthful empty report state instead of zero cards and N/A charts", async () => {
    const emptyComparison = {
      planned: "0.00",
      actual_to_date: null,
      variance: null,
      completion_percent: null,
      variance_effect: "UNKNOWN" as const,
    };
    installHarness({
      analytics: monthAnalytics({
        total_item_count: 0,
        planned_item_count: 0,
        income: emptyComparison,
        expense: emptyComparison,
        net_balance: emptyComparison,
        planned_savings_rate_percent: null,
        actual_savings_rate_percent: null,
        savings_rate_percentage_point_variance: null,
        savings_rate_plan_completion_percent: null,
        important_variances: [],
      }),
      projection: {
        ...projection,
        stable_income: "0.00",
        fixed_commitment_ratio_percent: null,
        stable_income_coverage_ratio: null,
      },
    });
    render(<App />);

    expect(await screen.findByRole("heading", { name: "从本月第一项收入或支出开始" })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "录入本月实际" })).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "配置下月预算（可选）" })).toHaveAttribute("href", "#/goals");
    expect(screen.queryByText("N/A")).not.toBeInTheDocument();
    expect(screen.queryByRole("img")).not.toBeInTheDocument();
  });

  it("shows each annual result's completion against the annual plan", async () => {
    installHarness({ history: [monthAnalytics()] });
    window.location.hash = "#/history/year/2026";
    render(<App />);

    const table = await screen.findByRole("table", { name: "2026 年度执行结果" });
    expect(within(table).getByRole("columnheader", { name: "达成率" })).toBeInTheDocument();
    const results = within(table).getAllByRole("row").slice(1);
    expect(results.map((row) => row.lastElementChild?.textContent)).toEqual(["95.67%", "90.61%", "97.94%", "102.37%"]);
  });

  it("shows planned and actual project rankings together without a ranking mode switch", async () => {
    installHarness({ plans: [examplePlan] });
    const user = userEvent.setup();
    render(<App />);
    await user.click(await screen.findByRole("link", { name: "历史报表" }));
    await user.click(await screen.findByText("2026 年 8 月"));

    expect(await screen.findByRole("heading", { name: "月度执行结果" })).toBeInTheDocument();
    expect(screen.getByText("3 个类目")).toBeInTheDocument();
    expect(screen.getAllByText("固定承诺支出").length).toBeGreaterThan(0);
    expect(screen.getByText("房租")).toBeInTheDocument();
    const categoryTable = screen.getByRole("table", { name: "分类结构图对应数据" });
    expect(within(categoryTable).queryByRole("columnheader", { name: "未确认" })).not.toBeInTheDocument();
    expect(screen.queryByLabelText("排名依据")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "支出项目" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByText("计划、实际、占比与排名同屏")).toBeInTheDocument();
    expect(screen.queryByRole("img", { name: /支出项目.*金额对照图/ })).not.toBeInTheDocument();

    const rankingTable = screen.getByRole("table", { name: "项目计划与实际对照数据" });
    const electricityRow = within(rankingTable).getByRole("row", { name: /电费/ });
    expect(electricityRow).toHaveTextContent("#1");
    expect(electricityRow).toHaveTextContent("计划 #2 · ↑1");
    expect(electricityRow).toHaveTextContent(/¥\s?300\.00/);
    expect(electricityRow).toHaveTextContent(/¥\s?427\.00/);
    expect(electricityRow).toHaveTextContent(/¥\s?127\.00/);
    expect(electricityRow).toHaveTextContent("5.07%");

    const rentRow = within(rankingTable).getByRole("row", { name: /房租/ });
    expect(rentRow).toHaveTextContent("计划 #1 · 未录入");
    expect(rentRow).toHaveTextContent(/¥\s?6,000\.00/);
    expect(rentRow).toHaveTextContent("未录入");
    expect(rentRow).toHaveTextContent("不按零参与排名");
    expect(within(rankingTable).getAllByRole("row")[1]).toHaveTextContent("电费");

    await user.click(within(rankingTable).getByRole("button", { name: "计划金额" }));
    expect(within(rankingTable).getAllByRole("row")[1]).toHaveTextContent("房租");

    await user.click(screen.getByRole("button", { name: "收入项目" }));
    expect(screen.queryByRole("img", { name: /收入项目.*金额对照图/ })).not.toBeInTheDocument();
    expect(within(rankingTable).getByText("工资")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "← 返回历史报表" })).toBeInTheDocument();
  });

  it("opens a historical project for adjustment and explains invalid amounts before saving", async () => {
    const historicalItem = monthlyItem({ month: "2026-07" });
    installHarness({
      history: [monthAnalytics({
        month: "2026-07",
        projects: [{
          ...monthAnalytics().projects[2],
          monthly_item_id: historicalItem.id,
        }],
      })],
      monthly: { "2026-07": [historicalItem] },
    });
    const user = userEvent.setup();
    render(<App />);

    await user.click(await screen.findByRole("link", { name: "历史报表" }));
    await user.click(await screen.findByText("2026 年 7 月"));
    expect(screen.getByRole("link", { name: "调整该月数据" })).toHaveAttribute("href", "#/monthly?month=2026-07");

    const rankingTable = screen.getByRole("table", { name: "项目计划与实际对照数据" });
    const electricityRow = within(rankingTable).getByRole("row", { name: /电费/ });
    await user.click(within(electricityRow).getByRole("link", { name: "调整条目" }));

    expect(await screen.findByText("历史月调整")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "← 返回该月报表" })).toHaveAttribute("href", "#/history/2026-07");
    expect(invokeMock).toHaveBeenCalledWith("list_monthly_items", { month: "2026-07" });
    expect(await screen.findByRole("dialog", { name: "电费" })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "添加支出或退款" }));
    const save = screen.getByRole("button", { name: "保存条目" });
    expect(save).toBeEnabled();
    await user.click(save);
    expect(screen.getByRole("alert")).toHaveTextContent("请输入大于 0 的金额");
    expect(invokeMock.mock.calls.some(([command]) => command === "create_actual_entry")).toBe(false);

    await user.type(screen.getByLabelText("原币金额"), "20.00");
    await user.click(screen.getByLabelText("类型"));
    await user.click(screen.getByRole("option", { name: "退款" }));
    await user.click(save);

    expect(invokeMock).toHaveBeenCalledWith("create_actual_entry", {
      input: expect.objectContaining({
        monthlyItemId: historicalItem.id,
        occurredOn: "2026-07-01",
        effect: "DECREASE",
        amount: "20.00",
      }),
    });
  });

  it("degrades project comparison to actual-only when the month has no plan baseline", async () => {
    installHarness({
      analytics: monthAnalytics({
        planned_item_count: 0,
        projects: [{
          monthly_item_id: "manual-coffee",
          name: "临时餐饮",
          category: "DISCRETIONARY_BUDGET",
          flow_type: "EXPENSE",
          planned_amount: "0.00",
          actual_amount: "88.00",
          variance_amount: null,
          variance_effect: "UNKNOWN",
          planned_share_percent: null,
          actual_share_percent: "100.00",
          has_plan_baseline: false,
          planned_rank: 1,
          actual_rank: 1,
        }],
      }),
    });
    const user = userEvent.setup();
    render(<App />);
    await user.click(await screen.findByRole("link", { name: "历史报表" }));
    await user.click(await screen.findByText("2026 年 8 月"));

    expect(screen.queryByRole("img", { name: /支出项目.*金额对照图/ })).not.toBeInTheDocument();
    const rankingTable = screen.getByRole("table", { name: "项目计划与实际对照数据" });
    expect(within(rankingTable).queryByRole("button", { name: "计划金额" })).not.toBeInTheDocument();
    expect(within(rankingTable).queryByRole("columnheader", { name: "偏差" })).not.toBeInTheDocument();
    expect(within(rankingTable).getByRole("row", { name: /临时餐饮/ })).toHaveTextContent(/¥\s?88\.00/);
  });

  it("invalidates month analytics after an actual entry is added", async () => {
    installHarness({ monthly: { "2026-08": [monthlyItem()] } });
    const user = userEvent.setup();
    render(<App />);
    await screen.findByRole("heading", { name: "2026 年 8 月" });
    const analyticsCallCount = () =>
      invokeMock.mock.calls.filter(([command]) => command === "get_month_analytics").length;
    expect(analyticsCallCount()).toBe(1);

    await user.click(screen.getByRole("link", { name: "月度执行" }));
    await user.click(await screen.findByRole("button", { name: "查看 电费 详情" }));
    await user.click(await screen.findByRole("button", { name: "添加支出或退款" }));
    await user.type(screen.getByLabelText("原币金额"), "427");
    await user.click(screen.getByRole("button", { name: "保存条目" }));
    await user.click(screen.getByRole("link", { name: "总览" }));
    await screen.findByRole("heading", { name: "2026 年 8 月" });
    await waitFor(() => expect(analyticsCallCount()).toBe(2));
  });
});
