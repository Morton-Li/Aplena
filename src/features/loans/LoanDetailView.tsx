import { useId, useState } from "react";
import { loanFrequencyLabels, loanInterestModeLabels, type LoanDetail } from "../../shared/api/loans";
import { describeError } from "../../shared/formatting/errors";
import { formatMoney } from "../../shared/formatting/finance";
import { LoanActivityTable, type LoanActivity } from "./LoanActivityTable";
import { LoanMetric } from "./LoanMonthCard";

const installmentStates: Record<string, string> = { PENDING: "待还", PARTIAL: "部分归还", OVERDUE: "逾期未还清", PAID: "已还清", SUPERSEDED: "旧版计划" };
const sections = [{ id: "summary", label: "摘要" }, { id: "activity", label: "本金与收付" }, { id: "schedule", label: "分期计划" }] as const;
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
        <p>{loan.counterparty} · {loan.opening_only ? "期初剩余本金" : "借款发生日"} {loan.started_on}</p>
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
          {loan.plan_review_required && <div className="inline-error" role="alert">当前计划未还本金 {formatMoney(loan.scheduled_remaining_principal, loan.currency)} 与剩余本金 {formatMoney(loan.remaining_principal, loan.currency)} 不一致。请核对本金往来或调整后续计划；核对前暂停预算预测。</div>}

    <div className="loan-detail-context" role="region" aria-label="借贷关键状态">
      <span>剩余本金 <strong>{formatMoney(loan.remaining_principal, loan.currency)}</strong></span>
      <span>{loan.direction === "BORROWED" ? "下次待还" : "下次待收"} <strong>{loan.next_due_on ?? "尚未安排"}</strong></span>
      {loan.plan_review_required && <button className="text-button" type="button" onClick={() => setSection("schedule")}>核对分期计划</button>}
    </div>
    <nav aria-label="借贷详情分区" className="loan-detail-navigation segmented-control">
      {sections.map((item) => <button aria-controls={panelId} aria-pressed={section === item.id} className={section === item.id ? "segment-active" : ""} key={item.id} onClick={() => setSection(item.id)} type="button">{item.label}</button>)}
    </nav>
    <div id={panelId}>
      {section === "summary" && <>
        <LoanSummary detail={loanDetail} />
        <div className="loan-actions"><button className="button button-primary" onClick={() => setSection("activity")} type="button">查看本金与收付</button><button className="button button-secondary" onClick={() => setSection("schedule")} type="button">查看分期计划</button></div>
      </>}
      {section === "activity" && <>
          <section className="report-card loan-section">
            <div className="loan-section-heading"><h3>{loan.direction === "BORROWED" ? "借入与偿还" : "借出与归还"}</h3><div className="loan-actions">
              <button className="button button-secondary" onClick={onAddAdvance} type="button">{advanceLabel}</button>
              <button className="button button-primary" onClick={onAddPayment} type="button">{loan.direction === "BORROWED" ? "记录还款" : "记录回款"}</button>
            </div></div>
            <p className="chart-note">{loan.opening_only
              ? `期初剩余本金 ${formatMoney(loan.principal, loan.currency)} 不计入现金流，仅列示后续往来。`
              : "首笔本金计入发生月现金流，不能在此修改。"}利息和费用按实际收付记录，并同步计入月度收支。</p>
            <LoanActivityTable detail={loanDetail} onEdit={onEditActivity} onDelete={onDeleteActivity} />
          </section>

      </>}
      {section === "schedule" && <>
        <LoanSchedulePanel detail={loanDetail} onSchedule={onSchedule} />

      </>}
    </div>
  </>;
}

