import { useQuery } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { Link } from "react-router-dom";

import { listAnnualCategoryItems, queryKeys, type MonthlyItem } from "../../shared/api/finance";
import { Dialog } from "../../shared/components/Dialog";
import { QueryErrorState } from "../../shared/components/QueryState";
import { formatCents } from "../../shared/formatting/amounts";
import { formatMoney, formatPercent, monthLabel } from "../../shared/formatting/finance";
import { categoryLabel } from "../../shared/formatting/labels";
import { buildAnnualRanking, type AnnualRankingRow, type RankingBasis } from "./annualRanking";

export function AnnualCategoryRanking({ year, category, currency, initialBasis, onClose }: {
  year: string;
  category: string;
  currency: string;
  initialBasis: RankingBasis;
  onClose: () => void;
}) {
  const query = useQuery({
    queryKey: queryKeys.annualCategoryItems(year, category),
    queryFn: () => listAnnualCategoryItems(year, category),
  });
  const title = categoryLabel(category) + "项目排名";
  return <Dialog title={title} eyebrow={year + " 年 · 年度分类结构"} size="wide" className="annual-ranking" onClose={onClose}>
    {query.isPending ? <p role="status">正在读取项目…</p>
      : query.isError ? <QueryErrorState error={query.error} onRetry={() => void query.refetch()} retrying={query.isFetching} />
      : query.data.length === 0 ? <p className="empty-copy">该年度此类别下暂无项目。</p>
      : <RankingTable items={query.data} currency={currency} initialBasis={initialBasis} title={title} />}
  </Dialog>;
}

function RankingTable({ items, currency, initialBasis, title }: {
  items: MonthlyItem[];
  currency: string;
  initialBasis: RankingBasis;
  title: string;
}) {
  const [merged, setMerged] = useState(true);
  const [sort, setSort] = useState(initialBasis);
  const hasPlan = items.some((item) => item.has_plan_baseline);
  const basis = hasPlan ? sort : "ACTUAL";
  const { rows, total, canMerge } = useMemo(() => buildAnnualRanking(items, basis, merged), [items, basis, merged]);
  const sortHeader = (value: RankingBasis, label: string) =>
    <th scope="col" aria-sort={value === basis ? "descending" : undefined}>
      <button className="table-sort-button" type="button" aria-pressed={value === basis} onClick={() => setSort(value)}>{label}</button>
    </th>;

  return <>
    <div className="annual-ranking-toolbar">
      <div>
        <span>{basis === "ACTUAL" ? "实际合计" : "计划合计"} · {rows.length} 项</span>
        <strong>{formatMoney(formatCents(total), currency)}</strong>
      </div>
      {canMerge && <div className="segmented-control" role="group" aria-label="排名合并方式">
        <button type="button" aria-pressed={merged} className={merged ? "segment-active" : ""} onClick={() => setMerged(true)}>合并同一计划</button>
        <button type="button" aria-pressed={!merged} className={!merged ? "segment-active" : ""} onClick={() => setMerged(false)}>按月分列</button>
      </div>}
    </div>
    <div className="table-scroll">
      <table className="data-table annual-ranking-table">
        <caption className="sr-only">{title}</caption>
        <thead><tr>
          <th scope="col">排名</th><th scope="col" className="annual-item-name">项目 / 月份</th>
          {hasPlan && sortHeader("PLANNED", "计划金额")}
          {hasPlan ? sortHeader("ACTUAL", "实际金额") : <th scope="col">实际金额</th>}
          <th scope="col">{basis === "ACTUAL" ? "实际" : "计划"}占比</th>
        </tr></thead>
        <tbody>{rows.map((row, index) => <RankingRow key={row.key} row={row} position={index + 1} currency={currency} hasPlan={hasPlan} />)}</tbody>
      </table>
    </div>
  </>;
}

function RankingRow({ row, position, currency, hasPlan }: {
  row: AnnualRankingRow;
  position: number;
  currency: string;
  hasPlan: boolean;
}) {
  const [open, setOpen] = useState(false);
  const multiple = row.members.length > 1;
  return <>
    <tr>
      <td>{row.amount === null ? "—" : "#" + position}</td>
      <th scope="row" className="annual-item-name">
        {multiple ? <button type="button" className="annual-item-expand" aria-expanded={open} onClick={() => setOpen(!open)}>
          {row.name}<small>{row.members.length} 个月</small>
        </button> : <>{row.name}<MonthLink month={row.members[0].month} /></>}
      </th>
      {hasPlan && <td>{formatMoney(formatCents(row.plan), currency, "计划外")}</td>}
      <td>{formatMoney(formatCents(row.actual), currency, "未录入")}</td>
      <td>{formatPercent(row.share)}</td>
    </tr>
    {multiple && open && row.members.map((item) => <tr key={item.id} className="annual-item-month">
      <td />
      <th scope="row" className="annual-item-name"><MonthLink month={item.month} />{item.item_name}</th>
      {hasPlan && <td>{item.has_plan_baseline ? formatMoney(item.planned_amount, currency) : "计划外"}</td>}
      <td>{formatMoney(item.actual_amount, currency, "未录入")}</td>
      <td />
    </tr>)}
  </>;
}

function MonthLink({ month }: { month: string }) {
  return <Link to={"/history/" + month} className="table-link" aria-label={"查看 " + monthLabel(month) + " 详细报告"}>{Number(month.slice(5))} 月</Link>;
}
