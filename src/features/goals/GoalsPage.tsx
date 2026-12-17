import { useQuery } from "@tanstack/react-query";
import { Fragment, useMemo } from "react";
import { Link } from "react-router-dom";

import {
  getBudgetProjection,
  listPlanItems,
  queryKeys,
  type BudgetProjection,
} from "../../shared/api/finance";
import { AnalyticsChart } from "../../shared/components/AnalyticsChart";
import { ChartDataFlip } from "../../shared/components/ChartDataFlip";
import { PieAnalyticsChart } from "../../shared/components/PieAnalyticsChart";
import { describeError, isAppError } from "../../shared/formatting/errors";
import {
  compactMoney,
  decimalValue,
  formatMoney,
  formatPercent,
  isValidMonth,
  monthLabel,
} from "../../shared/formatting/finance";
import { parseCents, sharePercent, sumAmounts } from "../../shared/formatting/amounts";
import { categoryLabel } from "../../shared/formatting/labels";
import { RecurringRulesPanel } from "./RecurringRulesPanel";

export function GoalsPage() {
  const projectionQuery = useQuery({
    queryKey: queryKeys.budgetProjection,
    queryFn: () => getBudgetProjection(),
  });
  const plansQuery = useQuery({ queryKey: queryKeys.plans, queryFn: () => listPlanItems() });

  if (projectionQuery.isPending || plansQuery.isPending) {
    return <GoalLoading />;
  }
  if (projectionQuery.isError || plansQuery.isError) {
    const error = projectionQuery.error ?? plansQuery.error;
    const reviewLoanPlan = isAppError(error) && error.error_code === "LOAN_PLAN_REVIEW_REQUIRED";
    const targetMonth = (isAppError(error) ? error.params?.targetMonth : undefined) ?? projectionQuery.data?.target_month;
    const missingRate = isAppError(error) && error.error_code === "MISSING_EXCHANGE_RATE";
    return <>
      <header className="page-header compact-header"><div><h1>配置预算</h1></div></header>
      <section className="state-card state-card-error">
        <p role="alert">{describeError(error)}</p>
        <div className="form-actions">
          <button type="button" className="button button-secondary"
            disabled={projectionQuery.isFetching || plansQuery.isFetching}
            onClick={() => void Promise.all([projectionQuery.refetch(), plansQuery.refetch()])}>重试预算</button>
          {reviewLoanPlan && <Link className="button button-secondary" to="/loans">核对借贷计划</Link>}
          {missingRate && <Link className="button button-secondary" to="/settings">补充汇率</Link>}
        </div>
      </section>
      {isValidMonth(targetMonth) && <RecurringRulesPanel key="rules" targetMonth={targetMonth} />}
    </>;
  }

  const projection = projectionQuery.data;
  const hasRules = plansQuery.data.length > 0;
  const loanAmounts = [
    projection.loan_amount_due, projection.loan_amount_receivable,
    projection.loan_fee_expenses, projection.loan_fee_income,
  ];
  const hasBudget = hasRules || (decimalValue(projection.special_expenses ?? "0") ?? 0) > 0
    || loanAmounts.some((amount) => (decimalValue(amount ?? "0") ?? 0) > 0);

  return (
    <>
      <header className="page-header compact-header goal-page-header">
        <div>
          <p className="eyebrow">下月规划</p>
          <h1>配置预算</h1>
          <p>{monthLabel(projection.target_month)} 的预计收支、储蓄与借贷安排。</p>
        </div>
        <div className="goal-month-badge"><span>预算期间</span><strong>{projection.target_month}</strong><small>由系统自动推进</small></div>
      </header>

      <div className="goal-overview-grid">
        <BudgetProjectionSummary projection={projection} hasRules={hasBudget} />
        <ExpenseCategorySummary projection={projection} hasRules={hasBudget} />
      </div>
      {loanAmounts.some((amount) => amount !== undefined) && <section className="report-card loan-month-card" aria-label="下月借贷预算">
        <div className="special-section-heading"><h2>下月借贷安排</h2><Link className="text-button" to="/loans">管理借贷计划</Link></div>
        <div className="goal-loan-metrics">
          <ProjectionMetric label="待还本息" value={formatMoney(projection.loan_amount_due ?? "0.00", projection.base_currency)} detail="不计入预计支出" />
          <ProjectionMetric label="待收本息" value={formatMoney(projection.loan_amount_receivable ?? "0.00", projection.base_currency)} detail="不计入预计收入" />
          <ProjectionMetric label="额外费用支出" value={formatMoney(projection.loan_fee_expenses ?? "0.00", projection.base_currency)} detail="已计入预计支出" />
          <ProjectionMetric label="额外费用收入" value={formatMoney(projection.loan_fee_income ?? "0.00", projection.base_currency)} detail="已计入预计收入" />
        </div>
        <p className="chart-note">仅汇总下月到期的未结金额。请核对同一借贷的周期规则，避免重复计算。</p>
      </section>}

      <ExpenseBreakdown projection={projection} />
      <RecurringRulesPanel key="rules" targetMonth={projection.target_month} />
    </>
  );
}

