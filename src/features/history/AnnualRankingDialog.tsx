import { useQuery } from "@tanstack/react-query";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";

import { listAnnualItems, queryKeys, type AnnualFlow, type AnnualItemScope, type MonthlyItem } from "../../shared/api/finance";
import { Dialog } from "../../shared/components/Dialog";
import { QueryErrorState } from "../../shared/components/QueryState";
import { formatCents } from "../../shared/formatting/amounts";
import { formatMoney, formatPercent, monthLabel } from "../../shared/formatting/finance";
import { categoryLabel, flowLabel } from "../../shared/formatting/labels";
import { annualCategoryColors, buildAnnualRanking, type AnnualRankingRow, type RankingBasis } from "./annualRanking";

export function AnnualRankingDialog({ year, initialScope, currency, initialBasis, onClose }: {
  year: string;
  initialScope: AnnualItemScope;
  currency: string;
  initialBasis: RankingBasis;
  onClose: () => void;
}) {
  const [scope, setScope] = useState(initialScope);
  const [view, setView] = useState({ merged: true, sort: initialBasis });
  const query = useQuery({
    queryKey: queryKeys.annualItems(year, scope),
    queryFn: () => listAnnualItems(year, scope),
  });
  const flow = "flowType" in scope ? scope.flowType : undefined;
  const title = "category" in scope ? categoryLabel(scope.category) + "项目排名" : "项目综合排名";
  const direction = flow && <div className="segmented-control" role="group" aria-label="收支方向">
    {(["INCOME", "EXPENSE"] as const).map((option) =>
      <button key={option} type="button" aria-pressed={flow === option} data-dialog-initial-focus={flow === option || undefined}
        className={flow === option ? "segment-active" : ""} onClick={() => setScope({ flowType: option })}>
        {flowLabel(option)}
      </button>)}
  </div>;
  return <Dialog title={title} eyebrow={year + (flow ? " 年 · 年度详细报告" : " 年 · 年度分类结构")} size="wide"
    className={flow ? "annual-ranking annual-flow-ranking" : "annual-ranking"} headerActions={direction} onClose={onClose}>
    {query.isPending ? <p role="status">正在读取项目…</p>
      : query.isError ? <QueryErrorState error={query.error} onRetry={() => void query.refetch()} retrying={query.isFetching} />
      : query.data.length === 0 ? <p className="empty-copy" role="status">{flow ? "该年度暂无" + flowLabel(flow) + "项目。" : "该年度此类别下暂无项目。"}</p>
      : <RankingTable key={flow} items={query.data} currency={currency} flow={flow} title={title} view={view} setView={setView} />}
  </Dialog>;
}

type RankingView = { merged: boolean; sort: RankingBasis };

function RankingTable({ items, currency, flow, title, view, setView }: {
  items: MonthlyItem[];
  currency: string;
  flow?: AnnualFlow;
  title: string;
  view: RankingView;
  setView: (view: RankingView) => void;
}) {
  const { merged, sort } = view;
  const scroll = useRef<HTMLDivElement>(null);
  const hasPlan = items.some((item) => item.has_plan_baseline);
  const basis = hasPlan ? sort : "ACTUAL";
  const basisLabel = basis === "ACTUAL" ? "实际" : "计划";
  const { rows, total, canMerge, categoryCount, missingCount } = useMemo(
    () => buildAnnualRanking(items, basis, merged), [items, basis, merged],
  );
  useLayoutEffect(() => {
    if (scroll.current) scroll.current.scrollTop = 0;
  }, [basis, merged]);
  const sortHeader = (value: RankingBasis, label: string) =>
    <th scope="col" aria-sort={value === basis ? "descending" : undefined}>
      <button className="table-sort-button" type="button" aria-label={label} aria-pressed={value === basis}
        onClick={() => setView({ merged, sort: value })}>{label}</button>
    </th>;

  return <>
    <div className="annual-ranking-toolbar">
      <div aria-live="polite">
        <span>{basisLabel}{flow && flowLabel(flow)}合计{flow && ` · ${categoryCount} 个类别`} · {rows.length} 项</span>
        <strong>{formatMoney(formatCents(total), currency)}</strong>
      </div>
      {canMerge && <div className="segmented-control" role="group" aria-label="排名合并方式">
        <button type="button" aria-pressed={merged} className={merged ? "segment-active" : ""} onClick={() => setView({ merged: true, sort })}>合并同一计划</button>
        <button type="button" aria-pressed={!merged} className={!merged ? "segment-active" : ""} onClick={() => setView({ merged: false, sort })}>按月分列</button>
      </div>}
    </div>
    <div className="table-scroll" ref={scroll}>
      <table className="data-table annual-ranking-table">
        <caption className="sr-only">{flow ? flowLabel(flow) + "综合排名" : title}</caption>
        <thead><tr>
          <th scope="col">排名</th><th scope="col" className="annual-item-name">项目 / 月份</th>
          {flow && <th scope="col" className="annual-item-category">类别</th>}
          {hasPlan && sortHeader("PLANNED", "计划金额")}
          {hasPlan ? sortHeader("ACTUAL", "实际金额") : <th scope="col">实际金额</th>}
          <th scope="col">{basisLabel}占比</th>
        </tr></thead>
        <tbody>{rows.map((row, index) => <RankingRow key={row.key} row={row} position={index + 1}
          currency={currency} hasPlan={hasPlan} basis={basis} showCategory={!!flow} />)}</tbody>
      </table>
    </div>
    {flow && missingCount > 0 && <p className="annual-ranking-note">
      {missingCount} 项{basis === "ACTUAL" ? "未录入实际金额" : "没有计划基准"}，不参与{basisLabel}排名。
    </p>}
  </>;
}

