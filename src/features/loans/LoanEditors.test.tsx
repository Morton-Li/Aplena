import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { invoke } from "@tauri-apps/api/core";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { MemoryRouter, useNavigate } from "react-router-dom";
import { beforeEach, expect, it, vi } from "vitest";
import type { LoanAdvance, LoanAdvanceInput, LoanDetail, LoanInstallment, LoanScheduleInput } from "../../shared/api/loans";
import { LoanEditor, LoanPaymentEditor, LoanScheduleEditor } from "./LoanEditors";
import { LoansPage } from "./LoansPage";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
function wrap(children: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return render(<QueryClientProvider client={client}>{children}</QueryClientProvider>);
}
const detail: LoanDetail = {
  loan: { id: "loan", name: "住房贷款", counterparty: "银行", direction: "BORROWED", currency: "CNY", principal: "1000.00", total_principal: "1000.00", started_on: "2000-01-01", opening_only: true, archived: false, note: null, initial_interest: "0.00", paid_amount: "0.00", remaining_principal: "1000.00", remaining_balance: "1000.00", remaining_fees: "0.00", scheduled_remaining_principal: "0.00", plan_review_required: false, overdue_total: "0.00", next_due_on: null, status: "ACTIVE" },
  installments: [], payments: [], advances: [], versions: [],
};
beforeEach(() => { vi.mocked(invoke).mockReset(); });

it("records, corrects and deletes a principal advance from the lending workspace", async () => {
  let advance: LoanAdvance | null = null;
  vi.mocked(invoke).mockImplementation(async (command, args) => {
    const balance = advance ? (1000 + Number(advance.principal)).toFixed(2) : "1000.00";
    const loan = { ...detail.loan, direction: "LENT", total_principal: balance, remaining_principal: balance, remaining_balance: balance };
    switch (command) {
      case "list_loans": return [loan];
      case "get_loan": return { ...detail, loan, advances: advance ? [advance] : [] };
      case "get_settings": return { base_currency: "CNY" };
      case "get_startup_status": return { current_month: "2026-11" };
      case "get_loan_month_summary": return { has_loans: false };
      case "save_loan_advance": {
        const input = (args as { input: LoanAdvanceInput }).input;
        advance = { id: input.id, occurred_on: input.occurredOn, principal: input.principal, note: input.note ?? null, updated_at: "revision" };
        return;
      }
      case "delete_loan_advance":
        advance = null;
        return;
      default: throw new Error(command);
    }
  });
  const user = userEvent.setup();
  wrap(<MemoryRouter><LoansPage /></MemoryRouter>);
  await user.click(screen.getByRole("button", { name: "待他人归还" }));
  await user.click(await screen.findByRole("button", { name: "往来记录" }));
  await user.click(screen.getByRole("button", { name: "追加借出" }));
  const editor = within(screen.getByRole("dialog", { name: "追加借出" }));
  await user.type(editor.getByLabelText("追加本金（CNY）"), "200");
  fireEvent.change(editor.getByLabelText("发生日期"), { target: { value: "2000-02-12" } });
  await user.click(editor.getByRole("button", { name: "保存" }));
  const table = within(await screen.findByRole("table", { name: "借出与归还记录" }));
  const balance = within(screen.getByRole("region", { name: "借贷关键状态" }));
  expect(balance.getByText("待收本息").parentElement).toHaveTextContent("1,200.00");
  expect(invoke).toHaveBeenCalledWith("save_loan_advance", { input: expect.objectContaining({ loanId: detail.loan.id, occurredOn: "2000-02-12", principal: "200" }) });

  await user.click(table.getByRole("button", { name: "编辑" }));
  const edit = within(screen.getByRole("dialog", { name: "编辑追加借出" }));
  const principal = edit.getByLabelText("追加本金（CNY）");
  expect(principal).toHaveValue("200");
  await user.clear(principal);
  await user.type(principal, "300");
  await user.click(edit.getByRole("button", { name: "保存" }));
  await waitFor(() => expect(balance.getByText("待收本息").parentElement).toHaveTextContent("1,300.00"));
  expect(invoke).toHaveBeenCalledWith("save_loan_advance", { input: expect.objectContaining({ expectedUpdatedAt: "revision", principal: "300" }) });

  await user.click(table.getByRole("button", { name: "删除" }));
  await user.click(within(screen.getByRole("dialog", { name: "删除这笔追加记录？" })).getByRole("button", { name: "确认删除" }));
  expect(await screen.findByText("还没有借出或归还记录。")).toBeInTheDocument();
  expect(balance.getByText("待收本息").parentElement).toHaveTextContent("1,000.00");
  expect(invoke).toHaveBeenCalledWith("delete_loan_advance", { input: { id: expect.any(String), expectedUpdatedAt: "revision" } });
});

