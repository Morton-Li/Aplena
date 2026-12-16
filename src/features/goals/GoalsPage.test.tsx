import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { getBudgetProjection, listPlanItems, type BudgetProjection } from "../../shared/api/finance";
import { GoalsPage } from "./GoalsPage";

vi.mock("../../shared/api/finance", () => ({ getBudgetProjection: vi.fn(), listPlanItems: vi.fn(), queryKeys: { budgetProjection: ["budget-projection"], plans: ["plan-items"] } }));
vi.mock("../../shared/components/AnalyticsChart", () => ({ AnalyticsChart: () => <div>预算图表</div> }));
vi.mock("../../shared/components/PieAnalyticsChart", () => ({ PieAnalyticsChart: () => <div>分类图表</div> }));
vi.mock("./RecurringRulesPanel", () => ({ RecurringRulesPanel: ({ targetMonth }: { targetMonth: string }) => <div>周期规则 · {targetMonth}</div> }));

const projection: BudgetProjection = {
  target_month: "2026-11", base_currency: "CNY", stable_income: "1200.00", variable_income: "0.00",
  essential_expenses: "100.00", fixed_commitments: "0.00", discretionary_budget: "250.00",
  projected_income: "1200.00", projected_expenses: "350.00", recurring_expenses: "100.00", special_expenses: "250.00",
  projected_savings: "850.00", projected_savings_rate_percent: "70.83", fixed_commitment_ratio_percent: "0.00", stable_income_coverage_ratio: "3.43",
};

describe("budget projection sources", () => {
  beforeEach(() => { vi.mocked(listPlanItems).mockResolvedValue([]); });

  it("shows special nominal allocations and recurring budget separately, using backend combined totals", async () => {
    vi.mocked(getBudgetProjection).mockResolvedValue(projection);
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<QueryClientProvider client={client}><MemoryRouter><GoalsPage /></MemoryRouter></QueryClientProvider>);
    const sources = await screen.findByRole("region", { name: "下月支出构成" });
    expect(within(sources).getByText("周期规则月度预算").parentElement).toHaveTextContent("¥ 100.00");
    expect(within(sources).getByText("专项月分配").parentElement).toHaveTextContent("¥ 250.00");
    expect(within(sources).getByText("借贷额外费用").parentElement).toHaveTextContent("¥ 0.00");
    expect(within(sources).getByText("预计支出合计").parentElement).toHaveTextContent("¥ 350.00");
    expect(within(sources).getByRole("link", { name: "管理专项" })).toHaveAttribute("href", "/specials");
    expect(screen.getByText("预算图表")).toBeInTheDocument();
    expect(screen.queryByText("添加周期规则或专项月分配后，这里会汇总下月预计收入、支出与储蓄。")).not.toBeInTheDocument();
  });

  it("shows all four loan amounts separately and includes only outgoing fees in the expense total", async () => {
    vi.mocked(getBudgetProjection).mockResolvedValue({
      ...projection, loan_amount_due: "500.00", loan_amount_receivable: "300.00",
      loan_fee_expenses: "10.25", loan_fee_income: "5.00",
      fixed_commitments: "10.25", variable_income: "5.00",
      projected_income: "1205.00", projected_expenses: "360.25", projected_savings: "844.75",
    });
    render(<QueryClientProvider client={new QueryClient()}><MemoryRouter><GoalsPage /></MemoryRouter></QueryClientProvider>);
    const loans = within(await screen.findByRole("region", { name: "下月借贷预算" }));
    expect(loans.getByText("待还本息").parentElement).toHaveTextContent("¥ 500.00");
    expect(loans.getByText("待收本息").parentElement).toHaveTextContent("¥ 300.00");
    expect(loans.getByText("额外费用支出").parentElement).toHaveTextContent("¥ 10.25");
    expect(loans.getByText("额外费用收入").parentElement).toHaveTextContent("¥ 5.00");
    expect(screen.queryByText(/现金净结余/)).not.toBeInTheDocument();

    const breakdown = within(screen.getByRole("region", { name: "下月支出构成" }));
    expect(breakdown.getByText("借贷额外费用").parentElement).toHaveTextContent("¥ 10.25");
    expect(breakdown.getByText("预计支出合计").parentElement).toHaveTextContent("¥ 360.25");
    const overview = within(screen.getByRole("heading", { name: "下月预算概览" }).closest("section")!);
    fireEvent.click(overview.getByRole("button", { name: "查看精确数据" }));
    expect(overview.getByRole("row", { name: /借贷额外费用/ })).toHaveTextContent("¥ 10.25");
  });

  it("offers rate recovery and keeps rules available after a failed projection", async () => {
    vi.mocked(getBudgetProjection).mockRejectedValueOnce({
      error_code: "MISSING_EXCHANGE_RATE", message_key: "error.missing_rate", params: { currency: "USD", targetMonth: "2026-11" },
    }).mockResolvedValue(projection);
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<QueryClientProvider client={client}><MemoryRouter><GoalsPage /></MemoryRouter></QueryClientProvider>);
    expect(await screen.findByText("周期规则 · 2026-11")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "补充汇率" })).toHaveAttribute("href", "/settings");
    fireEvent.click(screen.getByRole("button", { name: "重试预算" }));
    expect(await screen.findByText("预算图表")).toBeInTheDocument();
  });

  it("uses exact cents for small slices in both legend and table", async () => {
    vi.mocked(getBudgetProjection).mockResolvedValue({ ...projection, essential_expenses: "0.09", discretionary_budget: "1.51" });
    render(<QueryClientProvider client={new QueryClient()}><MemoryRouter><GoalsPage /></MemoryRouter></QueryClientProvider>);
    const legend = await screen.findByRole("list", { name: "各类支出占比" });
    expect(legend).toHaveTextContent("5.63%");
    const card = within(legend.closest("section")!);
    fireEvent.click(card.getByRole("button", { name: "查看精确数据" }));
    expect(card.getByRole("table")).toHaveTextContent("5.63%");
  });

  it("leaves next-month rules available while the loan plan blocks forecast totals", async () => {
    vi.mocked(getBudgetProjection).mockRejectedValue({
      error_code: "LOAN_PLAN_REVIEW_REQUIRED", message_key: "error.loan_plan_review_required", params: { targetMonth: "2026-11" },
    });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<QueryClientProvider client={client}><MemoryRouter><GoalsPage /></MemoryRouter></QueryClientProvider>);
    expect(await screen.findByText("周期规则 · 2026-11")).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent("借贷计划本金与剩余本金不一致");
    expect(screen.getByRole("link", { name: "核对借贷计划" })).toHaveAttribute("href", "/loans");
    expect(screen.queryByText("预算图表")).not.toBeInTheDocument();
  });
});
