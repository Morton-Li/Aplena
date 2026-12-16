import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useId, useRef, useState } from "react";
import { loanFrequencyLabels, loanQueryKeys, previewLoanSchedule, saveLoanSchedule, type LoanDetail, type LoanFrequency, type LoanInstallment, type LoanScheduleInput, type LoanScheduleRow } from "../../shared/api/loans";
import { Dialog } from "../../shared/components/Dialog";
import { Select } from "../../shared/components/Select";
import { isAppError } from "../../shared/formatting/errors";
import { formatMoney } from "../../shared/formatting/finance";
import { LoanEditorError } from "./LoanEditorError";
import { localToday } from "./loanEditorFields";

const pageSize = 40;
const fieldLabels = { due_on: "日期", principal: "本金", interest: "利息", fees: "额外费用" };

function unpaidInstallment(row: LoanInstallment): LoanScheduleRow {
  return { due_on: row.due_on, principal: row.remaining_principal, interest: row.remaining_interest, fees: row.remaining_fees };
}

export function LoanScheduleEditor({ detail, onClose, onSaved }: { detail: LoanDetail; onClose: () => void; onSaved: () => Promise<void> }) {
  const form = useId();
  const queryClient = useQueryClient();
  const lock = useRef(false);
  const today = localToday();
  const [frequency, setFrequency] = useState<LoanFrequency>(detail.versions[0]?.frequency ?? "MONTH");
  const [interval, setInterval] = useState(String(detail.versions[0]?.interval_count ?? 1));
  const [first, setFirst] = useState(today > detail.loan.started_on ? today : detail.loan.started_on);
  const [count, setCount] = useState("12");
  const [regularMethod, setMethod] = useState<LoanScheduleInput["method"]>("EQUAL_PRINCIPAL");
  const [rate, setRate] = useState("0");
  const [note, setNote] = useState("");
  const [futureRows, setFutureRows] = useState<LoanScheduleRow[]>(() => detail.installments.filter((row) => !row.superseded && row.due_on >= today && row.remaining_total !== "0.00").map(unpaidInstallment));
  const [correctionAvailable, setCorrectionAvailable] = useState(false);
  const [correctPastInstallments, setCorrectPastInstallments] = useState(false);
  const [correctionRows, setCorrectionRows] = useState<LoanScheduleRow[]>([]);
  const [page, setPage] = useState(0);
  const method = correctPastInstallments ? "MANUAL" : regularMethod;
  const [rows, setRows] = correctPastInstallments ? [correctionRows, setCorrectionRows] : [futureRows, setFutureRows];
  const input = (): LoanScheduleInput => ({
    loanId: detail.loan.id, frequency, intervalCount: Number(interval), firstDate: first, count: Number(count),
    method, periodRatePercent: method === "MANUAL" ? "0" : rate, note: note || undefined, rows: method === "MANUAL" ? rows : [],
    correctPastInstallments: correctPastInstallments || undefined,
  });
  const mutation = useMutation({
    mutationFn: async (action: "save" | "adjust") => {
      const draft = input();
      const plan = await previewLoanSchedule(draft);
      if (action === "adjust") return plan.rows;
      if (!plan.preview_revision) throw new Error("未获取到计划版本，请重新保存。");
      await saveLoanSchedule({ ...draft, expectedPreviewRevision: plan.preview_revision });
    },
    onSuccess: (generated) => {
      if (!generated) return onSaved();
      setFutureRows(generated);
      setMethod("MANUAL");
      setPage(0);
    },
    onError: (error) => {
      if (!isAppError(error)) return;
      if (error.error_code === "LOAN_STALE_RECORD") {
        setCorrectPastInstallments(false);
        void queryClient.invalidateQueries({ queryKey: loanQueryKeys.detail(detail.loan.id) });
      }
      if (error.error_code === "LOAN_PAST_INSTALLMENTS_CORRECTION_REQUIRED") {
        if (!correctionAvailable) {
          const pastRows = detail.installments.filter((row) => !row.superseded && row.due_on < today && row.remaining_principal !== "0.00");
          setCorrectionRows([...pastRows.map(unpaidInstallment), ...futureRows]);
        }
        setCorrectionAvailable(true);
      }
    },
    onSettled: () => { lock.current = false; },
  });
  const busy = mutation.isPending;
  const close = () => { if (!busy && !lock.current) onClose(); };
  const invalidate = mutation.reset;
  const changeRow = (index: number, field: keyof LoanScheduleRow, value: string) => {
    setRows((current) => current.map((row, position) => position === index ? { ...row, [field]: value } : row));
    invalidate();
  };
  const addRow = () => {
    setRows((current) => [...current, { due_on: first, principal: "0.00", interest: "0.00", fees: "0.00" }]);
    setPage(Math.floor(rows.length / pageSize));
    invalidate();
  };
  const submit = (action: "save" | "adjust") => {
    if (busy || lock.current) return;
    lock.current = true;
    mutation.mutate(action);
  };
  const pages = Math.max(1, Math.ceil(rows.length / pageSize));
  const currentPage = Math.min(page, pages - 1);
  const start = currentPage * pageSize;
  return <Dialog eyebrow={detail.loan.name} title={detail.versions.length ? "调整后续还款计划" : "建立还款计划"}
    size="wide" className="loan-dialog loan-plan-dialog" onClose={close} footer={<>
      <button className="button button-quiet" disabled={busy} onClick={close} type="button">取消</button>
      <button className="button button-primary" disabled={busy} form={form} type="submit">
        {busy && mutation.variables === "save" ? "保存中…" : "保存计划"}
      </button>
    </>}>
    {method !== "MANUAL" && <p className="dialog-intro">短月取月末，之后恢复原日期。节假日不顺延。</p>}
    <form id={form} className="loan-form" onSubmit={(event) => { event.preventDefault(); submit("save"); }}><fieldset disabled={busy}>
      {correctionAvailable && <label className="loan-checkbox">
        <input type="checkbox" checked={correctPastInstallments} onChange={(event) => { setCorrectPastInstallments(event.target.checked); setPage(0); invalidate(); }} />
        更正逾期未清偿期次
      </label>}
      {correctPastInstallments && <p className="dialog-intro">待安排本金 {formatMoney(detail.loan.remaining_principal, detail.loan.currency)}。更正后保留旧计划和收付记录。</p>}
      <div className="loan-form-grid">
        <label>周期单位<Select ariaLabel="周期单位" value={frequency} onChange={(value) => { setFrequency(value as LoanFrequency); invalidate(); }} options={Object.entries(loanFrequencyLabels).map(([value, label]) => ({ value, label }))} /></label>
        <label>每隔几个周期<input type="number" required min="1" max="10000" step="1" value={interval} onChange={(event) => { setInterval(event.target.value); invalidate(); }} /></label>
        <label>生成方式<Select ariaLabel="生成方式" value={method} disabled={correctPastInstallments} onChange={(value) => { setMethod(value as LoanScheduleInput["method"]); invalidate(); }} options={[{ value: "EQUAL_PRINCIPAL", label: "等额本金" }, { value: "ANNUITY", label: "等额本息" }, { value: "MANUAL", label: "手动逐期指定" }]} /></label>
        {method !== "MANUAL" && <>
          <label>首次还款日<input type="date" required value={first} min={detail.versions.length ? today : detail.loan.started_on} onChange={(event) => { setFirst(event.target.value); invalidate(); }} /></label>
          <label>期数<input type="number" required min="1" max="10000" step="1" value={count} onChange={(event) => { setCount(event.target.value); invalidate(); }} /></label>
          <label>每期利率（%）<input required inputMode="decimal" pattern="[0-9]+([.][0-9]{1,8})?" value={rate} onChange={(event) => { setRate(event.target.value); invalidate(); }} /><small>每 {interval} {loanFrequencyLabels[frequency]}为一期，无息填 0。按天计息请手动分期。</small></label>
        </>}
      </div>
      {method !== "MANUAL" && <div className="loan-actions">
        <button className="text-button" type="button" onClick={(event) => {
          if (event.currentTarget.form?.reportValidity()) submit("adjust");
        }}>{busy && mutation.variables === "adjust" ? "生成中…" : "手动调整分期"}</button>
      </div>}
      <label>变更说明（可选）<input value={note} onChange={(event) => { setNote(event.target.value); invalidate(); }} placeholder="例如提前还款后重排、约定延期" /></label>
    </fieldset></form>
    {method === "MANUAL" && <section className="loan-edit-section">
      <div className="loan-actions">
        <button className="button button-secondary" type="button" disabled={busy} onClick={addRow}>添加一期</button>
        <small>日期须递增，本金合计须等于待安排本金。提前结清可清空后续计划。</small>
      </div>
      {rows.length > 0 && <div className="table-scroll loan-table-scroll">
        <table className="data-table loan-edit-table">
          <caption className="sr-only">待保存的还款计划</caption>
          <thead><tr>
            <th>期次</th><th>还款日期</th><th>本金</th><th>利息</th><th>额外费用</th><th>操作</th>
          </tr></thead>
          <tbody>{rows.slice(start, start + pageSize).map((row, index) => {
            const position = start + index;
            return <tr key={position}>
              <th>{position + 1}</th>
              {(["due_on", "principal", "interest", "fees"] as const).map((field) => <td key={field}>
                <input form={form}
                  aria-label={"第" + (position + 1) + "期" + fieldLabels[field]}
                  disabled={busy} type={field === "due_on" ? "date" : "text"}
                  inputMode={field === "due_on" ? undefined : "decimal"}
                  value={row[field]} onChange={(event) => changeRow(position, field, event.target.value)}
                />
              </td>)}
              <td>
                <button className="text-button danger-text" type="button" disabled={busy}
                  onClick={() => { setRows((value) => value.filter((_, index) => index !== position)); invalidate(); }}>
                  移除此期
                </button>
              </td>
            </tr>;
          })}</tbody>
        </table>
      </div>}
      {pages > 1 && <div className="loan-pagination">
        <button className="button button-quiet" type="button" disabled={currentPage === 0} onClick={() => setPage(currentPage - 1)}>上一页</button>
        <span>{currentPage + 1} / {pages}</span>
        <button className="button button-quiet" type="button" disabled={currentPage === pages - 1} onClick={() => setPage(currentPage + 1)}>下一页</button>
      </div>}
    </section>}
    {isAppError(mutation.error) && mutation.error.error_code === "LOAN_STALE_RECORD"
      ? <div className="inline-error" role="alert">日期或借贷记录已变更，请核对后重新保存。</div>
      : <LoanEditorError error={mutation.error} />}
  </Dialog>;
}