it("keeps a new advance attached to its original loan after history navigation", async () => {
  const otherLoan = { ...detail.loan, id: "other-loan", name: "第二笔借款" };
  vi.mocked(invoke).mockImplementation(async (command, args) => {
    switch (command) {
      case "list_loans": return [otherLoan, detail.loan];
      case "get_loan": return { ...detail, loan: (args as { id: string }).id === otherLoan.id ? otherLoan : detail.loan };
      case "get_settings": return { base_currency: "CNY" };
      case "get_startup_status": return { current_month: "2026-11" };
      case "get_loan_month_summary": return { has_loans: false };
      case "save_loan_advance": return;
      default: throw new Error(command);
    }
  });
  function HistoryBack() {
    const navigate = useNavigate();
    return <button type="button" onClick={() => void navigate(-1)}>返回上一页</button>;
  }
  const user = userEvent.setup();
  wrap(<MemoryRouter initialEntries={["/loans?id=other-loan"]}><HistoryBack /><LoansPage /></MemoryRouter>);
  await screen.findByRole("heading", { name: otherLoan.name });
  await user.click(screen.getByRole("button", { name: new RegExp(detail.loan.name) }));
  await screen.findByRole("heading", { name: detail.loan.name });
  await user.click(screen.getByRole("button", { name: "往来记录" }));
  await user.click(screen.getByRole("button", { name: "追加借入" }));
  const editor = within(screen.getByRole("dialog", { name: "追加借入" }));
  await user.type(editor.getByLabelText("追加本金（CNY）"), "200");
  fireEvent.click(screen.getByRole("button", { name: "返回上一页" }));
  await screen.findByRole("heading", { name: otherLoan.name });
  await user.click(editor.getByRole("button", { name: "保存" }));

  await waitFor(() => expect(invoke).toHaveBeenCalledWith("save_loan_advance", {
    input: expect.objectContaining({ loanId: detail.loan.id, principal: "200" }),
  }));
});

it("creates a loan in either direction from an opening balance without a fake receipt", async () => {
  const user = userEvent.setup();
  const saved = vi.fn().mockResolvedValue(undefined);
  vi.mocked(invoke).mockResolvedValue({ ...detail.loan, direction: "LENT" });
  wrap(<LoanEditor currency="CNY" direction="BORROWED" onClose={vi.fn()} onSaved={saved} />);
  await user.click(screen.getByRole("combobox", { name: "借贷方向" }));
  await user.click(screen.getByRole("option", { name: "我借给别人" }));
  await user.type(screen.getByLabelText("名称"), "借给张三");
  await user.type(screen.getByLabelText("借款人"), "张三");
  await user.type(screen.getByLabelText(/期初剩余本金/), "1000.00");
  await user.type(screen.getByLabelText("已计利息（CNY）"), "100");
  expect(screen.getByRole("status")).toHaveTextContent("起始本息 ¥ 1,100.00");
  fireEvent.change(screen.getByLabelText(/开始跟踪日期/), { target: { value: "2000-01-01" } });
  await user.click(screen.getByRole("button", { name: "保存" }));
  await waitFor(() => expect(saved).toHaveBeenCalledOnce());
  expect(invoke).toHaveBeenCalledExactlyOnceWith("create_loan", { input: expect.objectContaining({ direction: "LENT", openingOnly: true, principal: "1000.00", initialInterest: "100", startedOn: "2000-01-01" }) });
});

it("saves the selected frequency in one submission with the matching schedule revision", async () => {
  const user = userEvent.setup();
  const saved = vi.fn().mockResolvedValue(undefined);
  vi.mocked(invoke).mockResolvedValueOnce({ preview_revision: "plan" }).mockResolvedValueOnce(undefined);
  wrap(<LoanScheduleEditor detail={detail} onClose={vi.fn()} onSaved={saved} />);
  expect(screen.queryByRole("button", { name: /预览/ })).not.toBeInTheDocument();
  await user.click(screen.getByRole("combobox", { name: "周期单位" }));
  await user.click(screen.getByRole("option", { name: "季度" }));
  fireEvent.change(screen.getByLabelText("首次还款日"), { target: { value: "2028-01-31" } });
  await user.click(screen.getByRole("button", { name: "保存计划" }));
  await waitFor(() => expect(saved).toHaveBeenCalledOnce());
  expect(invoke).toHaveBeenCalledTimes(2);
  const values = { frequency: "QUARTER", firstDate: "2028-01-31" };
  expect(invoke).toHaveBeenNthCalledWith(1, "preview_loan_schedule", { input: expect.objectContaining(values) });
  expect(invoke).toHaveBeenNthCalledWith(2, "save_loan_schedule", { input: expect.objectContaining({ ...values, expectedPreviewRevision: "plan" }) });
});

