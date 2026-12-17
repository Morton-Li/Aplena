import { useId, useState } from "react";
import { loanFrequencyLabels, loanInterestModeLabels, type LoanDetail } from "../../shared/api/loans";
import { describeError } from "../../shared/formatting/errors";
import { formatMoney } from "../../shared/formatting/finance";
import { LoanActivityTable, type LoanActivity } from "./LoanActivityTable";
import { LoanMetric } from "./LoanMonthCard";

const installmentStates: Record<string, string> = { PENDING: "待还", PARTIAL: "部分归还", OVERDUE: "逾期未还清", PAID: "已还清", SUPERSEDED: "旧版计划" };
const sections = [{ id: "summary", label: "摘要" }, { id: "activity", label: "往来记录" }, { id: "schedule", label: "分期计划" }] as const;
type Section = typeof sections[number]["id"];

export function LoanDetailView({ detail: loanDetail, archiving, archiveError, onEditMetadata, onArchive, onAddAdvance, onAddPayment, onSchedule, onEditActivity, onDeleteActivity }: {
  detail: LoanDetail;
  archiving: boolean;
  archiveError: unknown;
  onEditMetadata: () => void;
  onArchive: () => void;
  onAddAdvance: () => void;
  onAddPayment: () => void;
  onSchedule: () => void;
  onEditActivity: (activity: LoanActivity) => void;
  onDeleteActivity: (activity: LoanActivity) => void;
}) {
  const panelId = useId();
  const [section, setSection] = useState<Section>("summary");
  const loan = loanDetail.loan;
  const advanceLabel = loan.direction === "LENT" ? "追加借出" : "追加借入";
  return <>
    <header className="loan-detail-heading">
      <div>
        <p className="section-label">
          {loan.direction === "BORROWED" ? "我需偿还" : "待他人归还"} · {loan.status === "SETTLED" ? "已结清" : "进行中"}{loan.archived ? " · 已归档" : ""}
        </p>
        <h2>{loan.name}</h2>
        <p>{loan.counterparty} · {loan.opening_only ? "开始跟踪" : "借款发生日"} {loan.started_on}</p>
        {loan.note && <p>{loan.note}</p>}
      </div>
      <div className="loan-actions">
        <button className="button button-secondary" type="button" onClick={onEditMetadata}>编辑资料</button>
        <button className="button button-quiet" type="button" disabled={archiving || (!loan.archived && loan.status !== "SETTLED")} onClick={onArchive}>
          {loan.archived ? "恢复" : "归档"}
        </button>
      </div>
    </header>
    {Boolean(archiveError) && <div className="inline-error" role="alert">{describeError(archiveError)}</div>}
    {loan.plan_review_required && <div className="inline-error" role="alert">计划本金 {formatMoney(loan.scheduled_remaining_principal, loan.currency)} 与剩余本金 {formatMoney(loan.remaining_principal, loan.currency)} 不一致，核对前暂停预算预测。</div>}

    <div className="loan-detail-context" role="region" aria-label="借贷关键状态">
      <span>{loan.direction === "BORROWED" ? "待还本息" : "待收本息"} <strong>{formatMoney(loan.remaining_balance, loan.currency)}</strong></span>
      {loan.remaining_fees !== "0.00" && <span>额外费用 <strong>{formatMoney(loan.remaining_fees, loan.currency)}</strong></span>}
      <span>{loan.direction === "BORROWED" ? "下次待还" : "下次待收"} <strong>{loan.next_due_on ?? "尚未安排"}</strong></span>
      <div className="loan-actions">
        <button className="button button-primary" onClick={onAddPayment} type="button">{loan.direction === "BORROWED" ? "记录还款" : "记录回款"}</button>
        <button className="button button-secondary" onClick={onAddAdvance} type="button">{advanceLabel}</button>
      </div>
      {loan.plan_review_required && <button className="text-button" type="button" onClick={() => setSection("schedule")}>核对分期计划</button>}
    </div>
    {loanDetail.interest_error && <p className="inline-error" role="alert">{describeError(loanDetail.interest_error)}</p>}
    <nav aria-label="借贷详情分区" className="loan-detail-navigation segmented-control">
      {sections.map((item) => <button aria-controls={panelId} aria-pressed={section === item.id} className={section === item.id ? "segment-active" : ""} key={item.id} onClick={() => setSection(item.id)} type="button">{item.label}</button>)}
    </nav>
    <div id={panelId}>
      {section === "summary" && <LoanSummary detail={loanDetail} />}
      {section === "activity" && <section className="report-card loan-section">
        <h3>{loan.direction === "BORROWED" ? "借入与偿还" : "借出与归还"}</h3>
        {loan.opening_only && <p className="chart-note">期初余额 {formatMoney(loan.principal, loan.currency)} 不计入现金流。</p>}
        <LoanActivityTable detail={loanDetail} onEdit={onEditActivity} onDelete={onDeleteActivity} />
      </section>}
      {section === "schedule" && <LoanSchedulePanel detail={loanDetail} onSchedule={onSchedule} />}
    </div>
  </>;
}

