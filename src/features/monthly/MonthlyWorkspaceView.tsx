import { useId, useState, type KeyboardEvent } from "react";
import { Link } from "react-router-dom";

import type { MonthlyItem } from "../../shared/api/finance";
import { formatMoney, formatPercent } from "../../shared/formatting/finance";
import { categoryLabel, flowLabel } from "../../shared/formatting/labels";
import { Select } from "../../shared/components/Select";
import {
  defaultMonthlyWorkspaceFilters,
  hasActiveMonthlyFilters,
  hasMonthlyBudgetBaseline,
  isActualOnly,
  isSpecialProjectItem,
  isTemporaryItem,
  monthlyItemCounts,
  specialProjectLink,
  type MonthlyVarianceFilter,
  type MonthlyWorkspaceFilters,
} from "./monthlyWorkspace";

interface MonthlyWorkspaceProps {
  month?: string;
  items: MonthlyItem[];
  visibleItems: MonthlyItem[];
  filters: MonthlyWorkspaceFilters;
  onFiltersChange: (filters: MonthlyWorkspaceFilters) => void;
  onSelectItem: (id: string) => void;
  selectedItemId: string | null;
}

const varianceLabels: Record<MonthlyVarianceFilter, string> = {
  ALL: "全部偏差",
  NO_BASELINE: "无计划基准",
  UNKNOWN: "待形成",
  ON_PLAN: "符合计划",
  FAVORABLE: "有利",
  UNFAVORABLE: "需关注",
};

const sortLabels: Record<MonthlyWorkspaceFilters["sort"], string> = {
  UPDATED: "最近更新", NAME: "项目名称", ACTUAL: "实际金额", VARIANCE: "偏差绝对值", COMPLETION: "完成率",
};
const sortOptions = Object.entries(sortLabels).map(([value, label]) => ({ value, label }));
const varianceOptions = Object.entries(varianceLabels).map(([value, label]) => ({ value, label }));

