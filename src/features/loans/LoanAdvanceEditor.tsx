import { useMutation } from "@tanstack/react-query";
import { useId, useRef, useState, type FormEvent } from "react";
import { saveLoanAdvance, type Loan, type LoanAdvance } from "../../shared/api/loans";
import { Dialog } from "../../shared/components/Dialog";
import { LoanEditorError } from "./LoanEditorError";
import { amountPattern, localToday } from "./loanEditorFields";

export function LoanAdvanceEditor({ loan, advance, onClose, onSaved }: {
  loan: Loan; advance?: LoanAdvance; onClose: () => void; onSaved: () => Promise<void>;
}) {
  const form = useId();
  const [id] = useState(() => advance?.id ?? crypto.randomUUID());
  const lock = useRef(false);
  const [occurredOn, setOccurredOn] = useState(() => advance?.occurred_on ?? localToday());
  const [principal, setPrincipal] = useState(advance?.principal ?? "");
  const [note, setNote] = useState(advance?.note ?? "");
  const mutation = useMutation({
    mutationFn: () => saveLoanAdvance({ id, loanId: loan.id, expectedUpdatedAt: advance?.updated_at, occurredOn, principal, note: note || undefined }),
    onSuccess: onSaved,
    onSettled: () => { lock.current = false; },
  });
  const close = () => { if (!lock.current) onClose(); };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (lock.current) return;
    lock.current = true;
    mutation.mutate();
  };
  const action = loan.direction === "BORROWED" ? "追加借入" : "追加借出";
  return <Dialog eyebrow={loan.name} className="loan-dialog" title={advance ? `编辑${action}` : action} onClose={close} footer={<>
    <button className="button button-quiet" disabled={mutation.isPending} onClick={close} type="button">取消</button>
    <button className="button button-primary" disabled={mutation.isPending} form={form} type="submit">{mutation.isPending ? "保存中…" : "保存"}</button>
  </>}>
    <p className="dialog-intro">追加款增加合同本金，并记入发生月的本金现金{loan.direction === "BORROWED" ? "流入" : "流出"}。如已安排分期，请核对后续计划。</p>
    <form id={form} className="loan-form" onSubmit={submit}><fieldset disabled={mutation.isPending}>
      <label>追加本金（{loan.currency}）<input autoFocus data-dialog-initial-focus required inputMode="decimal" pattern={amountPattern} value={principal} onChange={(event) => setPrincipal(event.target.value)} /></label>
      <label>发生日期<input required type="date" min={loan.started_on} max={localToday()} value={occurredOn} onChange={(event) => setOccurredOn(event.target.value)} /></label>
      <label>备注（可选）<textarea rows={3} value={note} onChange={(event) => setNote(event.target.value)} /></label>
    </fieldset></form>
    <LoanEditorError error={mutation.error} />
  </Dialog>;
}