it("can adjust generated installments without saving, then saves the edited rows with a fresh revision", async () => {
  const user = userEvent.setup();
  const row = { due_on: "2028-01-31", principal: "1000.00", interest: "0.00", fees: "0.00" };
  vi.mocked(invoke)
    .mockResolvedValueOnce({ preview_revision: "generated", rows: [row] })
    .mockResolvedValueOnce({ preview_revision: "edited" })
    .mockResolvedValueOnce(undefined);
  const saved = vi.fn().mockResolvedValue(undefined);
  wrap(<LoanScheduleEditor detail={detail} onClose={vi.fn()} onSaved={saved} />);
  await user.click(screen.getByRole("button", { name: "手动调整分期" }));
  expect(await screen.findByLabelText("第1期本金")).toHaveValue("1000.00");
  expect(invoke).toHaveBeenCalledOnce();
  expect(saved).not.toHaveBeenCalled();
  fireEvent.change(screen.getByLabelText("第1期利息"), { target: { value: "100.00" } });
  await user.click(screen.getByRole("button", { name: "保存计划" }));
  await waitFor(() => expect(saved).toHaveBeenCalledOnce());
  expect(invoke).toHaveBeenLastCalledWith("save_loan_schedule", { input: expect.objectContaining({
    method: "MANUAL", rows: [{ ...row, interest: "100.00" }], expectedPreviewRevision: "edited",
  }) });
});

it("requires explicit consent before replacing overdue unpaid installments", async () => {
  const user = userEvent.setup();
  const existing: LoanDetail = { ...detail, installments: [{
    id: "overdue", version_id: "version", position: 1, due_on: "2000-02-12",
    principal: "1250.00", interest: "20.00", fees: "0.00",
    paid_principal: "0.00", paid_interest: "5.00", paid_fees: "0.00",
    remaining_principal: "1250.00", remaining_interest: "15.00", remaining_fees: "0.00",
    remaining_total: "1265.00", state: "OVERDUE", superseded: false,
  }] };
  vi.mocked(invoke).mockImplementation(async (command, args) => {
    const input = (args as { input: LoanScheduleInput }).input;
    if (command === "preview_loan_schedule") {
      if (!input.correctPastInstallments) {
        throw { error_code: "LOAN_PAST_INSTALLMENTS_CORRECTION_REQUIRED", message_key: "error.loan_past_installments_correction_required" };
      }
      return { principal_to_schedule: "1000.00", preserved_count: 0, corrected_past_count: 1, preview_revision: "reviewed-correction", rows: input.rows };
    }
    if (command === "save_loan_schedule") return;
    throw new Error(command);
  });
  const saved = vi.fn().mockResolvedValue(undefined);
  wrap(<LoanScheduleEditor detail={existing} onClose={vi.fn()} onSaved={saved} />);
  const save = screen.getByRole("button", { name: "保存计划" });
  await user.click(save);
  const optIn = await screen.findByRole("checkbox", { name: "更正逾期未清偿期次" });
  expect(optIn).not.toBeChecked();
  expect(invoke).not.toHaveBeenCalledWith("save_loan_schedule", expect.anything());
  await user.click(optIn);
  expect(screen.getByLabelText("第1期利息")).toHaveValue("15.00");
  fireEvent.change(screen.getByLabelText("第1期本金"), { target: { value: "1000.00" } });
  await user.click(save);
  await waitFor(() => expect(saved).toHaveBeenCalledOnce());
  expect(invoke).toHaveBeenCalledWith("save_loan_schedule", {
    input: expect.objectContaining({
      correctPastInstallments: true, expectedPreviewRevision: "reviewed-correction", method: "MANUAL",
      rows: [{ due_on: "2000-02-12", principal: "1000.00", interest: "15.00", fees: "0.00" }],
    }),
  });
});

const scheduled: LoanDetail = { ...detail, loan: { ...detail.loan, remaining_balance: "1010.00", remaining_fees: "3.00" }, installments: [{
  id: "first", version_id: "v1", position: 1, due_on: "2000-02-01",
  principal: "1000.00", interest: "10.00", fees: "3.00",
  paid_principal: "0.00", paid_interest: "0.00", paid_fees: "0.00",
  remaining_principal: "1000.00", remaining_interest: "10.00", remaining_fees: "3.00",
  remaining_total: "1013.00", state: "OVERDUE", superseded: false,
}] };

it.each(["1010.00", "0.00"])("fills all remaining fees when settling a balance of %s", async (balance) => {
  const user = userEvent.setup();
  const loan = { ...scheduled.loan, remaining_balance: balance };
  const saved = vi.fn().mockResolvedValue(undefined);
  const rows = [{ installmentId: "first", amount: balance, fees: "3.00" }];
  vi.mocked(invoke).mockResolvedValueOnce(rows).mockResolvedValueOnce(undefined);
  wrap(<LoanPaymentEditor detail={{ ...scheduled, loan }} onClose={vi.fn()} onSaved={saved} />);
  await user.click(screen.getByRole("button", { name: "全部还清" }));
  expect(screen.getByLabelText("还款金额（CNY）")).toHaveValue(balance);
  expect(screen.getByLabelText("额外费用（CNY）")).toHaveValue("3.00");
  expect(screen.queryByRole("button", { name: /预览/ })).not.toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "保存还款" }));
  await waitFor(() => expect(saved).toHaveBeenCalledOnce());
  const values = { amount: balance, fees: "3.00" };
  expect(invoke).toHaveBeenNthCalledWith(1, "preview_loan_payment", { input: expect.objectContaining({ ...values, allocations: [] }) });
  expect(invoke).toHaveBeenNthCalledWith(2, "save_loan_payment", { input: expect.objectContaining({ ...values, allocations: rows }) });
});

