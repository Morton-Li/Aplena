import { useQuery } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { Link, useParams } from "react-router-dom";

import { getHistorySummary, getMonthAnalytics, listExistingMonths, queryKeys, type MonthSummary } from "../../shared/api/finance";
import { EmptyState } from "../../shared/components/EmptyState";
import { QueryErrorState } from "../../shared/components/QueryState";
import { formatCents, sharePercent, sumAmounts } from "../../shared/formatting/amounts";
import { formatMoney, formatPercent, isValidMonth, monthLabel } from "../../shared/formatting/finance";
import { HistoricalMonthEntry } from "./HistoricalMonthEntry";
import { MonthReportDetail } from "./MonthReportDetail";
import { YearReportDetail } from "./YearReportDetail";
import {
  defaultExpandedHistoryYears,
  groupHistoryByYear,
  type HistoryYearGroup,
} from "./historyYearGroups";

export function HistoryPage() {
  const { month, year } = useParams<{ month?: string; year?: string }>();
  if (month) return <MonthReportPage requestedMonth={month} />;
  return <HistorySummaryPage year={year} />;
}

function HistorySummaryPage({ year }: { year?: string }) {
  const historyQuery = useQuery({
    queryKey: queryKeys.historySummary,
    queryFn: () => getHistorySummary(),
  });

  if (historyQuery.isPending) return <section className="state-card">正在重算历史序列…</section>;
  if (historyQuery.isError) return <QueryErrorState error={historyQuery.error} onRetry={() => void historyQuery.refetch()} />;

  const months = historyQuery.data.months;
  if (year) return <YearReportPage requestedYear={year} months={months} />;
  if (months.length === 0) {
    return <EmptyState eyebrow="历史报表" title="还没有可查看的月份" description="录入第一个月份的实际数据后，月度详细报告会自动出现在这里；只有进入明确的调整操作才会修改数据。" action={<div className="empty-actions"><Link className="button button-primary" to="/monthly">录入本月实际</Link><HistoricalMonthEntry /></div>} />;
  }
  return <HistoryIndex months={months} />;
}

function HistoryIndex({ months }: { months: MonthSummary[] }) {
  const groups = useMemo(() => groupHistoryByYear(months), [months]);
  const [expandedYears, setExpandedYears] = useState<Set<string>>(
    () => new Set(defaultExpandedHistoryYears(groups)),
  );
  const toggleYear = (year: string) => {
    setExpandedYears((current) => {
      const next = new Set(current);
      if (next.has(year)) next.delete(year);
      else next.add(year);
      return next;
    });
  };

  return (
    <>
      <header className="page-header history-index-header">
        <div>
          <p className="eyebrow">历史归档</p>
          <h1>历史报表</h1>
          <p>按年查看收支趋势，进入月度报告可调整实际条目。</p>
        </div>
        <span className="context-chip">{groups.length} 个年度 · {months.length} 个月份</span>
      </header>

      <HistoryOverview groups={groups} />
      <section className="history-year-index" aria-labelledby="history-year-index-title">
        <header className="section-heading history-index-heading">
          <div><p className="section-label">Annual & Monthly Reports</p><h2 id="history-year-index-title">年度与月度报告</h2></div>
          <span className="report-context">年份与月份均按最近优先</span>
        </header>
        <div className="history-year-groups">
          {groups.map((group) => (
            <HistoryYearSection
              expanded={expandedYears.has(group.year)}
              group={group}
              key={group.year}
              onToggle={() => toggleYear(group.year)}
            />
          ))}
        </div>
      </section>
    </>
  );
}

