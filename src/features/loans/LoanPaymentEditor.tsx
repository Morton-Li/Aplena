import { useMutation } from "@tanstack/react-query";
import { useId, useMemo, useRef, useState } from "react";
import { previewLoanInterest, previewLoanPayment, saveLoanPayment, type LoanAllocation, type LoanDetail, type LoanPayment, type LoanPaymentInput } from "../../shared/api/loans";
import { Dialog } from "../../shared/components/Dialog";
import { Select } from "../../shared/components/Select";
import { formatMoney } from "../../shared/formatting/finance";
import { LoanAllocationTable } from "./LoanAllocationTable";
import { validateAllocations } from "./loanAllocation";
import { LoanEditorError } from "./LoanEditorError";
import { amountPattern, localToday } from "./loanEditorFields";

export function LoanPaymentEditor({ detail, payment, onClose, onSaved }: { detail: LoanDetail; payment?: LoanPayment; onClose: () => void; onSaved: () => Promise<void> }) {
  const form = useId();
  const [id] = useState(() => payment?.id ?? crypto.randomUUID());
  const lock = useRef(false);
  const [occurred, setOccurred] = useState(payment?.occurred_on ?? localToday());
  const [principal, setPrincipal] = useState(payment?.principal ?? "0.00");
  const [interest, setInterest] = useState(payment?.interest ?? "0.00");
  const [fees, setFees] = useState(payment?.fees ?? "0.00");
  const [note, setNote] = useState(payment?.note ?? "");
  // null requests the initial automatic preview. An empty array is a cleared manual draft.
  const [allocations, setAllocations] = useState<LoanAllocation[] | null>(payment?.allocations ?? null);
  const input = (rows: LoanAllocation[]): LoanPaymentInput => ({
    id, loanId: detail.loan.id, expectedUpdatedAt: payment?.updated_at, occurredOn: occurred,
    principal, interest, fees, note: note || undefined, allocations: rows,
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
  const calculatingInterest = useMutation({
    mutationFn: () => previewLoanInterest({ loanId: detail.loan.id, asOf: occurred, excludePaymentId: payment?.id }),
    onSuccess: (result) => { setInterest(result.remaining_interest); setAllocations(null); preview.reset(); mutation.reset(); },
  });
  const busy = mutation.isPending || preview.isPending || calculatingInterest.isPending;
  const close = () => { if (!busy && !lock.current) onClose(); };
  const invalidate = () => { setAllocations(null); preview.reset(); mutation.reset(); calculatingInterest.reset(); };
  const allocationError = allocations && validateAllocations(allocations, { principal, interest, fees });
  const save = () => {
    if (!allocations?.length || allocationError || busy || lock.current) return;
    lock.current = true;
    mutation.mutate(allocations);
  };
  const allocate = (rows: LoanAllocation[]) => {
    if (busy || lock.current) return;
    mutation.reset();
    preview.mutate(rows);
  };
  const installmentOptions = useMemo(() => payment ? [] : [
    { value: "", label: "选择一期，或直接填写实际金额" },
    ...detail.installments.filter((row) => !row.superseded && row.remaining_total !== "0.00")
      .map((row) => ({ value: row.id, label: row.due_on + " · 第" + row.position + "期" })),
  ], [detail.installments, payment]);
  const action = detail.loan.direction === "BORROWED" ? "还款" : "回款";
  return <Dialog eyebrow={detail.loan.name} className="loan-dialog" title={(payment ? "编辑" : "记录") + action} size="wide" onClose={close} footer={<>
    <button className="button button-quiet" disabled={busy} onClick={close} type="button">取消</button>
    <button className="button button-secondary" disabled={busy || Boolean(allocationError)} form={form} type="submit">
      {preview.isPending ? "分配中…" : "预览分配"}
    </button>
    <button className="button button-primary" disabled={busy || !allocations?.length || Boolean(allocationError)} onClick={save} type="button">
      {mutation.isPending ? "保存中…" : "保存实际收付"}
    </button>
  </>}>
    <p className="dialog-intro">按实际金额分别填写本金、利息和费用。预览默认分配到最早期次，也可调整到其他期次；未约定的额外收付单独保留。提前还款后，可调整后续计划。</p>
    <form id={form} className="loan-form" onSubmit={(event) => { event.preventDefault(); if (!allocationError) allocate(allocations ?? []); }}><fieldset disabled={busy}>
      {!payment && <label>按一期待还金额填入（可选）<Select ariaLabel="按一期待还金额填入" value="" onChange={(id) => {
        const row = detail.installments.find((row) => row.id === id);
        if (row) { setPrincipal(row.remaining_principal); setInterest(row.remaining_interest); setFees(row.remaining_fees); invalidate(); }
      }} options={installmentOptions} /></label>}
      <label>实际发生日期<input type="date" required min={detail.loan.started_on} max={localToday()} value={occurred} onChange={(event) => { setOccurred(event.target.value); invalidate(); }} /></label>
      <div className="loan-form-grid">{[{ label: "本金", value: principal, set: setPrincipal }, { label: "利息", value: interest, set: setInterest }, { label: "费用", value: fees, set: setFees }].map((field) => <label key={field.label}>{field.label}（{detail.loan.currency}）<input required inputMode="decimal" pattern={amountPattern} value={field.value} onChange={(event) => { field.set(event.target.value); invalidate(); }} /></label>)}</div>
      {detail.loan.interest && <div className="loan-interest-payment">
        <button className="button button-secondary" type="button" disabled={busy || !occurred} onClick={() => calculatingInterest.mutate()}>{calculatingInterest.isPending ? "计算中…" : "计算并填入利息"}</button>
        <p className="chart-note">计算截至所选发生日期前的待{detail.loan.direction === "BORROWED" ? "付" : "收"}利息，扣除其他已{detail.loan.direction === "BORROWED" ? "付" : "收"}利息；填入后可按实际约定调整。</p>
        {calculatingInterest.data && <p className="chart-note" role="status">应计 {formatMoney(calculatingInterest.data.accrued_interest, detail.loan.currency)}，已{detail.loan.direction === "BORROWED" ? "付" : "收"} {formatMoney(calculatingInterest.data.paid_interest, detail.loan.currency)}，待{detail.loan.direction === "BORROWED" ? "付" : "收"} {formatMoney(calculatingInterest.data.remaining_interest, detail.loan.currency)}。</p>}
      </div>}
      <label>备注（可选）<textarea rows={2} value={note} onChange={(event) => setNote(event.target.value)} /></label>
    </fieldset></form>
    {allocations && <LoanAllocationTable
      title={"本次" + action + "分配"}
      rows={allocations}
      installments={detail.installments}
      editing={Boolean(payment)}
      busy={busy}
      error={allocationError}
      onChange={(rows) => { preview.reset(); mutation.reset(); setAllocations(rows); }}
      onReset={() => allocate([])}
    />}
    <LoanEditorError error={calculatingInterest.error ?? preview.error ?? mutation.error} />
  </Dialog>;
}