export function MonthlyWorkspace({
  month,
  items,
  visibleItems,
  filters,
  onFiltersChange,
  onSelectItem,
  selectedItemId,
}: MonthlyWorkspaceProps) {
  const [expanded, setExpanded] = useState(false);
  const panelId = useId();
  const counts = monthlyItemCounts(items);
  const categories = Array.from(new Set(items.map((item) => item.category)));

  const choices = [
    { key: "category", label: categoryLabel(filters.category) },
    { key: "flow", label: flowLabel(filters.flow) },
    { key: "variance", label: varianceLabels[filters.variance] },
    { key: "sort", label: sortLabels[filters.sort] },
  ] as const;
  const active = choices.filter(({ key }) => filters[key] !== defaultMonthlyWorkspaceFilters[key]);
  const update = <Key extends keyof MonthlyWorkspaceFilters>(
    key: Key,
    value: MonthlyWorkspaceFilters[Key],
  ) => onFiltersChange({ ...filters, [key]: value });

  return (
    <section aria-label={`${month ?? "本月"}项目工作台`} className="monthly-workspace">
      <div aria-label={`${month ?? "本月"}类目摘要`} className="monthly-item-summary">
        <SummaryMetric label="类目总数" value={counts.total} />
        <SummaryMetric label="预算类目" value={counts.planned} />
        <SummaryMetric label="临时类目" value={counts.temporary} />
        <SummaryMetric label="实际条目" value={counts.entries} />
      </div>

      <div className="monthly-workspace-controls">
        <div className="monthly-filter-grid">
          <label className="monthly-search-field">
            <span className="sr-only">搜索项目、分类或备注</span>
            <svg aria-hidden="true" viewBox="0 0 20 20"><circle cx="8.5" cy="8.5" r="5.5" /><path d="m13 13 4 4" /></svg>
            <input
              aria-label="搜索项目、分类或备注"
              onChange={(event) => update("search", event.target.value)}
              placeholder="搜索项目、分类或备注"
              type="search"
              value={filters.search}
            />
          </label>
          <button className="button button-secondary monthly-filter-toggle" aria-expanded={expanded}
            aria-controls={panelId} type="button" onClick={() => setExpanded(!expanded)}>
            {expanded ? "收起筛选" : "筛选与排序"}（{active.length}）
          </button>
          <div id={panelId} className={expanded ? "monthly-filter-options expanded" : "monthly-filter-options"}>
            <Select
              ariaLabel="财务类别筛选"
              className="monthly-filter-select"
              onChange={(value) => update("category", value)}
              options={[{ value: "ALL", label: "全部分类" }, ...categories.map((value) => ({ value, label: categoryLabel(value) }))]}
              value={filters.category}
            />
            <Select
              ariaLabel="收支类型筛选"
              className="monthly-filter-select"
              onChange={(value) => update("flow", value as MonthlyWorkspaceFilters["flow"])}
              options={[{ value: "ALL", label: "全部收支" }, { value: "INCOME", label: "收入" }, { value: "EXPENSE", label: "支出" }]}
              value={filters.flow}
            />
            <Select
              ariaLabel="偏差状态筛选"
              className="monthly-filter-select"
              onChange={(value) => update("variance", value as MonthlyWorkspaceFilters["variance"])}
              options={varianceOptions}
              value={filters.variance}
            />
            <Select
              ariaLabel="项目排序"
              className="monthly-sort-select"
              onChange={(value) => update("sort", value as MonthlyWorkspaceFilters["sort"])}
              options={sortOptions}
              value={filters.sort}
            />
          </div>
        </div>

        <div className="monthly-result-count" aria-live="polite">
          显示 <strong>{visibleItems.length}</strong> / {items.length} 项
          {active.map(({ key, label }) => (
            <button key={key} type="button" className="monthly-filter-chip" aria-label={"移除" + label}
              onClick={() => update(key, defaultMonthlyWorkspaceFilters[key])}>{label} ×</button>
          ))}
          {hasActiveMonthlyFilters(filters) && (
            <button className="text-button" onClick={() => onFiltersChange(defaultMonthlyWorkspaceFilters)} type="button">清除筛选</button>
          )}
        </div>
      </div>

      {visibleItems.length === 0 ? (
        <div className="monthly-no-results">
          <strong>没有符合当前条件的项目</strong>
          <p>调整搜索或筛选条件即可返回完整项目列表。</p>
          <button className="button button-secondary" onClick={() => onFiltersChange(defaultMonthlyWorkspaceFilters)} type="button">清除筛选</button>
        </div>
      ) : (
        <div
          className="monthly-table-frame"
          style={{ overflow: "auto", overscrollBehaviorX: "contain", overscrollBehaviorY: "auto" }}
        >
          <table className="monthly-data-table">
            <caption className="sr-only">{month ?? "本月"}类目、计划金额、实际金额、偏差、完成率和实际条目数量</caption>
            <thead>
              <tr>
                <th>项目 / 分类</th>
                <th className="numeric-column">计划</th>
                <th className="numeric-column">实际</th>
                <th className="numeric-column monthly-optional-column">偏差</th>
                <th className="numeric-column monthly-optional-column">完成率</th>
                <th className="numeric-column">条目</th>
                <th><span className="sr-only">操作</span></th>
              </tr>
            </thead>
            <tbody>
              {visibleItems.map((item) => (
                <MonthlyTableRow
                  item={item}
                  key={item.id}
                  onSelect={() => onSelectItem(item.id)}
                  selected={selectedItemId === item.id}
                />
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

function SummaryMetric({ label, value }: { label: string; value: number }) {
  return <div className="monthly-summary-metric"><span>{label}</span><strong>{value}</strong></div>;
}

function MonthlyTableRow({ item, selected, onSelect }: { item: MonthlyItem; selected: boolean; onSelect: () => void }) {
  const specialLink = specialProjectLink(item);
  const hasBaseline = hasMonthlyBudgetBaseline(item);
  const handleKeyDown = (event: KeyboardEvent<HTMLTableRowElement>) => {
    if (event.target !== event.currentTarget) return;
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      onSelect();
    }
  };
  return (
    <tr
      aria-label={`打开 ${item.item_name} 详情`}
      aria-selected={selected}
      className={selected ? "monthly-row-selected" : ""}
      onClick={onSelect}
      onKeyDown={handleKeyDown}
      tabIndex={0}
    >
      <th scope="row">
        <span className="monthly-item-name" title={item.item_name}>{item.item_name}</span>
        <small>{categoryLabel(item.category)} · {flowLabel(item.flow_type)}{isSpecialProjectItem(item) ? ` · 专项${isActualOnly(item) ? " · 未分配月预算" : ""}` : item.source_loan_id ? " · 借贷关联" : isTemporaryItem(item) ? " · 临时类目" : isActualOnly(item) ? " · 计划外预算类目" : ""}</small>
        {specialLink && <Link className="monthly-special-link" onClick={(event) => event.stopPropagation()} to={specialLink}>打开专项</Link>}
        {item.source_loan_id && <Link className="monthly-special-link" onClick={(event) => event.stopPropagation()} to={`/loans?id=${encodeURIComponent(item.source_loan_id)}`}>打开借贷</Link>}
      </th>
      <td className="numeric-column">{hasBaseline ? formatMoney(item.planned_amount, item.currency) : "计划外"}</td>
      <td className="numeric-column monthly-actual-value">{formatMoney(item.actual_amount, item.currency, "未录入")}</td>
      <td className={`numeric-column monthly-optional-column variance-${hasBaseline ? item.variance_effect.toLowerCase() : "unknown"}`}>
        <span>{hasBaseline ? formatMoney(item.variance_amount, item.currency) : "—"}</span>
        <small>{hasBaseline ? varianceLabels[item.variance_effect] : "暂无预算基准"}</small>
      </td>
      <td className="numeric-column monthly-optional-column">{hasBaseline ? formatPercent(item.completion_rate_percent) : "—"}</td>
      <td className="numeric-column">{item.actual_entry_count}</td>
      <td>
        <button
          aria-label={`查看 ${item.item_name} 详情`}
          className="monthly-row-action"
          onClick={(event) => { event.stopPropagation(); onSelect(); }}
          type="button"
        >查看</button>
      </td>
    </tr>
  );
}
