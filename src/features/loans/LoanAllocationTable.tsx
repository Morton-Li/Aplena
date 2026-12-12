import { useMemo, useState } from "react";
import type { LoanAllocation, LoanInstallment } from "../../shared/api/loans";
import { Select } from "../../shared/components/Select";
import { allocationFields, allocationLabels } from "./loanAllocation";

const pageSize = 20;

interface LoanAllocationTableProps {
  title: string;
  rows: LoanAllocation[];
  installments: LoanInstallment[];
  editing: boolean;
  busy: boolean;
  error: string | null;
  onChange: (rows: LoanAllocation[]) => void;
  onReset: () => void;
}

export function LoanAllocationTable({
  title, rows, installments, editing, busy, error, onChange, onReset,
}: LoanAllocationTableProps) {
  const [page, setPage] = useState(0);
  const pages = Math.max(1, Math.ceil(rows.length / pageSize));
  const current = Math.min(page, pages - 1);
  const start = current * pageSize;
  // All visible rows share one option list. Select mounts its listbox only when opened.
  const options = useMemo(() => [
    { value: "", label: "未约定 / 额外收付" },
    ...installments.filter((row) => editing || !row.superseded).map((row) => ({
      value: row.id,
      label: row.due_on + " · 第" + row.position + "期" + (row.superseded ? "（旧版）" : ""),
    })),
  ], [editing, installments]);
  const update = (index: number, field: keyof LoanAllocation, value: string) => {
    const changed = rows.slice();
    changed[index] = { ...rows[index], [field]: field === "installmentId" ? value || null : value };
    onChange(changed);
  };
  const add = () => {
    onChange([...rows, { installmentId: null, principal: "0.00", interest: "0.00", fees: "0.00" }]);
    setPage(Math.floor(rows.length / pageSize));
  };

  return <section className="loan-allocation-preview">
    <h3>{title}</h3>
    <p className="chart-note">分配的各项合计须分别等于上面的本金、利息和费用。</p>
    {error && <div className="inline-error" role="alert">{error}</div>}
    {rows.length > 0 && <div className="table-scroll loan-table-scroll">
      <table className="data-table loan-edit-table">
        <caption className="sr-only">{title}</caption>
        <thead><tr><th>对应期次</th><th>本金</th><th>利息</th><th>费用</th><th>操作</th></tr></thead>
        <tbody>{rows.slice(start, start + pageSize).map((row, offset) => {
          const index = start + offset;
          const label = `第${index + 1}条分配`;
          return <tr key={index}>
            <td><Select ariaLabel={label + "期次"} disabled={busy} value={row.installmentId ?? ""}
              onChange={(value) => update(index, "installmentId", value)} options={options} /></td>
            {allocationFields.map((field) => <td key={field}>
              <input aria-label={label + allocationLabels[field]} disabled={busy} inputMode="decimal"
                value={row[field]} onChange={(event) => update(index, field, event.target.value)} />
            </td>)}
            <td><button className="text-button danger-text" type="button" disabled={busy}
              onClick={() => onChange(rows.filter((_, position) => position !== index))}>移除</button></td>
          </tr>;
        })}</tbody>
      </table>
    </div>}
    {pages > 1 && <div className="loan-pagination">
      <button className="button button-quiet" type="button" disabled={current === 0} onClick={() => setPage(current - 1)}>上一页</button>
      <span>{current + 1} / {pages}，共 {rows.length} 条</span>
      <button className="button button-quiet" type="button" disabled={current === pages - 1} onClick={() => setPage(current + 1)}>下一页</button>
    </div>}
    <div className="loan-actions">
      <button className="text-button" type="button" disabled={busy} onClick={add}>添加分配</button>
      <button className="text-button" type="button" disabled={busy} onClick={onReset}>重新自动分配</button>
    </div>
  </section>;
}
