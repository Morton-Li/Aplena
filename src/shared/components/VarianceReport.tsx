import { Link } from "react-router-dom";

import type { MonthAnalytics } from "../api/finance";
import { formatMoney } from "../formatting/finance";
import { categoryLabel } from "../formatting/labels";

export function VarianceReport({ analytics, variant }: {
  analytics: MonthAnalytics;
  variant: "dashboard" | "history";
}) {
  const { important_variances, currency, month } = analytics;
  const items = important_variances.filter((item) => item.variance_effect === "UNFAVORABLE");
  if (items.length === 0) return null;
  const dashboard = variant === "dashboard";
  const title = dashboard ? "收入缺口与超支明细" : "重要偏差";

  return (
    <section className={dashboard ? "report-card dashboard-table-card" : "analysis-card history-variance-card"}>
      <header>
        <div>
          <p className="section-label">{dashboard ? "计划对比" : "Variance Review"}</p>
          <h2>{title}</h2>
        </div>
        {dashboard ? <Link className="text-link" to="/monthly">进入月度执行</Link> : <span>{items.length} 项</span>}
      </header>
      <div className="table-scroll">
        <table className="data-table">
          <caption className="sr-only">{dashboard ? title : `${month} ${title}`}</caption>
          <thead><tr><th>项目</th><th>分类</th><th>计划</th><th>实际</th><th>差额</th></tr></thead>
          <tbody>{items.map((item) => (
            <tr key={item.monthly_item_id}>
              <th scope="row">{item.name}</th>
              <td>{categoryLabel(item.category)}</td>
              <td>{formatMoney(item.planned_amount, currency)}</td>
              <td>{formatMoney(item.actual_amount, currency)}</td>
              <td>{formatMoney(item.variance_amount, currency)}</td>
            </tr>
          ))}</tbody>
        </table>
      </div>
    </section>
  );
}