it("fills one installment with a combined amount and keeps a rejected draft", async () => {
  const user = userEvent.setup();
  vi.mocked(invoke).mockRejectedValueOnce({ error_code: "LOAN_PRINCIPAL_OVERPAYMENT", message_key: "error.loan_principal_overpayment" }).mockResolvedValueOnce(undefined);
  const saved = vi.fn();
  wrap(<LoanPaymentEditor detail={scheduled} onClose={vi.fn()} onSaved={saved} />);
  const save = screen.getByRole("button", { name: "保存还款" });
  expect(save).toBeDisabled();
  await user.click(screen.getByRole("combobox", { name: "按期次填入金额" }));
  await user.click(screen.getByRole("option", { name: /第1期/ }));
  expect(screen.getByLabelText("还款金额（CNY）")).toHaveValue("1010.00");
  expect(screen.getByLabelText("额外费用（CNY）")).toHaveValue("3.00");
  expect(screen.getByLabelText("第1条分配本息")).toHaveValue("1010.00");
  await user.click(save);
  expect(await screen.findByRole("alert")).toHaveTextContent("超过当时的本息余额");
  expect(screen.getByLabelText("还款金额（CNY）")).toHaveValue("1010.00");
  expect(saved).not.toHaveBeenCalled();
  fireEvent.change(screen.getByLabelText("发生日期"), { target: { value: "2000-02-02" } });
  fireEvent.change(screen.getByLabelText("还款金额（CNY）"), { target: { value: "900" } });
  await user.click(save);
  await waitFor(() => expect(saved).toHaveBeenCalledOnce());
  expect(invoke).toHaveBeenCalledTimes(2);
  expect(invoke).toHaveBeenLastCalledWith("save_loan_payment", { input: expect.objectContaining({
    occurredOn: "2000-02-02", amount: "900", allocations: [{ installmentId: "first", amount: "900", fees: "3.00" }],
  }) });
});

it("omits settled future installments from manual edits and ignores a hidden calculator rate", async () => {
  const user = userEvent.setup();
  const installment = {
    id: "paid", version_id: "version", position: 1, due_on: "2099-12-01", principal: "250.00", interest: "0.00", fees: "0.00",
    paid_principal: "250.00", paid_interest: "0.00", paid_fees: "0.00", remaining_principal: "0.00", remaining_interest: "0.00",
    remaining_fees: "0.00", remaining_total: "0.00", state: "PAID" as const, superseded: false,
  };
  const existing: LoanDetail = { ...detail, installments: [installment, {
    ...installment, id: "unpaid", position: 2, due_on: "2099-12-02", principal: "750.00", paid_principal: "0.00",
    remaining_principal: "750.00", remaining_total: "750.00", state: "PENDING",
  }] };
  vi.mocked(invoke).mockResolvedValue({ principal_to_schedule: "750.00", preserved_count: 0, preview_revision: "reviewed-plan", rows: [] });
  wrap(<LoanScheduleEditor detail={existing} onClose={vi.fn()} onSaved={vi.fn()} />);
  fireEvent.change(screen.getByLabelText(/每期利率/), { target: { value: "" } });
  await user.click(screen.getByRole("combobox", { name: "生成方式" }));
  await user.click(screen.getByRole("option", { name: "手动逐期指定" }));
  expect(screen.getByLabelText("第1期本金")).toHaveValue("750.00");
  expect(screen.queryByLabelText("第2期本金")).not.toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "保存计划" }));
  await waitFor(() => expect(invoke).toHaveBeenCalledWith("save_loan_schedule", { input: expect.objectContaining({
    method: "MANUAL", periodRatePercent: "0", expectedPreviewRevision: "reviewed-plan", rows: [{ due_on: "2099-12-02", principal: "750.00", interest: "0.00", fees: "0.00" }],
  }) }));
});