function expenseParts(projection: BudgetProjection) {
  const currency = projection.base_currency;
  return [
    { label: "周期规则月度预算", value: formatMoney(projection.recurring_expenses ?? projection.projected_expenses, currency), detail: "按月均金额汇总" },
    { label: "专项月分配", value: formatMoney(projection.special_expenses ?? "0", currency), detail: "仅计入下月分配额" },
    { label: "借贷额外费用", value: formatMoney(projection.loan_fee_expenses ?? "0", currency), detail: "仅计入下月到期费用" },
  ];
}

function ExpenseBreakdown({ projection }: { projection: BudgetProjection }) {
  return <section className="report-card" aria-label="下月支出构成">
    <header>
      <div><p className="section-label">Expense Breakdown</p><h2>下月支出构成</h2></div>
      <Link className="button button-secondary" to="/specials">管理专项</Link>
    </header>
    <div className="goal-expense-formula">
      {expenseParts(projection).map((part, index) => <Fragment key={part.label}>
        {index > 0 && <span aria-hidden="true">+</span>}
        <ProjectionMetric {...part} />
      </Fragment>)}
      <svg className="goal-expense-arrow" aria-hidden="true" width="28" height="16" viewBox="0 0 28 16" fill="none">
        <path d="M1 8h25m-6-6 6 6-6 6" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
      <div className="goal-expense-total">
        <span>预计支出合计</span>
        <strong>{formatMoney(projection.projected_expenses, projection.base_currency)}</strong>
      </div>
    </div>
  </section>;
}

interface BudgetCategorySlice {
  code: string;
  label: string;
  chartLabel: string;
  percent: string | null;
  amount: string;
  value: number;
  color: string;
}

function BudgetProjectionSummary({
  projection,
  hasRules,
}: {
  projection: BudgetProjection;
  hasRules: boolean;
}) {
  const option = useMemo(() => budgetProjectionOption(projection), [projection]);
  const savings = decimalValue(projection.projected_savings) ?? 0;

  return (
    <section className="report-card goal-projection-card">
      <header>
        <div><p className="section-label">Budget Outlook</p><h2>下月预算概览</h2></div>
        <span className="report-context">{monthLabel(projection.target_month)} · {projection.base_currency}</span>
      </header>
      {hasRules ? (
        <ChartDataFlip
          height={344}
          dataLabel={`${projection.target_month}预算测算明细`}
          front={(
            <>
              <div className="goal-projection-metrics">
                <ProjectionMetric label="预计收入" value={formatMoney(projection.projected_income, projection.base_currency)} detail="固定与浮动收入" />
                <ProjectionMetric label="预计支出" value={formatMoney(projection.projected_expenses, projection.base_currency)} detail="三类支出合计" />
                <ProjectionMetric label={savings < 0 ? "预计缺口" : "预计储蓄"} value={formatMoney(projection.projected_savings, projection.base_currency)} detail="收入减去支出" tone={savings < 0 ? "negative" : "positive"} />
                <ProjectionMetric label="预计储蓄率" value={formatPercent(projection.projected_savings_rate_percent)} detail={projection.projected_savings_rate_percent === null ? "预计收入为零" : "预计储蓄 ÷ 预计收入"} tone={savings < 0 ? "negative" : "positive"} />
              </div>
              <AnalyticsChart option={option} label={`${projection.target_month}预计收入、支出与储蓄柱状图`} height={202} />
            </>
          )}
          back={<BudgetProjectionDataTable projection={projection} />}
        />
      ) : (
        <div className="chart-empty goal-chart-empty"><p>添加周期规则或专项月分配后，这里会汇总下月预计收入、支出与储蓄。</p></div>
      )}
    </section>
  );
}

