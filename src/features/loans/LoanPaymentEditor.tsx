import { useMutation } from "@tanstack/react-query";
import { useId, useMemo, useRef, useState } from "react";
import { previewLoanPayment, saveLoanPayment, type LoanAllocation, type LoanDetail, type LoanPayment, type LoanPaymentInput } from "../../shared/api/loans";
import { Dialog } from "../../shared/components/Dialog";
import { Select } from "../../shared/components/Select";
import { formatCents, parseCents, sumAmounts } from "../../shared/formatting/amounts";
import { formatMoney } from "../../shared/formatting/finance";
import { LoanAllocationTable } from "./LoanAllocationTable";
import { validateAllocations } from "./loanAllocation";
import { LoanEditorError } from "./LoanEditorError";
import { amountPattern, localToday } from "./loanEditorFields";

export function LoanPaymentEditor({ detail, payment, onClose, onSaved }: { detail: LoanDetail; payment?: LoanPayment; onClose: () => void; onSaved: () => Promise<void> }) {
  const form = useId();
  const { loan } = detail;
  const borrowed = loan.direction === "BORROWED";
  const action = borrowed ? "还款" : "回款";
  const [id] = useState(() => payment?.id ?? crypto.randomUUID());
  const lock = useRef(false);
  const [occurred, setOccurred] = useState(payment?.occurred_on ?? localToday());
  const [amount, setAmount] = useState(payment?.amount ?? "");
  const [extra, setExtra] = useState(payment?.fees ?? "");
  const [note, setNote] = useState(payment?.note ?? "");
  const fees = extra || "0.00";
  const installments = useMemo(() => detail.installments.filter((row) =>
    !row.superseded && row.remaining_total !== "0.00"), [detail.installments]);
  const scheduled = installments.length > 0 || Boolean(payment?.allocations.some((row) => row.installmentId));
  // null permits automatic allocation. An empty array is an explicitly cleared draft.
  const [manual, setManual] = useState<LoanAllocation[] | null>(null);
  const original = payment && amount === payment.amount && fees === payment.fees ? payment.allocations : null;
  const allocations = manual ?? original;
  const allocationError = scheduled && allocations ? validateAllocations(allocations, { amount, fees }) : null;
  const mutation = useMutation({
    mutationFn: async (action: "save" | "adjust") => {
      const draft: LoanPaymentInput = {
        id, loanId: loan.id, expectedUpdatedAt: payment?.updated_at, occurredOn: occurred,
        amount, fees, note: note || undefined, allocations: [],
      };
      let rows = allocations;
      if (!scheduled) rows = [{ installmentId: null, amount, fees }];
      else if (action === "adjust" || rows === null) rows = await previewLoanPayment(draft);
      if (!rows.length) throw new Error("未找到可分配的期次，请核对金额。");
      if (action === "adjust") return rows;
      await saveLoanPayment({ ...draft, allocations: rows });
    },
    onSuccess: (rows) => {
      if (rows) setManual(rows);
      else return onSaved();
    },
    onSettled: () => { lock.current = false; },
  });
  const busy = mutation.isPending;
  const close = () => { if (!busy && !lock.current) onClose(); };
  const changeAmounts = (value: string, extraFees: string) => {
    setAmount(value);
    setExtra(extraFees);
    if (manual?.length === 1) setManual([{ ...manual[0], amount: value, fees: extraFees || "0.00" }]);
    mutation.reset();
  };
  const today = localToday();
  const currentBalance = parseCents(loan.remaining_balance);
  const hasPlannedFees = (parseCents(loan.remaining_fees) ?? 0n) > 0n;
  const paid = parseCents(amount);
  const feeAmount = parseCents(fees);
  const hasAmount = paid !== null && paid >= 0n && feeAmount !== null && feeAmount >= 0n && paid + feeAmount > 0n;
  const submit = (action: "save" | "adjust") => {
    if (busy || lock.current || !hasAmount || (action === "save" && allocationError)) return;
    lock.current = true;
    mutation.mutate(action);
  };
  const showBalance = !payment && occurred === today && currentBalance !== null;
  const installmentOptions = useMemo(() => [
    { value: "", label: "按期次填入金额（可选）" },
    ...installments.map((row) => ({ value: row.id, label: row.due_on + " · 第" + row.position + "期 · " + formatMoney(row.remaining_total, loan.currency) })),
  ], [installments, loan.currency]);

  return <Dialog eyebrow={loan.name} className="loan-dialog" title={(payment ? "编辑" : "记录") + action} size={scheduled ? "wide" : "standard"} onClose={close} footer={<>
    <button className="button button-quiet" disabled={busy} onClick={close} type="button">取消</button>
    <button className="button button-primary" disabled={busy || !hasAmount || Boolean(allocationError)} form={form} type="submit">
      {busy && mutation.variables === "save" ? "保存中…" : "保存" + action}
    </button>
  </>}>
    <form id={form} className="loan-form" onSubmit={(event) => { event.preventDefault(); submit("save"); }}><fieldset disabled={busy}>
      {showBalance && <div className="loan-balance-line">
        <span>{borrowed ? "待还本息" : "待收本息"} <strong>{formatMoney(loan.remaining_balance, loan.currency)}</strong></span>
        {(currentBalance > 0n || hasPlannedFees) && <button className="text-button" type="button" onClick={() => {
          setAmount(loan.remaining_balance!);
          if (hasPlannedFees) setExtra(loan.remaining_fees);
          setManual((current) => current?.length === 0 ? current : null);
          mutation.reset();
        }}>{borrowed ? "全部还清" : "全部收回"}</button>}
      </div>}
      {!payment && scheduled && <Select ariaLabel="按期次填入金额" value="" onChange={(id) => {
        const row = installments.find((row) => row.id === id);
        if (!row) return;
        const value = formatCents(sumAmounts([row.remaining_principal, row.remaining_interest]))!;
        setAmount(value);
        setExtra(row.remaining_fees);
        mutation.reset();
        setManual([{ installmentId: id, amount: value, fees: row.remaining_fees }]);
      }} options={installmentOptions} />}
      <div className="loan-form-grid">
        <label>{action}金额（{loan.currency}）<input autoFocus data-dialog-initial-focus required inputMode="decimal" pattern={amountPattern} value={amount} onChange={(event) => changeAmounts(event.target.value, extra)} /></label>
        <label>额外费用（{loan.currency}）<input inputMode="decimal" pattern={amountPattern} placeholder="可选" value={extra} onChange={(event) => changeAmounts(amount, event.target.value)} /></label>
      </div>
      {paid !== null && feeAmount !== null && (showBalance || feeAmount > 0n) && <div className="loan-balance-line" role="status">
        {feeAmount > 0n && <span>{borrowed ? "合计支付" : "合计收回"} <strong>{formatMoney(formatCents(paid + feeAmount), loan.currency)}</strong></span>}
        {showBalance && (paid > currentBalance
          ? <span className="danger-text">超过当前本息余额</span>
          : <span>{action}后剩余 <strong>{formatMoney(formatCents(currentBalance - paid), loan.currency)}</strong></span>)}
      </div>}
      <label>发生日期<input type="date" required min={loan.started_on} max={today} value={occurred} onChange={(event) => { setOccurred(event.target.value); mutation.reset(); }} /></label>
      {scheduled && !allocations && <div className="loan-balance-line">
        <span>按到期日自动分配</span>
        <button className="text-button" type="button" disabled={!hasAmount} onClick={(event) => {
          if (event.currentTarget.form?.reportValidity()) submit("adjust");
        }}>{busy && mutation.variables === "adjust" ? "分配中…" : "手动分配"}</button>
      </div>}
      <label>备注（可选）<textarea rows={2} value={note} onChange={(event) => setNote(event.target.value)} /></label>
      {payment && !payment.merged_payment && <small>旧记录仅改备注会保留原入账方式。更改金额、日期或分配后按本息合并入账。</small>}
    </fieldset>
      {scheduled && allocations && <LoanAllocationTable
        title={"本次" + action + "分配"}
        rows={allocations}
        installments={detail.installments}
        original={payment?.allocations}
        busy={busy}
        error={allocationError}
        onChange={(rows) => { mutation.reset(); setManual(rows); }}
        onReset={() => submit("adjust")}
      />}
    </form>
    <LoanEditorError error={mutation.error} />
  </Dialog>;
}