it.each([
  ["按余额单利", "日", "SIMPLE", "DAY"],
  ["按周期复利", "季度", "COMPOUND", "QUARTER"],
  ["每周期固定利息", "年", "FIXED", "YEAR"],
] as const)("saves optional %s settings from edit metadata", async (modeLabel, frequencyLabel, mode, frequency) => {
  const user = userEvent.setup();
  const saved = vi.fn().mockResolvedValue(undefined);
  vi.mocked(invoke).mockResolvedValue(undefined);
  wrap(<LoanEditor loan={detail.loan} currency="CNY" direction="BORROWED" onClose={vi.fn()} onSaved={saved} />);
  expect(screen.queryByText(/本金、方向与起始日期保留为建档事实/)).not.toBeInTheDocument();
  expect(screen.queryByRole("combobox", { name: "计息模式" })).not.toBeInTheDocument();
  await user.click(screen.getByRole("checkbox", { name: "启用计息" }));
  await user.click(screen.getByRole("combobox", { name: "计息模式" }));
  await user.click(screen.getByRole("option", { name: modeLabel }));
  await user.click(screen.getByRole("combobox", { name: "计息周期" }));
  await user.click(screen.getByRole("option", { name: frequencyLabel }));
  fireEvent.change(screen.getByLabelText(mode === "FIXED" ? /固定利息（CNY）/ : /利率（%）/), { target: { value: "1.25" } });
  fireEvent.change(screen.getByLabelText("起息日期"), { target: { value: "2000-02-01" } });
  await user.click(screen.getByRole("button", { name: "保存" }));
  await waitFor(() => expect(saved).toHaveBeenCalledOnce());
  expect(invoke).toHaveBeenCalledWith("update_loan_metadata", { input: expect.objectContaining({
    id: detail.loan.id, interest: { rule: { mode, frequency, ratePercent: mode === "FIXED" ? "0" : "1.25", fixedAmount: mode === "FIXED" ? "1.25" : "0.00", startedOn: "2000-02-01" } },
  }) });
});

it("restores interest settings and explicitly disables them without rewriting actual records", async () => {
  const user = userEvent.setup();
  const loan = { ...detail.loan, interest: { mode: "COMPOUND" as const, frequency: "MONTH" as const, ratePercent: "1.2", fixedAmount: "0.00", startedOn: "2000-02-01" } };
  vi.mocked(invoke).mockResolvedValue(undefined);
  wrap(<LoanEditor loan={loan} currency="CNY" direction="BORROWED" onClose={vi.fn()} onSaved={vi.fn().mockResolvedValue(undefined)} />);
  expect(screen.getByRole("checkbox", { name: "启用计息" })).toBeChecked();
  expect(screen.getByRole("combobox", { name: "计息模式" })).toHaveTextContent("按周期复利");
  expect(screen.getByLabelText(/利率（%）/)).toHaveValue(1.2);
  expect(screen.getByLabelText("起息日期")).toHaveValue("2000-02-01");
  await user.click(screen.getByRole("checkbox", { name: "启用计息" }));
  await user.click(screen.getByRole("button", { name: "保存" }));
  await waitFor(() => expect(invoke).toHaveBeenCalledExactlyOnceWith("update_loan_metadata", { input: expect.objectContaining({ interest: { rule: null } }) }));
});

it.each(["BORROWED", "LENT"] as const)("records one %s amount against the combined balance without charging the interest again", async (direction) => {
  const user = userEvent.setup();
  const existing: LoanDetail = { ...detail, loan: { ...detail.loan, direction, principal: "5000.00", total_principal: "5000.00", remaining_principal: "5000.00", remaining_balance: "5100.00", interest: { mode: "SIMPLE", frequency: "MONTH", ratePercent: "2", fixedAmount: "0", startedOn: "2000-01-01" } } };
  vi.mocked(invoke).mockResolvedValue(undefined);
  const saved = vi.fn().mockResolvedValue(undefined);
  wrap(<LoanPaymentEditor detail={existing} onClose={vi.fn()} onSaved={saved} />);
  const action = direction === "BORROWED" ? "还款" : "回款";
  expect(screen.queryByRole("button", { name: "计算并填入利息" })).not.toBeInTheDocument();
  expect(screen.queryByLabelText("利息（CNY）")).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "预览分配" })).not.toBeInTheDocument();
  const field = screen.getByLabelText(action + "金额（CNY）");
  await user.click(screen.getByRole("button", { name: direction === "BORROWED" ? "全部还清" : "全部收回" }));
  expect(field).toHaveValue("5100.00");
  await user.clear(field);
  await user.type(field, "1000");
  expect(screen.getByRole("status")).toHaveTextContent(action + "后剩余 ¥ 4,100.00");
  await user.type(screen.getByLabelText("额外费用（CNY）"), "0.01");
  expect(screen.getByRole("status")).toHaveTextContent("¥ 1,000.01");
  expect(screen.getByRole("status")).toHaveTextContent("¥ 4,100.00");
  await user.click(screen.getByRole("button", { name: "保存" + action }));
  await waitFor(() => expect(saved).toHaveBeenCalledOnce());
  expect(invoke).toHaveBeenCalledExactlyOnceWith("save_loan_payment", { input: expect.objectContaining({
    amount: "1000", fees: "0.01", loanId: "loan", allocations: [{ installmentId: null, amount: "1000", fees: "0.01" }],
  }) });
});

