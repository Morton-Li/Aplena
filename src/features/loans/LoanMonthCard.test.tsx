import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { invoke } from "@tauri-apps/api/core";
import { fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, expect, it, vi } from "vitest";
import { LoanMonthCard } from "./LoanMonthCard";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
function wrap(content: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}><MemoryRouter>{content}</MemoryRouter></QueryClientProvider>);
}
beforeEach(() => { vi.mocked(invoke).mockReset(); });

it("withholds unreconciled plan totals while preserving recorded principal cash flow", async () => {
  vi.mocked(invoke).mockResolvedValue({
    month: "2026-10", currency: "CNY", has_loans: true, plan_review_required_count: 1,
    actual_loan_in: "0.00", actual_loan_out: "1000.00",
    planned_borrow_total: "500.00", planned_lent_total: "200.00",
  });
  wrap(<LoanMonthCard month="2026-10" />);
  expect(await screen.findByRole("alert")).toHaveTextContent("计划本金与剩余本金不一致");
  expect(screen.getByText("本月待还").parentElement).toHaveTextContent("—");
  expect(screen.getByText("本月待收").parentElement).toHaveTextContent("—");
  expect(screen.getByText("实际本息流出").parentElement).toHaveTextContent("1,000.00");
  expect(screen.queryByText(/现金净结余/)).not.toBeInTheDocument();
});

it("prioritizes plan totals and review count and can expand the workspace cash details", async () => {
  vi.mocked(invoke).mockResolvedValue({
    month: "2026-10", currency: "CNY", has_loans: true, plan_review_required_count: 3,
    actual_loan_in: "0.00", actual_loan_out: "1000.00",
    planned_borrow_total: "500.00", planned_lent_total: "200.00",
  });
  wrap(<LoanMonthCard month="2026-10" workspace />);
  expect(await screen.findByRole("alert")).toHaveTextContent("3 份合同");
  const button = screen.getByRole("button", { name: "展开现金流与说明" });
  expect(button).toHaveAttribute("aria-expanded", "false");
  expect(screen.queryByRole("link", { name: "查看借贷" })).not.toBeInTheDocument();
  fireEvent.click(button);
  expect(button).toHaveAttribute("aria-expanded", "true");
  expect(screen.getByText("实际本息流出").parentElement).toHaveTextContent("1,000.00");
  expect(screen.queryByText(/现金净结余/)).not.toBeInTheDocument();
});
