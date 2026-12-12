import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useSearchParams } from "react-router-dom";
import { getSettings, getStartupStatus, queryKeys } from "../../shared/api/finance";
import { deleteLoanAdvance, deleteLoanPayment, getLoan, listLoans, loanQueryKeys, updateLoanMetadata, type Loan, type LoanAdvance, type LoanDetail, type LoanDirection, type LoanPayment } from "../../shared/api/loans";
import { Dialog } from "../../shared/components/Dialog";
import { EmptyState } from "../../shared/components/EmptyState";
import { Select } from "../../shared/components/Select";
import { describeError } from "../../shared/formatting/errors";
import { formatMoney } from "../../shared/formatting/finance";
import { refreshFinancialQueries } from "../automatic/refreshFinancialQueries";
import { LoanAdvanceEditor, LoanEditor, LoanPaymentEditor, LoanScheduleEditor } from "./LoanEditors";
import { LoanMonthCard } from "./LoanMonthCard";
import { LoanDetailView } from "./LoanDetailView";
import type { LoanActivity } from "./LoanActivityTable";

type Editor = { kind: "loan"; loan?: Loan } | { kind: "schedule"; detail: LoanDetail } | { kind: "payment"; detail: LoanDetail; payment?: LoanPayment } | { kind: "advance"; loan: Loan; advance?: LoanAdvance };
type Deletion = LoanActivity & { loan: Loan };

function matches(loan: Loan, status: string, search: string) {
  return (status === "ALL" || loan.archived === (status === "ARCHIVED"))
    && [loan.name, loan.counterparty, loan.note].some((field) => field?.toLowerCase().includes(search.trim().toLowerCase()));
}