it.each(["BORROWED", "LENT"] as const)("combines %s advances and repayments chronologically and routes payment edits and deletion correctly", async (direction) => {
  const user = userEvent.setup();
  const loan = { ...detail.loan, direction };
  const advance = { id: "advance", occurred_on: "2000-02-10", principal: "200", note: "追加", updated_at: "advance-revision" };
  const payment = { id: "payment", occurred_on: "2000-03-10", amount: "105", fees: "1", total: "106", merged_payment: true, note: "归还备注", updated_at: "payment-revision", allocations: [] };
  let payments = [payment];
  vi.mocked(invoke).mockImplementation(async (command) => {
    switch (command) {
      case "list_loans": return [loan];
      case "get_loan": return { ...detail, loan, advances: [advance], payments };
      case "get_settings": return { base_currency: "CNY" };
      case "get_startup_status": return { current_month: "2026-11" };
      case "get_loan_month_summary": return { has_loans: false };
      case "delete_loan_payment": payments = []; return;
      default: throw new Error(command);
    }
  });
  wrap(<MemoryRouter><LoansPage /></MemoryRouter>);
  await user.click(screen.getByRole("button", { name: direction === "BORROWED" ? "我需偿还" : "待他人归还" }));
  await user.click(await screen.findByRole("button", { name: "往来记录" }));
  const table = within(await screen.findByRole("table", { name: direction === "BORROWED" ? "借入与偿还记录" : "借出与归还记录" }));
  const rows = table.getAllByRole("row");
  expect(rows).toHaveLength(3);
  expect(rows[1]).toHaveTextContent("2000-03-10");
  expect(rows[1]).toHaveTextContent("106.00");
  expect(rows[2]).toHaveTextContent(direction === "BORROWED" ? "追加借入" : "追加借出");
  await user.click(within(rows[1]).getByRole("button", { name: "编辑" }));
  const editor = within(screen.getByRole("dialog", { name: direction === "BORROWED" ? "编辑还款" : "编辑回款" }));
  expect(editor.getByLabelText(direction === "BORROWED" ? "还款金额（CNY）" : "回款金额（CNY）")).toHaveValue("105");
  expect(editor.getByLabelText("额外费用（CNY）")).toHaveValue("1");
  await user.click(editor.getByRole("button", { name: "取消" }));
  await user.click(within(rows[1]).getByRole("button", { name: "删除" }));
  await user.click(within(screen.getByRole("dialog", { name: "删除这笔实际收付？" })).getByRole("button", { name: "确认删除" }));
  await waitFor(() => expect(table.getAllByRole("row")).toHaveLength(2));
  expect(invoke).toHaveBeenCalledWith("delete_loan_payment", { input: { id: "payment", expectedUpdatedAt: "payment-revision" } });
});


it("starts each selected contract at its own summary and first schedule page", async () => {
  const loans = [detail.loan, { ...detail.loan, id: "second", name: "第二笔借款" }];
  const installments: LoanInstallment[] = Array.from({ length: 45 }, (_, index) => ({
    id: String(index), version_id: "v1", position: index + 1, due_on: "2030-01-01",
    principal: "10.00", interest: "0.00", fees: "0.00", paid_principal: "0.00", paid_interest: "0.00", paid_fees: "0.00",
    remaining_principal: "10.00", remaining_interest: "0.00", remaining_fees: "0.00", remaining_total: "10.00", state: "PENDING", superseded: false,
  }));
  vi.mocked(invoke).mockImplementation(async (command, args) => {
    switch (command) {
      case "list_loans": return loans;
      case "get_loan": return { ...detail, loan: loans.find(loan => loan.id === (args as { id: string }).id), installments };
      case "get_settings": return { base_currency: "CNY" };
      case "get_startup_status": return { current_month: "2026-11" };
      case "get_loan_month_summary": return { has_loans: false };
      default: throw new Error(command);
    }
  });
  const user = userEvent.setup();
  wrap(<MemoryRouter><LoansPage /></MemoryRouter>);
  await user.click(await screen.findByRole("button", { name: "分期计划" }));
  await user.click(screen.getByRole("button", { name: "下一页" }));
  expect(screen.getByText("第 41 期")).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: /第二笔借款/ }));
  await waitFor(() => expect(screen.getByRole("button", { name: "摘要" })).toHaveAttribute("aria-pressed", "true"));
  await user.click(screen.getByRole("button", { name: "分期计划" }));
  expect(screen.getByText("第 1 期")).toBeInTheDocument();
  expect(screen.queryByText("第 41 期")).not.toBeInTheDocument();
});

it("edits 360 installments without rendering every allocation", () => {
  const installments = Array.from({ length: 360 }, (_, index): LoanInstallment => ({
    id: String(index), position: index + 1, due_on: "2028-01-31", version_id: "plan",
    principal: "1.00", interest: "0.00", fees: "0.00",
    remaining_principal: "1.00", remaining_interest: "0.00", remaining_fees: "0.00", remaining_total: "1.00",
    paid_principal: "0.00", paid_interest: "0.00", paid_fees: "0.00", state: "PENDING", superseded: false,
  }));
  const payment = {
    id: "payment", occurred_on: "2000-02-01", amount: "360.00", merged_payment: true, fees: "0",
    total: "360.00", note: null, updated_at: "revision",
    allocations: installments.map(({ id }) => ({ installmentId: id, amount: "1.00", fees: "0" })),
  };
  wrap(<LoanPaymentEditor detail={{ ...detail, installments }} payment={payment} onClose={vi.fn()} onSaved={vi.fn()} />);
  expect(screen.getAllByText("移除")).toHaveLength(20);
  expect(screen.queryByLabelText("第21条分配本息")).not.toBeInTheDocument();
  fireEvent.change(screen.getByLabelText("第1条分配本息"), { target: { value: "0.99" } });
  expect(screen.getByRole("alert")).toHaveTextContent("本息已分配 359.99");
  fireEvent.click(screen.getByText("下一页"));
  expect(screen.getByLabelText("第21条分配本息")).toHaveValue("1.00");
  fireEvent.change(screen.getByLabelText("第21条分配本息"), { target: { value: "1.01" } });
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  fireEvent.click(screen.getByText("添加分配"));
  expect(screen.getByLabelText("第361条分配本息")).toHaveValue("0.00");
  fireEvent.click(screen.getByText("移除"));
  expect(screen.getByLabelText("第360条分配本息")).toHaveValue("1.00");
  expect(screen.getByText("保存还款")).toBeEnabled();
});