function LoanSummary({ detail: loanDetail }: { detail: LoanDetail }) {
  const loan = loanDetail.loan;
  return <>
          <section className="loan-metrics" aria-label="借贷余额">
            <LoanMetric label={loan.opening_only ? "期初本金" : "初始借款本金"} value={loan.principal} currency={loan.currency} />
            {loanDetail.advances.length > 0 && <LoanMetric label="累计本金（含追加）" value={loan.total_principal} currency={loan.currency} />}
            <LoanMetric label="已归还本金" value={loan.paid_principal} currency={loan.currency} />
            <LoanMetric label="剩余本金" value={loan.remaining_principal} currency={loan.currency} />
            <LoanMetric label="分期约定剩余利息及费用" value={loan.remaining_charges} currency={loan.currency} />
            <LoanMetric label="逾期未还清" value={loan.plan_review_required ? null : loan.overdue_total} currency={loan.currency} />
          </section>
          {loan.interest && <section className="report-card loan-section loan-interest-summary" aria-label="实际利息估算">
            <div className="loan-section-heading"><h3>实际利息估算</h3><span className="loan-activity-kind">{loanInterestModeLabels[loan.interest.mode]}</span></div>
            <p className="chart-note">每{loanFrequencyLabels[loan.interest.frequency]}{loan.interest.mode === "FIXED" ? "固定 " + formatMoney(loan.interest.fixedAmount, loan.currency) : "利率 " + loan.interest.ratePercent + "%"} · 起息日 {loan.interest.startedOn}{loanDetail.interest_summary ? " · 截至 " + loanDetail.interest_summary.as_of + "（不含当日）" : ""}</p>
            {loanDetail.interest_summary && <div className="loan-metrics">
              <LoanMetric label="累计应计利息" value={loanDetail.interest_summary.accrued_interest} currency={loan.currency} />
              <LoanMetric label={loan.direction === "BORROWED" ? "已付利息" : "已收利息"} value={loanDetail.interest_summary.paid_interest} currency={loan.currency} />
              <LoanMetric label={loan.direction === "BORROWED" ? "待付利息估算" : "待收利息估算"} value={loanDetail.interest_summary.remaining_interest} currency={loan.currency} />
              {loanDetail.interest_summary.overpaid_interest !== "0.00" && <LoanMetric label={loan.direction === "BORROWED" ? "已多付利息" : "已多收利息"} value={loanDetail.interest_summary.overpaid_interest} currency={loan.currency} />}
            </div>}
            {loanDetail.interest_error && <p className="inline-error" role="alert">{describeError(loanDetail.interest_error)}</p>}
            <p className="chart-note">按实际追加、归还与已收付利息估算。可在记录收付时计算并填入，保存实际收付后计入月度收支；分期约定金额保持独立。</p>
          </section>}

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
            <p className="chart-note">此处本金、利息及费用为分期约定金额，与实际利息估算分别维护。到期不会自动记为已还。调整保留历史期次和全部实际收付，未来期次以新版本接续。未约定日期时不判定逾期。</p>
            {loanDetail.installments.length === 0 ? <p className="loan-empty-copy">尚未约定分期。仍可记录不定期还款或回款。</p> : <>
              <label className="loan-checkbox"><input type="checkbox" checked={showOld} onChange={(event) => { setShowOld(event.target.checked); setSchedulePage(0); }} />显示旧版计划</label>
              <div className="table-scroll loan-table-scroll"><table className="data-table"><caption className="sr-only">分期还款明细</caption><thead><tr><th>期次 / 到期日</th><th>本金</th><th>利息</th><th>费用</th><th>尚未归还合计</th><th>状态</th></tr></thead><tbody>{scheduleRows.slice(currentSchedulePage * 40, currentSchedulePage * 40 + 40).map((row) => <tr key={row.id} className={row.superseded ? "loan-superseded" : ""}><th><span>第 {row.position} 期</span><small>{row.due_on}</small></th><td>{formatMoney(row.principal, loan.currency)}</td><td>{formatMoney(row.interest, loan.currency)}</td><td>{formatMoney(row.fees, loan.currency)}</td><td>{row.superseded ? "—" : formatMoney(row.remaining_total, loan.currency)}</td><td><span className={row.state === "OVERDUE" ? "danger-text" : ""}>{installmentStates[row.state]}</span></td></tr>)}</tbody></table></div>
              {schedulePages > 1 && <div className="loan-pagination"><button className="button button-quiet" type="button" disabled={currentSchedulePage === 0} onClick={() => setSchedulePage(currentSchedulePage - 1)}>上一页</button><span>{currentSchedulePage + 1} / {schedulePages}</span><button className="button button-quiet" type="button" disabled={currentSchedulePage === schedulePages - 1} onClick={() => setSchedulePage(currentSchedulePage + 1)}>下一页</button></div>}
            </>}
          </section>
          {loanDetail.versions.length > 0 && <details className="report-card loan-section"><summary>计划变更记录（{loanDetail.versions.length}）</summary>{loanDetail.versions.map((version) => <p key={version.id}>{version.created_at.slice(0, 10)} · 每 {version.interval_count} {loanFrequencyLabels[version.frequency]} · {version.method === "MANUAL" ? "手动计划" : version.method === "ANNUITY" ? "等额本息" : "等额本金"} · 每期利率 {version.period_rate_percent}%{version.note ? " · " + version.note : ""}</p>)}</details>}
  </>;
}