function LoanSummary({ detail: { loan, advances } }: { detail: LoanDetail }) {
  const rule = loan.interest;
  return <>
    <section className="loan-metrics" aria-label="借贷余额">
      <LoanMetric label={loan.opening_only ? "期初余额" : "起始本息"} value={loan.principal} currency={loan.currency} />
      {advances.length > 0 && <LoanMetric label="起始本息及追加" value={loan.total_principal} currency={loan.currency} />}
      <LoanMetric label={loan.direction === "BORROWED" ? "累计已还" : "累计收回"} value={loan.paid_amount} currency={loan.currency} />
      {loan.next_due_on && <LoanMetric label="逾期未清" value={loan.plan_review_required ? null : loan.overdue_total} currency={loan.currency} />}
    </section>
    {rule && <p className="chart-note">{loanInterestModeLabels[rule.mode]} · 每{loanFrequencyLabels[rule.frequency]}{rule.mode === "FIXED"
      ? formatMoney(rule.fixedAmount, loan.currency) : rule.ratePercent + "%"} · {rule.startedOn} 起</p>}
  </>;
}

function LoanSchedulePanel({ detail: loanDetail, onSchedule }: { detail: LoanDetail; onSchedule: () => void }) {
  const loan = loanDetail.loan;
  const [showOld, setShowOld] = useState(false);
  const [schedulePage, setSchedulePage] = useState(0);
  const scheduleRows = loanDetail.installments.filter((row) => showOld || !row.superseded);
  const schedulePages = Math.max(1, Math.ceil(scheduleRows.length / 40));
  const currentSchedulePage = Math.min(schedulePage, schedulePages - 1);
  return <>
          <section className="report-card loan-section">
            <div className="loan-section-heading"><h3>分期还款计划</h3><button className="button button-secondary" disabled={loan.archived} onClick={onSchedule} type="button">{loanDetail.versions.length ? "调整后续计划" : "建立还款计划"}</button></div>
            {loanDetail.installments.length === 0 ? <p className="loan-empty-copy">尚未安排分期。</p> : <>
              <label className="loan-checkbox"><input type="checkbox" checked={showOld} onChange={(event) => { setShowOld(event.target.checked); setSchedulePage(0); }} />显示旧版计划</label>
              <div className="table-scroll loan-table-scroll"><table className="data-table"><caption className="sr-only">分期还款明细</caption><thead><tr><th>期次 / 到期日</th><th>本金</th><th>利息</th><th>额外费用</th><th>待结清</th><th>状态</th></tr></thead><tbody>{scheduleRows.slice(currentSchedulePage * 40, currentSchedulePage * 40 + 40).map((row) => <tr key={row.id} className={row.superseded ? "loan-superseded" : ""}><th><span>第 {row.position} 期</span><small>{row.due_on}</small></th><td>{formatMoney(row.principal, loan.currency)}</td><td>{formatMoney(row.interest, loan.currency)}</td><td>{formatMoney(row.fees, loan.currency)}</td><td>{row.superseded ? "—" : formatMoney(row.remaining_total, loan.currency)}</td><td><span className={row.state === "OVERDUE" ? "danger-text" : ""}>{installmentStates[row.state]}</span></td></tr>)}</tbody></table></div>
              {schedulePages > 1 && <div className="loan-pagination"><button className="button button-quiet" type="button" disabled={currentSchedulePage === 0} onClick={() => setSchedulePage(currentSchedulePage - 1)}>上一页</button><span>{currentSchedulePage + 1} / {schedulePages}</span><button className="button button-quiet" type="button" disabled={currentSchedulePage === schedulePages - 1} onClick={() => setSchedulePage(currentSchedulePage + 1)}>下一页</button></div>}
            </>}
          </section>
          {loanDetail.versions.length > 0 && <details className="report-card loan-section"><summary>计划变更记录（{loanDetail.versions.length}）</summary>{loanDetail.versions.map((version) => <p key={version.id}>{version.created_at.slice(0, 10)} · 每 {version.interval_count} {loanFrequencyLabels[version.frequency]} · {version.method === "MANUAL" ? "手动计划" : version.method === "ANNUITY" ? "等额本息" : "等额本金"} · 每期利率 {version.period_rate_percent}%{version.note ? " · " + version.note : ""}</p>)}</details>}
  </>;
}
