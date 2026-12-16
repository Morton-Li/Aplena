import { useMutation } from "@tanstack/react-query";
import { useId, useRef, useState, type FormEvent } from "react";
import { createLoan, updateLoanMetadata, type Loan, type LoanDirection } from "../../shared/api/loans";
import { formatCents, parseCents } from "../../shared/formatting/amounts";
import { formatMoney } from "../../shared/formatting/finance";
import { Dialog } from "../../shared/components/Dialog";
import { Select } from "../../shared/components/Select";
import { LoanInterestFields } from "./LoanInterestFields";
import { interestDraft, interestRule } from "./loanInterest";
import { LoanEditorError } from "./LoanEditorError";
import { amountPattern, localToday } from "./loanEditorFields";

export function LoanEditor({ loan, direction, currency, onClose, onSaved }: {
  loan?: Loan; direction: LoanDirection; currency: string; onClose: () => void; onSaved: (loan?: Loan) => Promise<void>;
}) {
  const form = useId();
  const [id] = useState(() => crypto.randomUUID());
  const lock = useRef(false);
  const [name, setName] = useState(loan?.name ?? "");
  const [counterparty, setCounterparty] = useState(loan?.counterparty ?? "");
  const [selectedDirection, setDirection] = useState<LoanDirection>(loan?.direction ?? direction);
  const [principal, setPrincipal] = useState("");
  const [initialInterest, setInitialInterest] = useState("");
  const base = parseCents(principal);
  const accrued = parseCents(initialInterest || "0");
  const [started, setStarted] = useState(loan?.started_on ?? localToday());
  const [openingOnly, setOpeningOnly] = useState(true);
  const [note, setNote] = useState(loan?.note ?? "");
  const [interest, setInterest] = useState(() => interestDraft(loan?.interest));
  const mutation = useMutation({
    mutationFn: async () => {
      const rule = interestRule(interest, started);
      if (loan) { await updateLoanMetadata({ id: loan.id, name, counterparty, note: note || undefined, archived: loan.archived, interest: { rule } }); return undefined; }
      return createLoan({ id, name, counterparty, direction: selectedDirection, principal, initialInterest: initialInterest || undefined, startedOn: started, openingOnly, note: note || undefined, interest: rule });
    },
    onSuccess: onSaved,
    onSettled: () => { lock.current = false; },
  });
  const close = () => { if (!lock.current) onClose(); };
  const submit = (event: FormEvent) => { event.preventDefault(); if (!lock.current) { lock.current = true; mutation.mutate(); } };
  return <Dialog eyebrow={loan?.name} className="loan-dialog" title={loan ? "编辑借贷资料" : "新建借贷"} onClose={close} footer={<>
    <button className="button button-quiet" disabled={mutation.isPending} onClick={close} type="button">取消</button>
    <button className="button button-primary" disabled={mutation.isPending} form={form} type="submit">
      {mutation.isPending ? "保存中…" : "保存"}
    </button>
  </>}>
    <form id={form} className="loan-form" onSubmit={submit}><fieldset disabled={mutation.isPending}>
      {!loan && <div className="loan-form-grid">
        <label>借贷方向<Select ariaLabel="借贷方向" value={selectedDirection} onChange={(value) => setDirection(value as LoanDirection)} options={[{ value: "BORROWED", label: "我向他人借款" }, { value: "LENT", label: "我借给别人" }]} /></label>
        <label>记录起点<Select ariaLabel="记录起点" value={openingOnly ? "OPENING" : "FULL"} onChange={(value) => setOpeningOnly(value === "OPENING")} options={[{ value: "OPENING", label: "从现有余额开始" }, { value: "FULL", label: "从借款日开始" }]} /></label>
      </div>}
      <div className="loan-form-grid">
        <label>名称<input autoFocus data-dialog-initial-focus required maxLength={200} value={name} onChange={(event) => setName(event.target.value)} placeholder="例如住房贷款、借给张三" /></label>
        <label>{selectedDirection === "BORROWED" ? "贷款方 / 出借人" : "借款人"}<input required maxLength={200} value={counterparty} onChange={(event) => setCounterparty(event.target.value)} /></label>
      </div>
      {!loan && <>
        <div className="loan-form-grid">
          <label>{openingOnly ? "期初剩余本金" : "实际借款本金"}（{currency}）<input required inputMode="decimal" pattern={amountPattern} value={principal} onChange={(event) => setPrincipal(event.target.value)} /></label>
          <label>已计利息（{currency}）<input inputMode="decimal" placeholder="可选" pattern={amountPattern} value={initialInterest} onChange={(event) => setInitialInterest(event.target.value)} /></label>
        </div>
        {base !== null && accrued !== null && accrued > 0n && <div className="loan-balance-line" role="status">起始本息 <strong>{formatMoney(formatCents(base + accrued), currency)}</strong></div>}
        <label>{openingOnly ? "开始跟踪日期" : "借款发生日期"}<input required type="date" max={localToday()} value={started} onChange={(event) => setStarted(event.target.value)} />
          <small>{openingOnly ? "期初余额不计入现金流。" : "仅本金计入当月现金流。"}</small>
        </label>
      </>}
      <LoanInterestFields value={interest} onChange={setInterest} currency={currency} started={started} today={localToday()} />
      {loan && (loan.interest || interest.enabled) && <p className="dialog-intro">修改计息规则会重算利息，保留已记收付和分期计划。</p>}
      <label>备注（可选）<textarea rows={2} value={note} onChange={(event) => setNote(event.target.value)} /></label>
    </fieldset></form>
    <LoanEditorError error={mutation.error} />
  </Dialog>;
}
