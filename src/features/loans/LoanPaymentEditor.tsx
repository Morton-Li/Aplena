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
  // null needs a preview. An empty array means the user cleared every allocation.
  const [allocations, setAllocations] = useState<LoanAllocation[] | null>(payment?.allocations ?? null);
  const input = (rows: LoanAllocation[]): LoanPaymentInput => ({
    id, loanId: loan.id, expectedUpdatedAt: payment?.updated_at, occurredOn: occurred,
    amount, fees, note: note || undefined, allocations: rows,
  });
  const mutation = useMutation({
    mutationFn: (rows: LoanAllocation[]) => saveLoanPayment(input(rows)),
    onSuccess: onSaved,
    onSettled: () => { lock.current = false; },
  });
  const preview = useMutation({
    mutationFn: (rows: LoanAllocation[]) => previewLoanPayment(input(rows)),
    onSuccess: setAllocations,
  });
  const busy = mutation.isPending || preview.isPending;
  const close = () => { if (!busy && !lock.current) onClose(); };
  const invalidate = () => { setAllocations(null); preview.reset(); mutation.reset(); };
  const allocationError = scheduled && allocations ? validateAllocations(allocations, { amount, fees }) : null;
  const allocate = (rows: LoanAllocation[]) => {
    if (busy || lock.current) return;
    mutation.reset();
    preview.mutate(rows);
  };
  const save = () => {
    if (busy || lock.current || allocationError) return;
    const rows = scheduled ? allocations : [{ installmentId: null, amount, fees }];
    if (!rows?.length) return;
    lock.current = true;
    mutation.mutate(rows);
  };
  const today = localToday();
  const currentBalance = parseCents(loan.remaining_balance);
  const hasPlannedFees = (parseCents(loan.remaining_fees) ?? 0n) > 0n;
  const paid = parseCents(amount);
  const feeAmount = parseCents(fees);
  const showBalance = !payment && occurred === today && currentBalance !== null;
  const installmentOptions = useMemo(() => [
    { value: "", label: "按期次填入金额（可选）" },
    ...installments.map((row) => ({ value: row.id, label: row.due_on + " · 第" + row.position + "期 · " + formatMoney(row.remaining_total, loan.currency) })),
  ], [installments, loan.currency]);

  return <Dialog eyebrow={loan.name} className="loan-dialog" title={(payment ? "编辑" : "记录") + action} size={scheduled ? "wide" : "standard"} onClose={close} footer={<>
    <button className="button button-quiet" disabled={busy} onClick={close} type="button">取消</button>
    {scheduled && <button className="button button-secondary" disabled={busy || Boolean(allocationError)} form={form} type="submit">
      {preview.isPending ? "分配中…" : "预览分配"}
    </button>}
    <button className="button button-primary" disabled={busy || (scheduled && (!allocations?.length || Boolean(allocationError)))} form={form}
      type={scheduled ? "button" : "submit"} onClick={scheduled ? save : undefined}>
      {mutation.isPending ? "保存中…" : "保存" + action}
    </button>
  </>}>
    <form id={form} className="loan-form" onSubmit={(event) => {
      event.preventDefault();
      if (scheduled) { if (!allocationError) allocate(allocations ?? []); }
      else save();
    }}><fieldset disabled={busy}>
      {showBalance && <div className="loan-balance-line">
        <span>{borrowed ? "待还本息" : "待收本息"} <strong>{formatMoney(loan.remaining_balance, loan.currency)}</strong></span>
        {(currentBalance > 0n || hasPlannedFees) && <button className="text-button" type="button" onClick={() => {
          setAmount(loan.remaining_balance!);
          if (hasPlannedFees) setExtra(loan.remaining_fees);
          invalidate();
        }}>{borrowed ? "全部还清" : "全部收回"}</button>}
      </div>}
      {!payment && scheduled && <Select ariaLabel="按期次填入金额" value="" onChange={(id) => {
        const row = installments.find((row) => row.id === id);
        if (!row) return;
        const value = formatCents(sumAmounts([row.remaining_principal, row.remaining_interest]))!;
        setAmount(value);
        setExtra(row.remaining_fees);
        invalidate();
        setAllocations([{ installmentId: id, amount: value, fees: row.remaining_fees }]);
      }} options={installmentOptions} />}
      <div className="loan-form-grid">
        <label>{action}金额（{loan.currency}）<input autoFocus data-dialog-initial-focus required inputMode="decimal" pattern={amountPattern} value={amount} onChange={(event) => { setAmount(event.target.value); invalidate(); }} /></label>
        <label>额外费用（{loan.currency}）<input inputMode="decimal" pattern={amountPattern} placeholder="可选" value={extra} onChange={(event) => { setExtra(event.target.value); invalidate(); }} /></label>
      </div>
      {paid !== null && feeAmount !== null && (showBalance || feeAmount > 0n) && <div className="loan-balance-line" role="status">
        {feeAmount > 0n && <span>{borrowed ? "合计支付" : "合计收回"} <strong>{formatMoney(formatCents(paid + feeAmount), loan.currency)}</strong></span>}
        {showBalance && (paid > currentBalance
          ? <span className="danger-text">超过当前本息余额</span>
          : <span>{action}后剩余 <strong>{formatMoney(formatCents(currentBalance - paid), loan.currency)}</strong></span>)}
      </div>}
      <label>发生日期<input type="date" required min={loan.started_on} max={today} value={occurred} onChange={(event) => { setOccurred(event.target.value); invalidate(); }} /></label>
      <label>备注（可选）<textarea rows={2} value={note} onChange={(event) => setNote(event.target.value)} /></label>
      {payment && !payment.merged_payment && <small>旧记录仅改备注会保留原入账方式。更改金额、日期或分配后按本息合并入账。</small>}
    </fieldset></form>
    {scheduled && allocations && <LoanAllocationTable
      title={"本次" + action + "分配"}
      rows={allocations}
      installments={detail.installments}
      original={payment?.allocations}
      busy={busy}
      error={allocationError}
      onChange={(rows) => { preview.reset(); mutation.reset(); setAllocations(rows); }}
      onReset={() => allocate([])}
    />}
    <LoanEditorError error={preview.error ?? mutation.error} />
  </Dialog>;
}