function RankingRow({ row, position, currency, hasPlan, basis, showCategory }: {
  row: AnnualRankingRow;
  position: number;
  currency: string;
  hasPlan: boolean;
  basis: RankingBasis;
  showCategory: boolean;
}) {
  const [open, setOpen] = useState(false);
  const multiple = row.members.length > 1;
  return <>
    <tr className="annual-ranking-row">
      <td>{row.amount === null ? "—" : "#" + position}</td>
      <th scope="row" className="annual-item-name">
        {multiple ? <button type="button" className="annual-item-expand" aria-expanded={open} onClick={() => setOpen(!open)}>
          {row.name}<small>{row.members.length} 个月</small>
        </button> : <span className="annual-single-item">{row.name}<MonthLink month={row.members[0].month} /></span>}
      </th>
      {showCategory && <CategoryCell category={row.category} />}
      {hasPlan && <td className={basis === "PLANNED" && row.plan !== null ? "annual-current-amount" : undefined}>{formatMoney(formatCents(row.plan), currency, "计划外")}</td>}
      <td className={basis === "ACTUAL" && row.actual !== null ? "annual-current-amount" : undefined}>{formatMoney(formatCents(row.actual), currency, "未录入")}</td>
      <td>{showCategory ? <ShareValue share={row.share} /> : formatPercent(row.share)}</td>
    </tr>
    {multiple && open && row.members.map((item) => <tr key={item.id} className="annual-item-month">
      <td />
      <th scope="row" className="annual-item-name"><MonthLink month={item.month} />{item.item_name}</th>
      {showCategory && (row.category === null ? <CategoryCell category={item.category} /> : <td />)}
      {hasPlan && <td>{item.has_plan_baseline ? formatMoney(item.planned_amount, currency) : "计划外"}</td>}
      <td>{formatMoney(item.actual_amount, currency, "未录入")}</td>
      <td />
    </tr>)}
  </>;
}

function CategoryCell({ category }: { category: string | null }) {
  return <td className="annual-item-category">
    {category === null ? "多个类别" : <>
      <span aria-hidden="true" style={{ backgroundColor: annualCategoryColors[category] }} />
      {categoryLabel(category)}
    </>}
  </td>;
}

function ShareValue({ share }: { share: string | null }) {
  // A net refund can produce negative shares or shares above 100%. Keep those numeric only.
  return <div className="annual-item-share">
    {share !== null && Number(share) >= 0 && Number(share) <= 100 &&
      <span className="annual-share-track" aria-hidden="true"><span style={{ width: share + "%" }} /></span>}
    <span>{formatPercent(share)}</span>
  </div>;
}

function MonthLink({ month }: { month: string }) {
  return <Link to={"/history/" + month} className="table-link" aria-label={"查看 " + monthLabel(month) + " 详细报告"}>{Number(month.slice(5))} 月</Link>;
}