function HistoryOverview({ groups }: { groups: HistoryYearGroup[] }) {
  const earliest = groups.at(-1)?.months.at(-1);
  const latest = groups[0]?.months[0];
  if (!earliest || !latest) return null;
  const period = earliest.month === latest.month
    ? monthLabel(latest.month)
    : `${monthLabel(earliest.month)} 至 ${monthLabel(latest.month)}`;
  const actualMonths = groups.reduce((count, group) => count + group.actualMonthCount, 0);
  const income = sumAmounts(groups.map((group) => group.actualIncome));
  const expense = sumAmounts(groups.map((group) => group.actualExpense));
  const net = sumAmounts(groups.map((group) => group.actualNetBalance));

  return (
    <section className="history-overview" aria-labelledby="history-overview-title">
      <header className="section-heading history-index-heading">
        <div><p className="section-label">History Overview</p><h2 id="history-overview-title">历史总览</h2></div>
        <span className="report-context">{period} · {actualMonths ? `${actualMonths} 个月有实际收支` : "尚无实际收支"}</span>
      </header>
      <div className="history-summary">
        <article><span>累计收入</span><strong>{formatMoney(formatCents(income), latest.currency)}</strong></article>
        <article><span>累计支出</span><strong>{formatMoney(formatCents(expense), latest.currency)}</strong></article>
        <article><span>累计净结余</span><strong>{formatMoney(formatCents(net), latest.currency)}</strong></article>
        <article><span>整体储蓄率</span><strong>{formatPercent(sharePercent(income, net))}</strong></article>
      </div>
    </section>
  );
}

function HistoryYearSection({ group, expanded, onToggle }: { group: HistoryYearGroup; expanded: boolean; onToggle: () => void }) {
  const panelId = `history-year-${group.year}`;
  return (
    <section className={`history-year-group${expanded ? " history-year-expanded" : ""}`}>
      <header className="history-year-header">
        <button
          aria-controls={panelId}
          aria-expanded={expanded}
          aria-label={`${expanded ? "收起" : "展开"} ${group.year} 年报表`}
          className="history-year-toggle"
          onClick={onToggle}
          type="button"
        >
          <span aria-hidden="true" className="history-year-chevron" />
          <span><strong>{group.year} 年</strong><small>{group.monthCount} 个月度报告</small></span>
        </button>
        <Link className="history-annual-link" to={`/history/year/${group.year}`} aria-label={`查看 ${group.year} 年年度报告`}>查看年度报告 →</Link>
        <dl className="history-year-summary" aria-label={`${group.year} 年度汇总`}>
          <YearMetric label="实际收入" value={formatMoney(group.actualIncome, group.currency)} />
          <YearMetric label="实际支出" value={formatMoney(group.actualExpense, group.currency)} />
          <YearMetric label="净结余" value={formatMoney(group.actualNetBalance, group.currency)} />
          <YearMetric label="年度储蓄率" value={formatPercent(group.actualSavingsRatePercent)} />
        </dl>
      </header>
      {expanded && (
        <div className="history-year-table-frame" id={panelId}>
          <table className="history-year-table">
            <caption className="sr-only">{group.year} 年月度详细报告</caption>
            <thead><tr><th>月份</th><th className="numeric-column history-secondary-column">实际收入</th><th className="numeric-column history-secondary-column">实际支出</th><th className="numeric-column">实际净结余</th><th className="numeric-column history-secondary-column">储蓄率</th><th className="history-plan-column">数据基准</th><th><span className="sr-only">操作</span></th></tr></thead>
            <tbody>{group.months.map((item) => <HistoryMonthRow analytics={item} key={item.month} />)}</tbody>
          </table>
        </div>
      )}
    </section>
  );
}

function YearMetric({ label, value }: { label: string; value: string }) {
  return <div><dt>{label}</dt><dd>{value}</dd></div>;
}

function YearReportPage({ requestedYear, months }: { requestedYear: string; months: MonthSummary[] }) {
  const groups = groupHistoryByYear(months);
  const index = groups.findIndex((group) => group.year === requestedYear);
  const selected = groups[index];
  if (!/^(?!0000)\d{4}$/.test(requestedYear) || !selected) {
    return <EmptyState eyebrow="历史报表" title="没有找到这个年度" description="该年度没有可用的月度数据。" action={<Link className="button button-secondary" to="/history">返回历史报表</Link>} />;
  }
  const newer = groups[index - 1];
  const older = groups[index + 1];
  return <>
    <header className="page-header history-report-header">
      <div><Link className="back-link" to="/history">← 返回历史报表</Link><p className="eyebrow">年度详细报告</p><h1>{selected.year} 年</h1><p>全年收支、计划执行、月度趋势与分类结构。</p></div>
      <div className="history-report-context"><span className="context-chip">{selected.currency}</span><strong>{selected.monthCount} 个月度报告</strong></div>
    </header>
    {(newer || older) && <nav className="month-report-navigation" aria-label="相邻年度">
      {older ? <Link to={`/history/year/${older.year}`}>← {older.year} 年</Link> : <span />}
      {newer ? <Link to={`/history/year/${newer.year}`}>{newer.year} 年 →</Link> : <span />}
    </nav>}
    <YearReportDetail group={selected} key={selected.year} />
  </>;
}