it("requires a fresh revision after an ordinary schedule changes without discarding the draft", async () => {
  const user = userEvent.setup();
  const plan = { principal_to_schedule: "1000.00", preserved_count: 0, corrected_past_count: 0, rows: [] };
  vi.mocked(invoke)
    .mockResolvedValueOnce({ ...plan, preview_revision: "old" })
    .mockRejectedValueOnce({ error_code: "LOAN_STALE_RECORD", message_key: "error.loan_stale_record" })
    .mockResolvedValueOnce({ ...plan, preview_revision: "new" })
    .mockResolvedValueOnce(undefined);
  const saved = vi.fn().mockResolvedValue(undefined);
  wrap(<LoanScheduleEditor detail={detail} onClose={vi.fn()} onSaved={saved} />);
  const save = screen.getByRole("button", { name: "保存计划" });
  await user.type(screen.getByLabelText("变更说明（可选）"), "调整日期");
  await user.click(save);
  expect(await screen.findByRole("alert")).toHaveTextContent("日期或借贷记录已变更");
  expect(invoke).toHaveBeenCalledTimes(2);
  expect(screen.getByLabelText("变更说明（可选）")).toHaveValue("调整日期");
  await user.click(save);
  await waitFor(() => expect(saved).toHaveBeenCalledOnce());
  expect(invoke).toHaveBeenLastCalledWith("save_loan_schedule", {
    input: expect.objectContaining({ expectedPreviewRevision: "new", note: "调整日期" }),
  });
});

it("stops before writing when the server omits the schedule revision", async () => {
  const user = userEvent.setup();
  vi.mocked(invoke).mockResolvedValue({ rows: [] });
  const saved = vi.fn();
  wrap(<LoanScheduleEditor detail={detail} onClose={vi.fn()} onSaved={saved} />);
  const field = screen.getByLabelText("变更说明（可选）");
  await user.type(field, "延长");
  fireEvent.submit(field.closest("form")!);
  expect(await screen.findByRole("alert")).toHaveTextContent("未获取到计划版本");
  expect(screen.getByLabelText("变更说明（可选）")).toHaveValue("延长");
  expect(invoke).toHaveBeenCalledOnce();
  expect(saved).not.toHaveBeenCalled();
});

it("holds the save lock while allocating a scheduled receipt and keeps a failed draft", async () => {
  const user = userEvent.setup();
  const rows = [{ installmentId: "first", amount: "152.00", fees: "0.00" }];
  let finish!: () => void;
  vi.mocked(invoke)
    .mockRejectedValueOnce({ error_code: "LOAN_PRINCIPAL_OVERPAYMENT", message_key: "error.loan_principal_overpayment" })
    .mockReturnValueOnce(new Promise((resolve) => { finish = () => resolve(rows); }))
    .mockResolvedValueOnce(undefined);
  const saved = vi.fn().mockResolvedValue(undefined);
  const loan = { ...scheduled.loan, direction: "LENT" as const };
  wrap(<LoanPaymentEditor detail={{ ...scheduled, loan }} onClose={vi.fn()} onSaved={saved} />);
  const field = screen.getByLabelText("回款金额（CNY）");
  await user.type(field, "152");
  fireEvent.submit(field.closest("form")!);
  expect(await screen.findByRole("alert")).toHaveTextContent("超过当时的本息余额");
  expect(field).toHaveValue("152");
  expect(invoke).toHaveBeenCalledOnce();
  await user.click(screen.getByRole("button", { name: "保存回款" }));
  expect(await screen.findByRole("button", { name: "保存中…" })).toBeDisabled();
  fireEvent.submit(field.closest("form")!);
  finish();
  await waitFor(() => expect(saved).toHaveBeenCalledOnce());
  expect(invoke).toHaveBeenCalledTimes(3);
  expect(invoke).toHaveBeenLastCalledWith("save_loan_payment", { input: expect.objectContaining({ allocations: rows, amount: "152" }) });
});