function ProjectionMetric({
  label,
  value,
  detail,
  tone = "neutral",
}: {
  label: string;
  value: string;
  detail: string;
  tone?: "neutral" | "positive" | "negative";
}) {
  return <div className={`projection-metric projection-metric-${tone}`}><span>{label}</span><strong>{value}</strong><small>{detail}</small></div>;
}

function BudgetProjectionDataTable({ projection }: { projection: BudgetProjection }) {
  const rows = [
    ["稳定收入", formatMoney(projection.stable_income, projection.base_currency)],
    ["浮动收入", formatMoney(projection.variable_income, projection.base_currency)],
    ["预计收入", formatMoney(projection.projected_income, projection.base_currency)],
    ["必要支出", formatMoney(projection.essential_expenses, projection.base_currency)],
    ["固定承诺支出", formatMoney(projection.fixed_commitments, projection.base_currency)],
    ["自主性预算", formatMoney(projection.discretionary_budget, projection.base_currency)],
    ...expenseParts(projection).map(({ label, value }) => [label, value]),
    ["预计支出", formatMoney(projection.projected_expenses, projection.base_currency)],
    ["预计储蓄", formatMoney(projection.projected_savings, projection.base_currency)],
    ["预计储蓄率", formatPercent(projection.projected_savings_rate_percent)],
    ["固定承诺占稳定收入", formatPercent(projection.fixed_commitment_ratio_percent)],
    ["稳定收入覆盖倍数", projection.stable_income_coverage_ratio === null ? "—" : `${projection.stable_income_coverage_ratio} 倍`],
  ];
  return (
    <table className="data-table">
      <caption className="sr-only">{projection.target_month}预算测算明细</caption>
      <tbody>{rows.map(([label, value]) => <tr key={label}><th>{label}</th><td>{value}</td></tr>)}</tbody>
    </table>
  );
}

function ExpenseCategorySummary({
  projection,
  hasRules,
}: {
  projection: BudgetProjection;
  hasRules: boolean;
}) {
  const slices = useMemo(() => expenseCategorySlices(projection), [projection]);
  const option = useMemo(
    () => expenseCategoryOption(slices, projection.base_currency),
    [projection.base_currency, slices],
  );

  return (
    <section className="report-card goal-category-card">
      <header>
        <div><p className="section-label">Expense Mix</p><h2>支出类型占比</h2></div>
        <span className="report-context">下月计入金额</span>
      </header>
      {slices.length > 0 ? (
        <ChartDataFlip
          height={344}
          dataLabel={`${projection.target_month}支出类型占比明细`}
          front={(
            <>
              <PieAnalyticsChart option={option} label={`${projection.target_month}支出类型金额占比饼图`} height={190} />
              <ul className="budget-share-legend" aria-label="各类支出占比">
                {slices.map((slice) => (
                  <li key={slice.code}>
                    <span style={{ backgroundColor: slice.color }} aria-hidden="true" />
                    <span>{slice.chartLabel}</span>
                    <strong>{formatMoney(slice.amount, projection.base_currency)}</strong>
                    <span>{formatPercent(slice.percent)}</span>
                  </li>
                ))}
              </ul>
            </>
          )}
          back={<ExpenseCategoryDataTable slices={slices} currency={projection.base_currency} />}
        />
      ) : (
        <div className="chart-empty goal-category-empty">
          <p>{hasRules ? "现有预算在下月没有可计入的支出金额。" : "添加支出周期规则或专项月分配后，这里会展示类型占比。"}</p>
        </div>
      )}
    </section>
  );
}