function HistoryMonthRow({ analytics }: { analytics: MonthSummary }) {
  const reportPath = `/history/${analytics.month}`;
  return (
    <tr>
      <th scope="row"><Link className="table-link history-month-link" to={reportPath}>{monthLabel(analytics.month)}</Link></th>
      <td className="numeric-column history-secondary-column">{formatMoney(analytics.income.actual_to_date, analytics.currency)}</td>
      <td className="numeric-column history-secondary-column">{formatMoney(analytics.expense.actual_to_date, analytics.currency)}</td>
      <td className="numeric-column history-net-value">{formatMoney(analytics.net_balance.actual_to_date, analytics.currency)}</td>
      <td className="numeric-column history-secondary-column">{formatPercent(analytics.actual_savings_rate_percent)}</td>
      <td className="history-plan-column"><span className="history-plan-state">{analytics.planned_item_count > 0 ? "有计划基准" : "仅实际"}</span><small>{analytics.total_item_count} 个类目</small></td>
      <td><Link aria-label={`查看 ${monthLabel(analytics.month)} 详细报告`} className="history-row-action" to={reportPath}>查看报告</Link></td>
    </tr>
  );
}

function MonthReportPage({ requestedMonth }: { requestedMonth: string }) {
  const valid = isValidMonth(requestedMonth);
  const report = useQuery({ queryKey: queryKeys.monthAnalytics(requestedMonth), queryFn: () => getMonthAnalytics(requestedMonth), enabled: valid });
  const index = useQuery({ queryKey: queryKeys.existingMonths, queryFn: () => listExistingMonths(), enabled: valid });
  if (valid && report.isPending) return <section className="state-card">正在读取月度报告…</section>;
  if (report.isError) return <QueryErrorState error={report.error} onRetry={() => void report.refetch()} />;
  const selected = report.data;
  // Loan-only cash months are real months even when there are no income/expense containers.
  const exists = selected && (selected.total_item_count > 0 || index.data?.includes(requestedMonth));
  if (valid && selected && !selected.total_item_count && index.isPending) return <section className="state-card">正在读取月份索引…</section>;
  if (valid && selected && !selected.total_item_count && index.isError) return <QueryErrorState error={index.error} onRetry={() => void index.refetch()} />;
  if (!valid || !selected || !exists) {
    return <EmptyState eyebrow="历史报表" title="没有找到这个月份" description="该月份没有可用的月度快照或实际条目。历史浏览不会自动创建缺失数据。" action={<div className="empty-actions"><HistoricalMonthEntry month={requestedMonth} /><Link className="button button-secondary" to="/history">返回历史报表</Link></div>} />;
  }
  const months = [...(index.data ?? [])].sort();
  const selectedIndex = months.indexOf(requestedMonth);
  const previous = selectedIndex > 0 ? months[selectedIndex - 1] : undefined;
  const next = selectedIndex >= 0 ? months[selectedIndex + 1] : undefined;
  return (
    <>
      <header className="page-header history-report-header month-report-header">
        <div>
          <Link className="back-link" to="/history">← 返回历史报表</Link>
          <p className="eyebrow">月度详细报告</p>
          <h1>{monthLabel(selected.month)}</h1>
          <p>该月份的核心指标、计划执行、分类结构、项目排名与重要偏差。</p>
        </div>
        <div className="history-report-context">
          <span className="context-chip">{selected.planned_item_count > 0 ? "有计划基准" : "仅实际"}</span>
          <strong>{selected.total_item_count} 个类目</strong>
          <Link className="button button-secondary" to={`/monthly?month=${selected.month}`}>调整该月数据</Link>
        </div>
      </header>
      {(previous || next) && <nav className="month-report-navigation" aria-label="相邻月份">
        {previous ? <Link to={`/history/${previous}`}>← {monthLabel(previous)}</Link> : <span />}
        {next ? <Link to={`/history/${next}`}>{monthLabel(next)} →</Link> : <span />}
      </nav>}
      {index.isError && <QueryErrorState title="相邻月份暂不可用" error={index.error} onRetry={() => void index.refetch()} />}
      <MonthReportDetail analytics={selected} />
    </>
  );
}