it("validates each amount separately and never turns a cleared allocation into an automatic payment", async () => {
  const user = userEvent.setup();
  const rows = [{ installmentId: "first", amount: "152.00", fees: "3.00" }];
  vi.mocked(invoke).mockImplementation(async (command) => {
    if (command === "preview_loan_payment") return rows;
    if (command === "save_loan_payment") return;
    throw new Error(command);
  });
  const saved = vi.fn().mockResolvedValue(undefined);
  wrap(<LoanPaymentEditor detail={scheduled} onClose={vi.fn()} onSaved={saved} />);
  for (const [label, value] of [["还款金额", "152"], ["额外费用", "3"]]) {
    fireEvent.change(screen.getByLabelText(label + "（CNY）"), { target: { value } });
  }
  const save = screen.getByRole("button", { name: "保存还款" });
  await user.click(screen.getByRole("button", { name: "手动分配" }));
  await waitFor(() => expect(save).toBeEnabled());
  fireEvent.change(screen.getByLabelText("第1条分配本息"), { target: { value: "153" } });
  fireEvent.change(screen.getByLabelText("第1条分配额外费用"), { target: { value: "2" } });
  expect(screen.getByRole("alert")).toHaveTextContent("本息已分配 153.00");
  expect(screen.getByRole("alert")).toHaveTextContent("额外费用已分配 2.00");
  expect(save).toBeDisabled();
  await user.click(screen.getByRole("button", { name: "移除" }));
  expect(screen.getByRole("alert")).toHaveTextContent("分配已清空");
  await user.click(screen.getByRole("button", { name: "全部还清" }));
  expect(save).toBeDisabled();
  fireEvent.change(screen.getByLabelText("还款金额（CNY）"), { target: { value: "152" } });
  fireEvent.change(screen.getByLabelText("发生日期"), { target: { value: "2000-02-02" } });
  expect(save).toBeDisabled();
  await user.click(save);
  expect(invoke).toHaveBeenCalledTimes(1);
  await user.click(screen.getByRole("button", { name: "重新自动分配" }));
  await waitFor(() => expect(save).toBeEnabled());
  await user.click(save);
  await waitFor(() => expect(saved).toHaveBeenCalledOnce());
  expect(invoke).toHaveBeenLastCalledWith("save_loan_payment", { input: expect.objectContaining({ allocations: rows }) });
});

it("opens a linked archived loan, then keeps details and actions inside the filtered list", async () => {
  const loans = [
    detail.loan,
    { ...detail.loan, direction: "LENT" as const, id: "archived", name: "已归档借出", archived: true, status: "SETTLED" as const },
    { ...detail.loan, direction: "LENT" as const, id: "active", name: "车辆分期", opening_only: false },
    { ...detail.loan, direction: "LENT" as const, id: "another", name: "装修借款" },
  ];
  vi.mocked(invoke).mockImplementation(async (command, args) => {
    switch (command) {
      case "list_loans": return loans;
      case "get_loan": return { ...detail, loan: loans.find(loan => loan.id === (args as { id: string }).id) };
      case "get_settings": return { base_currency: "CNY" };
      case "get_startup_status": return { current_month: "2026-11" };
      case "get_loan_month_summary": return { has_loans: false };
      default: throw new Error(command);
    }
  });
  const user = userEvent.setup();
  wrap(<MemoryRouter initialEntries={["/loans?id=archived"]}><LoansPage /></MemoryRouter>);
  await screen.findByRole("heading", { name: "已归档借出" });
  expect(screen.getByRole("button", { name: "待他人归还" })).toHaveAttribute("aria-pressed", "true");
  const status = screen.getByRole("combobox", { name: "借贷状态" });
  expect(status).toHaveTextContent("已归档");
  await user.click(status);
  await user.click(screen.getByRole("option", { name: "未归档" }));
  await screen.findByRole("heading", { name: "车辆分期" });
  await user.click(screen.getByRole("button", { name: /装修借款/ }));
  await user.click(await screen.findByRole("button", { name: "往来记录" }));
  expect(screen.getByText(/期初余额 .*不计入现金流/)).toBeInTheDocument();
  expect(screen.queryByText("首次借出")).not.toBeInTheDocument();
  const search = screen.getByRole("searchbox", { name: "搜索借贷" });
  await user.type(search, "车辆");
  await screen.findByRole("heading", { name: "车辆分期" });
  expect(screen.queryByRole("heading", { name: "装修借款" })).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: /车辆分期/ })).toHaveAttribute("aria-pressed", "true");
  await user.click(screen.getByRole("button", { name: "往来记录" }));
  const row = screen.getByRole("row", { name: /首次借出/ });
  expect(row).toHaveTextContent("1,000.00");
  expect(within(row).queryByRole("button")).not.toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "记录回款" }));
  const dialog = screen.getByRole("dialog", { name: "记录回款" });
  expect(within(dialog).getByText("车辆分期")).toBeInTheDocument();
  await user.click(within(dialog).getByRole("button", { name: "取消" }));
  await user.type(search, "无匹配");
  expect(screen.getByRole("heading", { name: "没有匹配的借贷" })).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "编辑资料" })).not.toBeInTheDocument();
});