function ExpenseCategoryDataTable({ slices, currency }: { slices: BudgetCategorySlice[]; currency: string }) {
  return (
    <table className="data-table">
      <caption className="sr-only">支出类型占比明细</caption>
      <thead><tr><th>支出类型</th><th>下月计入金额</th><th>占比</th></tr></thead>
      <tbody>{slices.map((slice) => (
        <tr key={slice.code}>
          <th>{slice.label}</th>
          <td>{formatMoney(slice.amount, currency)}</td>
          <td>{formatPercent(slice.percent)}</td>
        </tr>
      ))}</tbody>
    </table>
  );
}

function expenseCategorySlices(projection: BudgetProjection): BudgetCategorySlice[] {
  const categories = [
    { code: "ESSENTIAL_EXPENSE", chartLabel: "必要支出", amount: projection.essential_expenses, color: "#64748b" },
    { code: "FIXED_COMMITMENT_EXPENSE", chartLabel: "固定承诺", amount: projection.fixed_commitments, color: "#4f46e5" },
    { code: "DISCRETIONARY_BUDGET", chartLabel: "自主预算", amount: projection.discretionary_budget, color: "#a78bfa" },
  ];

  const total = sumAmounts(categories.map(({ amount }) => amount));
  return categories.flatMap((category) => {
    const value = decimalValue(category.amount) ?? 0;
    return value > 0 ? [{ ...category, label: categoryLabel(category.code), value, percent: sharePercent(total, parseCents(category.amount)) }] : [];
  });
}

function expenseCategoryOption(slices: BudgetCategorySlice[], currency: string) {
  return {
    tooltip: {
      trigger: "item",
      valueFormatter: (value: number | string) => formatMoney(String(value ?? 0), currency),
    },
    series: [{
      name: "支出类型",
      type: "pie",
      radius: ["52%", "90%"],
      center: ["50%", "50%"],
      avoidLabelOverlap: true,
      itemStyle: { borderColor: "#ffffff", borderWidth: 2, borderRadius: 4 },
      label: { show: false },
      labelLine: { show: false },
      data: slices.map((slice) => ({
        name: slice.chartLabel,
        value: slice.value,
        itemStyle: { color: slice.color },
      })),
    }],
  };
}

function budgetProjectionOption(projection: BudgetProjection) {
  const values = [projection.projected_income, projection.projected_expenses, projection.projected_savings]
    .map((value) => decimalValue(value) ?? 0);
  const chartText = { color: "#64748b", fontSize: 11 };
  return {
    tooltip: { trigger: "axis", axisPointer: { type: "shadow" }, valueFormatter: (value: number | string) => formatMoney(String(value ?? 0), projection.base_currency) },
    grid: { left: 72, right: 16, top: 22, bottom: 34 },
    xAxis: { type: "category", data: ["预计收入", "预计支出", "预计储蓄"], axisLabel: chartText, axisLine: { lineStyle: { color: "#d8dee8" } } },
    yAxis: { type: "value", axisLabel: { ...chartText, formatter: (value: number) => compactMoney(value, projection.base_currency) }, splitLine: { lineStyle: { color: "#e8edf3" } } },
    series: [{
      name: "金额",
      type: "bar",
      barMaxWidth: 42,
      data: values,
      itemStyle: {
        color: (params: { dataIndex: number; value: number }) => params.dataIndex === 0 ? "#2563eb" : params.dataIndex === 1 ? "#94a3b8" : params.value < 0 ? "#dc2626" : "#4f46e5",
        borderRadius: [3, 3, 0, 0],
      },
    }],
  };
}

function GoalLoading() {
  return <><header className="page-header compact-header"><div><p className="eyebrow">下月规划</p><h1>配置预算</h1></div></header><section className="dashboard-loading" aria-label="正在加载配置预算页面"><div className="workspace-skeleton workspace-skeleton-wide" /><div className="workspace-skeleton-grid"><div className="workspace-skeleton" /><div className="workspace-skeleton" /></div></section></>;
}