export function LoansPage() {
  const client = useQueryClient();
  const [params, setParams] = useSearchParams();
  const [direction, setDirection] = useState<LoanDirection>("BORROWED");
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState("ACTIVE");
  const [editor, setEditor] = useState<Editor | null>(null);
  const [deletion, setDeletion] = useState<Deletion | null>(null);
  const [feedback, setFeedback] = useState("");
  const list = useQuery({ queryKey: loanQueryKeys.list, queryFn: () => listLoans() });
  const settings = useQuery({ queryKey: queryKeys.settings, queryFn: () => getSettings() });
  const startup = useQuery({ queryKey: queryKeys.startup, queryFn: () => getStartupStatus() });
  const explicitId = params.get("id");
  const explicitLoan = list.data?.find((loan) => loan.id === explicitId);
  const activeDirection = explicitLoan?.direction ?? direction;
  // Links from the monthly workspace may target an archived loan in either direction.
  const activeStatus = explicitLoan && status !== "ALL" ? (explicitLoan.archived ? "ARCHIVED" : "ACTIVE") : status;
  const filtered = (list.data ?? []).filter((loan) => loan.direction === activeDirection && matches(loan, activeStatus, search));
  const filter = (nextStatus: string, nextSearch: string) => {
    setDirection(activeDirection);
    setStatus(nextStatus);
    setSearch(nextSearch);
    if (explicitId && (!explicitLoan || !matches(explicitLoan, nextStatus, nextSearch))) {
      setParams({}, { replace: true });
    }
  };
  const missing = Boolean(explicitId && list.isSuccess && !explicitLoan);
  const id = missing ? "" : filtered.find((loan) => loan.id === explicitId)?.id ?? filtered[0]?.id ?? "";
  const detail = useQuery({ queryKey: loanQueryKeys.detail(id), queryFn: () => getLoan(id), enabled: Boolean(id) });
  const refresh = (loanId: string | undefined) => refreshFinancialQueries(client, { kind: "loan", id: loanId || undefined });
  const saved = async (created?: Loan) => {
    const target = created ?? (editor && ("detail" in editor ? editor.detail.loan : editor.loan));
    setEditor(null);
    setFeedback("借贷记录已保存，余额和月度统计已同步更新。");
    await refresh(target?.id);
    if (created) {
      setDirection(created.direction);
      setStatus("ACTIVE");
      setSearch("");
      setParams({ id: created.id });
    }
  };
  const archive = useMutation({
    mutationFn: (loan: Loan) => updateLoanMetadata({ id: loan.id, name: loan.name, counterparty: loan.counterparty, note: loan.note ?? undefined, archived: !loan.archived }),
    onSuccess: async (_, target) => {
      if (id === target.id) {
        setDirection(activeDirection);
        setStatus(activeStatus);
        setParams({}, { replace: true });
      }
      await refresh(target.id);
    },
  });
  const remove = useMutation({
    mutationFn: ({ kind, record }: Deletion) => {
      const input = { id: record.id, expectedUpdatedAt: record.updated_at };
      return kind === "advance" ? deleteLoanAdvance(input) : deleteLoanPayment(input);
    },
    onSuccess: async (_, { kind, loan }) => {
      setDeletion(null);
      setFeedback(kind === "advance" ? "追加记录已删除，本金余额与现金流已更新。" : "实际收付已删除，本金余额和关联月度收支已同步更新。");
      await refresh(loan.id);
    },
  });
  const loanDetail = detail.data;
  const loan = loanDetail?.loan;
  const ready = Boolean(settings.data && startup.data);
  return <div className="loans-page">
    <header className="page-header compact-header"><div><p className="eyebrow">贷款与借款跟踪</p><h1>借贷</h1><p>安排还款日期，核对每笔实还与回款；本金往来独立统计，利息及费用计入月度收支。</p></div><button className="button button-primary" disabled={!ready} onClick={() => setEditor({ kind: "loan" })} type="button">新建借贷</button></header>
    {feedback && <div className="success-banner" role="status">{feedback}</div>}
    {(list.isError || settings.isError || startup.isError) && <div className="inline-error" role="alert">{describeError(list.error ?? settings.error ?? startup.error)}<button className="text-button" onClick={() => void Promise.all([list.refetch(), settings.refetch(), startup.refetch()])} type="button">重试</button></div>}
    {startup.data && <LoanMonthCard month={startup.data.current_month} workspace />}
    <div className="loan-toolbar">
      <div className="loan-direction-tabs" aria-label="借贷方向">{(["BORROWED", "LENT"] as const).map((value) => <button aria-pressed={activeDirection === value} className={activeDirection === value ? "button button-primary" : "button button-secondary"} key={value} onClick={() => { setDirection(value); setParams({}); }} type="button">{value === "BORROWED" ? "我需偿还" : "待他人归还"}</button>)}</div>
      <input aria-label="搜索借贷" type="search" placeholder="搜索名称或对方" value={search} onChange={(event) => filter(activeStatus, event.target.value)} />
      <Select ariaLabel="借贷状态" value={activeStatus} onChange={(value) => filter(value, search)} options={[{ value: "ACTIVE", label: "未归档" }, { value: "ARCHIVED", label: "已归档" }, { value: "ALL", label: "全部" }]} />
    </div>
    {list.isPending && <section className="state-card">正在读取借贷…</section>}
    {missing && <div className="inline-error" role="alert">找不到指定的借贷记录。<button className="text-button" type="button" onClick={() => setParams({}, { replace: true })}>返回列表</button></div>}
    {list.isSuccess && filtered.length === 0 && !missing && (search || activeStatus === "ARCHIVED"
      ? <EmptyState title="没有匹配的借贷" description="请调整搜索内容或借贷状态。" action={<button className="button button-secondary" type="button" onClick={() => filter("ALL", "")}>清除筛选</button>} />
      : <EmptyState title={activeDirection === "BORROWED" ? "记录一笔需要偿还的借款" : "记录一笔借给他人的款项"} description="可从借款发生日完整记录，也可从已有剩余本金开始跟踪。" action={<button className="button button-secondary" disabled={!ready} type="button" onClick={() => setEditor({ kind: "loan" })}>新建借贷</button>} />)}
    {filtered.length > 0 && <div className="loan-workspace">
      <aside className="loan-list" aria-label="借贷列表">{filtered.map((item) => <button className={id === item.id ? "loan-list-item selected" : "loan-list-item"} aria-pressed={id === item.id} key={item.id} type="button" onClick={() => { setParams({ id: item.id }); }}><strong title={item.name}>{item.name}</strong><span title={item.counterparty}>{item.counterparty} · {item.plan_review_required ? "计划待核对" : item.status === "SETTLED" ? "已结清" : item.overdue_total !== "0.00" ? "有逾期" : "进行中"}</span><small>剩余本金 {formatMoney(item.remaining_principal, item.currency)}</small><small>{item.next_due_on ? "最近待还 " + item.next_due_on : "未安排后续还款"}</small></button>)}</aside>
      <div className="loan-detail">
        {detail.isPending && id && <section className="state-card">正在读取借贷详情…</section>}
        {detail.isError && <div className="inline-error" role="alert">{describeError(detail.error)}<button className="text-button" onClick={() => void detail.refetch()} type="button">重试详情</button></div>}
        {loanDetail && loan && <>
          <LoanDetailView
            key={loan.id}
            detail={loanDetail}
            archiving={archive.isPending}
            archiveError={archive.variables?.id === loan.id ? archive.error : null}
            onEditMetadata={() => setEditor({ kind: "loan", loan })}
            onArchive={() => archive.mutate(loan)}
            onAddAdvance={() => setEditor({ kind: "advance", loan })}
            onAddPayment={() => setEditor({ kind: "payment", detail: loanDetail })}
            onSchedule={() => setEditor({ kind: "schedule", detail: loanDetail })}
            onEditActivity={(activity) => setEditor(activity.kind === "advance" ? { kind: "advance", loan, advance: activity.record } : { kind: "payment", detail: loanDetail, payment: activity.record })}
            onDeleteActivity={(activity) => { remove.reset(); setDeletion({ ...activity, loan }); }}
          />
        </>}
      </div>
    </div>}
    {editor?.kind === "loan" && <LoanEditor loan={editor.loan} direction={activeDirection} currency={settings.data?.base_currency ?? "CNY"} onClose={() => setEditor(null)} onSaved={saved} />}
    {editor?.kind === "schedule" && <LoanScheduleEditor detail={loanDetail?.loan.id === editor.detail.loan.id ? loanDetail : editor.detail} onClose={() => setEditor(null)} onSaved={saved} />}
    {editor?.kind === "payment" && <LoanPaymentEditor detail={editor.detail} payment={editor.payment} onClose={() => setEditor(null)} onSaved={saved} />}
    {editor?.kind === "advance" && <LoanAdvanceEditor loan={editor.loan} advance={editor.advance} onClose={() => setEditor(null)} onSaved={saved} />}
    {deletion && <Dialog eyebrow={deletion.loan.name} className="loan-dialog" title={deletion.kind === "advance" ? "删除这笔追加记录？" : "删除这笔实际收付？"} onClose={() => { if (!remove.isPending) setDeletion(null); }} footer={<>
      <button className="button button-quiet" disabled={remove.isPending} onClick={() => setDeletion(null)} type="button">取消</button>
      <button className="button button-danger" disabled={remove.isPending} onClick={() => remove.mutate(deletion)} type="button">确认删除</button>
    </>}>
      <p>{deletion.record.occurred_on}，合计 {formatMoney(deletion.kind === "advance" ? deletion.record.principal : deletion.record.total, deletion.loan.currency)}。</p>
      <p>{deletion.kind === "advance" ? "删除会重新计算剩余本金与发生月的本金现金流。" : "删除会撤销本次还款分配并同步移除关联的月度利息及费用，剩余本金会重新计算。"}</p>
      {remove.isError && <div className="inline-error" role="alert">{describeError(remove.error)}</div>}
    </Dialog>}
  </div>;
}
