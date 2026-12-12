import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useId, useRef, useState, type FormEvent } from "react";
import { loanFrequencyLabels, loanQueryKeys, previewLoanSchedule, saveLoanSchedule, type LoanDetail, type LoanFrequency, type LoanInstallment, type LoanScheduleInput, type LoanSchedulePreview, type LoanScheduleRow } from "../../shared/api/loans";
import { Dialog } from "../../shared/components/Dialog";
import { Select } from "../../shared/components/Select";
import { isAppError } from "../../shared/formatting/errors";
import { formatMoney } from "../../shared/formatting/finance";
import { LoanEditorError } from "./LoanEditorError";
import { localToday } from "./loanEditorFields";

const pageSize = 40;
const fieldLabels = { due_on: "日期", principal: "本金", interest: "利息", fees: "费用" };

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
  const [preview, setPreview] = useState<LoanSchedulePreview | null>(null);
  const [page, setPage] = useState(0);
  const method = correctPastInstallments ? "MANUAL" : regularMethod;
  const [rows, setRows] = correctPastInstallments ? [correctionRows, setCorrectionRows] : [futureRows, setFutureRows];
  const input = (): LoanScheduleInput => ({
    loanId: detail.loan.id, frequency, intervalCount: Number(interval), firstDate: first, count: Number(count),
    method, periodRatePercent: method === "MANUAL" ? "0" : rate, note: note || undefined, rows: method === "MANUAL" ? rows : [],
    correctPastInstallments: correctPastInstallments || undefined,
  });
  const invalidateStaleDetail = (error: unknown) => {
    if (isAppError(error) && error.error_code === "LOAN_STALE_RECORD") {
      void queryClient.invalidateQueries({ queryKey: loanQueryKeys.detail(detail.loan.id) });
    }
  };
  const mutation = useMutation({
    mutationFn: (reviewed: LoanSchedulePreview) => saveLoanSchedule({ ...input(), expectedPreviewRevision: reviewed.preview_revision }),
    onSuccess: onSaved,
    onError: (error) => { setPreview(null); invalidateStaleDetail(error); },
    onSettled: () => { lock.current = false; },
  });
  const checking = useMutation({
    mutationFn: () => previewLoanSchedule(input()),
    onSuccess: (value) => { setPreview(value); setPage(0); },
    onError: (error) => {
      setPreview(null);
      invalidateStaleDetail(error);
      if (isAppError(error) && error.error_code === "LOAN_PAST_INSTALLMENTS_CORRECTION_REQUIRED") {
        if (!correctionAvailable) {
          const pastRows = detail.installments.filter((row) => !row.superseded && row.due_on < today && row.remaining_principal !== "0.00");
          setCorrectionRows([...pastRows.map(unpaidInstallment), ...futureRows]);
        }
        setCorrectionAvailable(true);
      }
    },
  });
  const busy = mutation.isPending || checking.isPending;
  const close = () => { if (!busy && !lock.current) onClose(); };
  const invalidate = () => { setPreview(null); checking.reset(); mutation.reset(); };
  const changeRow = (index: number, field: keyof LoanScheduleRow, value: string) => {
    setRows((current) => current.map((row, position) => position === index ? { ...row, [field]: value } : row));
    invalidate();
  };
  const addRow = () => {
    setRows((current) => [...current, { due_on: first, principal: "0.00", interest: "0.00", fees: "0.00" }]);
    setPage(Math.floor(rows.length / pageSize));
    invalidate();
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (busy || lock.current) return;
    mutation.reset();
    checking.mutate();
  };
  const save = () => {
    if (!preview?.preview_revision || busy || lock.current) return;
    lock.current = true;
    mutation.mutate(preview);
  };
  const visibleRows = method === "MANUAL" ? rows : preview?.rows ?? [];
  const pages = Math.max(1, Math.ceil(visibleRows.length / pageSize));
  const currentPage = Math.min(page, pages - 1);
  const start = currentPage * pageSize;
  return <Dialog eyebrow={detail.loan.name} title={detail.versions.length ? "调整后续还款计划" : "建立还款计划"}
    size="wide" className="loan-dialog loan-plan-dialog" onClose={close} footer={<>
      <button className="button button-quiet" disabled={busy} onClick={close} type="button">取消</button>
      <button className="button button-secondary" disabled={busy} form={form} type="submit">
        {checking.isPending ? "核对中…" : "预览并核对"}
      </button>
      <button className="button button-primary" disabled={busy || !preview?.preview_revision} onClick={save} type="button">
        {mutation.isPending ? "保存中…" : "保存计划"}
      </button>
    </>}>
    <p className="dialog-intro">支持日、月、季度、年。短月取月末，后续恢复原始日；不自动顺延节假日。默认保留已过去的期次，未来计划按新版本接续。</p>
    <form id={form} className="loan-form" onSubmit={submit}><fieldset disabled={busy}>
      {correctionAvailable && <label className="loan-checkbox">
        <input type="checkbox" checked={correctPastInstallments} onChange={(event) => { setCorrectPastInstallments(event.target.checked); setPage(0); invalidate(); }} />
        更正逾期未清偿期次
      </label>}
      {correctPastInstallments && <p className="dialog-intro">请逐期核对更正后的未付本金、利息及费用。本次替换仍有未还本金的逾期期次及待调整的未来期次，保留旧版计划和已记录的实际收付。待安排本金 {formatMoney(detail.loan.remaining_principal, detail.loan.currency)}。</p>}
      <div className="loan-form-grid">
        <label>周期单位<Select ariaLabel="周期单位" value={frequency} onChange={(value) => { setFrequency(value as LoanFrequency); invalidate(); }} options={Object.entries(loanFrequencyLabels).map(([value, label]) => ({ value, label }))} /></label>
        <label>每隔几个周期<input type="number" required min="1" max="10000" step="1" value={interval} onChange={(event) => { setInterval(event.target.value); invalidate(); }} /></label>
        <label>生成方式<Select ariaLabel="生成方式" value={method} disabled={correctPastInstallments} onChange={(value) => { setMethod(value as LoanScheduleInput["method"]); invalidate(); }} options={[{ value: "EQUAL_PRINCIPAL", label: "等额本金（0 利率可用于无息分期）" }, { value: "ANNUITY", label: "等额本息" }, { value: "MANUAL", label: "手动逐期指定" }]} /></label>
        {method !== "MANUAL" && <>
          <label>首次还款日<input type="date" required value={first} min={detail.versions.length ? today : detail.loan.started_on} onChange={(event) => { setFirst(event.target.value); invalidate(); }} /></label>
          <label>期数<input type="number" required min="1" max="10000" step="1" value={count} onChange={(event) => { setCount(event.target.value); invalidate(); }} /></label>
          <label>分期约定每期利率（%）<input required inputMode="decimal" pattern="[0-9]+([.][0-9]{1,8})?" value={rate} onChange={(event) => { setRate(event.target.value); invalidate(); }} /><small>对应每 {interval} {loanFrequencyLabels[frequency]}，不是年利率。按实际天数计息时使用手动计划；这里的约定利息不会被实际利息估算自动改写。</small></label>
        </>}
      </div>
      <label>变更说明（可选）<input value={note} onChange={(event) => { setNote(event.target.value); invalidate(); }} placeholder="例如提前还款后重排、约定延期" /></label>
    </fieldset></form>
    {preview && <div className="success-banner" role="status">本次安排本金 {formatMoney(preview.principal_to_schedule, detail.loan.currency)}。{preview.corrected_past_count > 0 ? `替换 ${preview.corrected_past_count} 个逾期未清偿期次，` : ""}保留 {preview.preserved_count} 个现有期次，生成 {preview.rows.length} 个新期次。</div>}
    {method === "MANUAL" && <div className="loan-actions">
      <button className="button button-secondary" type="button" disabled={busy} onClick={addRow}>添加一期</button>
      <small>按日期递增排列。本金合计须与本次可安排本金一致。提前结清后可清空未来未履行的计划。</small>
    </div>}
    {visibleRows.length > 0 && <div className="table-scroll loan-table-scroll">
      <table className="data-table loan-edit-table">
        <caption className="sr-only">待保存的还款计划</caption>
        <thead><tr>
          <th>期次</th><th>还款日期</th><th>本金</th><th>利息</th><th>费用</th>{method === "MANUAL" && <th>操作</th>}
        </tr></thead>
        <tbody>{visibleRows.slice(start, start + pageSize).map((row, index) => {
          const position = start + index;
          return <tr key={position}>
            <th>{position + 1}</th>
            {(["due_on", "principal", "interest", "fees"] as const).map((field) => <td key={field}>
              {method === "MANUAL" ? <input
                aria-label={"第" + (position + 1) + "期" + fieldLabels[field]}
                disabled={busy} type={field === "due_on" ? "date" : "text"}
                inputMode={field === "due_on" ? undefined : "decimal"}
                value={row[field]} onChange={(event) => changeRow(position, field, event.target.value)}
              /> : field === "due_on" ? row[field] : formatMoney(row[field], detail.loan.currency)}
            </td>)}
            {method === "MANUAL" && <td>
              <button className="text-button danger-text" type="button" disabled={busy}
                onClick={() => { setRows((value) => value.filter((_, index) => index !== position)); invalidate(); }}>
                移除此期
              </button>
            </td>}
          </tr>;
        })}</tbody>
      </table>
    </div>}
    {pages > 1 && <div className="loan-pagination">
      <button className="button button-quiet" type="button" disabled={currentPage === 0} onClick={() => setPage(currentPage - 1)}>上一页</button>
      <span>{currentPage + 1} / {pages}</span>
      <button className="button button-quiet" type="button" disabled={currentPage === pages - 1} onClick={() => setPage(currentPage + 1)}>下一页</button>
    </div>}
    {preview && method !== "MANUAL" && <button className="text-button" type="button" disabled={busy} onClick={() => { setRows(preview.rows); setMethod("MANUAL"); invalidate(); }}>在此结果上手动调整本金、利息或日期</button>}
    {preview && !preview.preview_revision && <div className="inline-error" role="alert">预览缺少版本，请重新预览并核对。</div>}
    {isAppError(mutation.error) && mutation.error.error_code === "LOAN_STALE_RECORD"
      ? <div className="inline-error" role="alert">日期或合同记录已变更，请重新预览并核对最新期次。</div>
      : <LoanEditorError error={checking.error ?? mutation.error} />}
  </Dialog>;
}
