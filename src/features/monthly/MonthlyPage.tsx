import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useRef, useState, type ReactNode } from "react";
import { Link, useSearchParams } from "react-router-dom";

import { entryRateInput } from "../../shared/api/entryRateSnapshot";
import {
  createActualEntry,
  createManualMonthlyItem,
  getStartupStatus,
  initializeMonth,
  listExchangeRates,
  listMonthlyItems,
  previewMonth,
  queryKeys,
  updateActualEntry,
  type ActualEntry,
  type ActualEntryInput,
  type ExchangeRate,
  type MonthPreview,
  type MonthlyItem,
  type StartupStatus,
} from "../../shared/api/finance";
import { getDomainContract } from "../../shared/api/domain";
import { describeError, isAppError } from "../../shared/formatting/errors";
import { isValidMonth, monthLabel } from "../../shared/formatting/finance";
import { Dialog } from "../../shared/components/Dialog";
import { EmptyState } from "../../shared/components/EmptyState";
import { Select } from "../../shared/components/Select";
import { QueryErrorState } from "../../shared/components/QueryState";
import { AutomaticEntryNotices } from "../automatic/AutomaticEntryNotices";
import { refreshFinancialQueries } from "../automatic/refreshFinancialQueries";
import { MonthlyDetailDrawer } from "./MonthlyDetailDrawer";
import { MonthlyWorkspace } from "./MonthlyWorkspaceView";
import {
  canAddMonthlyEntry,
  defaultActualEntryDate,
  defaultMonthlyWorkspaceFilters,
  filterAndSortMonthlyItems,
  type MonthlyWorkspaceFilters,
} from "./monthlyWorkspace";
import { EntryMoneyFields } from "./EntryMoneyFields";
import { useEntryMoney } from "./useEntryMoney";

type EntryDialogRequest = { item: MonthlyItem; existing?: ActualEntry } | null;

type WorkspaceDialog =
  | { kind: "category" | "initialize"; month: string }
  | { kind: "detail"; month: string; id: string };

export function MonthlyPage() {
  const [searchParams] = useSearchParams();
  const startup = useQuery({ queryKey: queryKeys.startup, queryFn: () => getStartupStatus() });
  if (!startup.data) {
    return startup.isError
      ? <QueryErrorState error={startup.error} retrying={startup.isFetching} onRetry={() => void startup.refetch()} />
      : <section className="state-card">正在读取本月…</section>;
  }
  return <MonthlyWorkspacePage key={searchParams.toString()} startup={startup.data} />;
}

function MonthlyWorkspacePage({ startup }: { startup: StartupStatus }) {
  const queryClient = useQueryClient();
  const [searchParams] = useSearchParams();
  const ratesQuery = useQuery({ queryKey: queryKeys.rates, queryFn: () => listExchangeRates() });
  const currentMonth = startup.current_month;
  const requestedMonth = searchParams.get("month");
  const pageMonth = isValidMonth(requestedMonth) ? requestedMonth : currentMonth;
  const [dialog, setDialog] = useState<WorkspaceDialog | null>(() => {
    const id = searchParams.get("item");
    return id ? { kind: "detail", month: pageMonth, id } : null;
  });
  // A startup refresh may advance the calendar while a draft is open.
  const month = dialog?.month ?? pageMonth;
  const selectedItemId = dialog?.kind === "detail" ? dialog.id : null;
  const openCategory = () => setDialog({ kind: "category", month });
  const openDetail = (id: string) => setDialog({ kind: "detail", month, id });
  const isCurrentMonth = month === currentMonth;
  const isHistoricalMonth = Boolean(currentMonth && month < currentMonth);
  const itemsQuery = useQuery({
    queryKey: queryKeys.monthly(month),
    queryFn: () => listMonthlyItems(month),
    enabled: Boolean(month),
  });
  const previewQuery = useQuery({
    queryKey: queryKeys.monthPreview(month),
    queryFn: () => previewMonth({ month }),
    enabled: Boolean(month),
  });
  const [filters, setFilters] = useState<MonthlyWorkspaceFilters>(defaultMonthlyWorkspaceFilters);
  const [entryDialog, setEntryDialog] = useState<EntryDialogRequest>(null);

  const invalidateMonth = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: queryKeys.startup }),
      refreshFinancialQueries(queryClient, { kind: "monthly", month }),
    ]);
  };
  const items = useMemo(() => itemsQuery.data ?? [], [itemsQuery.data]);
  const visibleItems = useMemo(() => filterAndSortMonthlyItems(items, filters), [filters, items]);
  const selectedItem = items.find((item) => item.id === selectedItemId) ?? null;

  const rateWarning = ratesQuery.isError
    ? <QueryErrorState error={ratesQuery.error} title="汇率暂时无法读取" retrying={ratesQuery.isFetching} onRetry={() => void ratesQuery.refetch()} />
    : null;
  const conflicts = previewQuery.data?.items.filter((item) => item.status === "CONFLICT") ?? [];

  return (
    <div className="monthly-page">
      <header className="page-header">
        <div>
          {isHistoricalMonth && <Link className="back-link" to={`/history/${month}`}>← 返回该月报表</Link>}
          <p className="eyebrow">{isHistoricalMonth ? "历史月调整" : "月度执行"}</p>
          <h1>{month ? monthLabel(month) : "正在读取本月"}</h1>
          <p>{isHistoricalMonth
            ? "按实际归属月份补录、编辑或删除条目；计划快照仍保持冻结。"
            : "查看预算类目、补充临时类目并记录实际收支。"}</p>
        </div>
        <div className="header-actions"><button className="button button-primary" type="button" onClick={openCategory}>添加临时类目</button></div>
      </header>

      {startup.error && (
        <div className="inline-error" role="alert">
          当前自然月自动初始化失败：{describeError(startup.error)}
        </div>
      )}
      {startup.initialization && startup.initialization.created_count > 0 && isCurrentMonth && (
        <div className="success-banner" role="status">
          当前月已自动检查：新增 {startup.initialization.created_count} 项，保留 {startup.initialization.skipped_existing_count} 项。
        </div>
      )}

      <AutomaticEntryNotices month={month} currentMonth={currentMonth} />

      {!dialog && rateWarning}
      {conflicts.length > 0 && (
        <div className="inline-error" role="alert">
          「{conflicts.map((item) => item.name).join("、")}」的规则与已有实际记录的分类或收支方向冲突。请先核对规则，再补齐该月预算。
        </div>
      )}

      {conflicts.length === 0 && previewQuery.data && (previewQuery.data.candidate_count > 0 || previewQuery.data.missing_currencies.length > 0) && (
        <MonthContext
          preview={previewQuery.data}
          hasItems={(itemsQuery.data?.length ?? 0) > 0}
          onInitialize={() => setDialog({ kind: "initialize", month })}
        />
      )}
      {(itemsQuery.isError || previewQuery.isError) && (
        <QueryErrorState error={itemsQuery.error ?? previewQuery.error} retrying={itemsQuery.isFetching || previewQuery.isFetching} onRetry={() => void Promise.all([itemsQuery.refetch(), previewQuery.refetch()])} />
      )}
      {(itemsQuery.isPending || previewQuery.isPending) && <section className="state-card">正在读取这个月份的快照…</section>}

      {itemsQuery.data && itemsQuery.data.length > 0 && (
        <MonthlyWorkspace
          filters={filters}
          items={itemsQuery.data}
          month={isHistoricalMonth ? month : undefined}
          onFiltersChange={setFilters}
          onSelectItem={openDetail}
          selectedItemId={selectedItemId}
          visibleItems={visibleItems}
        />
      )}

      {itemsQuery.data?.length === 0 && previewQuery.data?.candidate_count === 0 && previewQuery.data.missing_currencies.length === 0 && (
        <EmptyState eyebrow="该月还没有数据" title="先添加一个临时类目" description={`临时类目只属于 ${month}，创建后可在详情中记录收入、支出、退款或冲减。`} action={<div className="empty-actions"><button className="button button-primary" type="button" onClick={openCategory}>添加临时类目</button>{isCurrentMonth && <Link className="button button-secondary" to="/goals">配置下月预算（可选）</Link>}</div>} />
      )}

      {dialog?.kind === "initialize" && previewQuery.data && (
        <InitializationDialog
          month={month}
          preview={previewQuery.data}
          rates={ratesQuery.data ?? []}
          rateWarning={rateWarning}
          hasItems={items.length > 0}
          onClose={() => setDialog(null)}
          onInitialized={async () => {
            setDialog(null);
            await invalidateMonth();
          }}
        />
      )}
      {dialog?.kind === "category" && (
        <TemporaryCategoryDialog
          month={month}
          pageMonth={pageMonth}
          onSwitchMonth={() => setDialog({ kind: "category", month: pageMonth })}
          onClose={() => setDialog(null)}
          onCreated={async (item) => {
            openDetail(item.id);
            await invalidateMonth();
          }}
        />
      )}
      {selectedItem && (
        <MonthlyDetailDrawer
          entryDialogOpen={Boolean(entryDialog)}
          rateWarning={rateWarning}
          item={selectedItem}
          key={selectedItem.id}
          onAddEntry={(item) => { if (canAddMonthlyEntry(item)) setEntryDialog({ item }); }}
          onClose={() => { setEntryDialog(null); setDialog(null); }}
          onDeleted={async () => {
            setDialog(null);
            await invalidateMonth();
          }}
          onEditEntry={(item, existing) => setEntryDialog({ item, existing })}
          onSaved={invalidateMonth}
        />
      )}
      {entryDialog && (
        <EntryDialog
          rates={ratesQuery.data ?? []}
          rateWarning={rateWarning}
          existing={entryDialog.existing}
          item={entryDialog.item}
          onClose={() => setEntryDialog(null)}
          onSaved={async () => {
            setEntryDialog(null);
            await invalidateMonth();
          }}
        />
      )}
    </div>
  );
}

function MonthContext({ preview, hasItems, onInitialize }: { preview: MonthPreview; hasItems: boolean; onInitialize: () => void }) {
  const canInitialize = preview.candidate_count > 0 || preview.missing_currencies.length > 0;
  const contextLabel = preview.direction === "HISTORICAL"
    ? "历史月份"
    : preview.direction === "FUTURE"
      ? "未来月份"
      : "当前自然月";
  const pendingCount = preview.candidate_count + preview.items.filter((item) => item.status === "MISSING_RATE").length;
  const contextCopy = `有 ${pendingCount} 项预算尚未加入该月，补齐后即可记录实际收支。`;
  return (
    <section className={`month-context context-${preview.direction.toLowerCase()}`}>
      <div><span className="section-label">{contextLabel}</span><strong>{contextCopy}</strong></div>
      <dl>
        <div><dt>已存在</dt><dd>{preview.existing_count}</dd></div>
        <div><dt>待补齐</dt><dd>{pendingCount}</dd></div>
      </dl>
      {preview.missing_currencies.length > 0 && <p className="warning-text">缺少汇率：{preview.missing_currencies.join("、")}</p>}
      {canInitialize && (
        <button className="button button-primary" type="button" onClick={onInitialize}>
          {hasItems ? "补齐该月规则" : "初始化该月"}
        </button>
      )}
    </section>
  );
}

function TemporaryCategoryDialog({ month, pageMonth, onSwitchMonth, onClose, onCreated }: {
  month: string;
  pageMonth: string;
  onSwitchMonth: () => void;
  onClose: () => void;
  onCreated: (item: MonthlyItem) => Promise<void>;
}) {
  const contractQuery = useQuery({ queryKey: queryKeys.domain, queryFn: () => getDomainContract() });
  const [name, setName] = useState("");
  const [category, setCategory] = useState("ESSENTIAL_EXPENSE");
  const [note, setNote] = useState("");
  const creating = useRef(false);
  const mutation = useMutation({
    mutationFn: () => createManualMonthlyItem({
      name: name.trim(),
      month,
      category,
      note: note.trim() || undefined,
    }),
    onSuccess: onCreated,
    onSettled: () => { creating.current = false; },
  });
  const create = () => {
    if (creating.current || !name.trim() || !category) return;
    creating.current = true;
    mutation.mutate();
  };
  const close = () => { if (!creating.current) onClose(); };

  return <Dialog
    className="temporary-category-dialog"
    eyebrow={month}
    title="添加临时类目"
    onClose={close}
    footer={<>
      <button className="button button-quiet" disabled={mutation.isPending} type="button" onClick={close}>取消</button>
      <button className="button button-primary" disabled={mutation.isPending || !name.trim() || !category} type="button" onClick={create}>{mutation.isPending ? "创建中…" : "创建临时类目"}</button>
    </>}
  >
    {month !== pageMonth && (
      <div className="notice notice-warning" role="status">
        当前月份已切换到 {pageMonth}。继续创建将保存到原月份 {month}。
        <button type="button" className="text-button" disabled={mutation.isPending} onClick={onSwitchMonth}>改为 {pageMonth}</button>
      </div>
    )}
    <p className="dialog-intro">临时类目只属于 {month}，不进入周期预算；创建后可在项目详情中添加实际条目，也可连同其条目一起删除。</p>
    <fieldset className="form-fields" disabled={mutation.isPending}>
    <label>类目名称<input autoFocus data-dialog-initial-focus placeholder="例如：临时维修、一次性奖金" value={name} onChange={(event) => setName(event.target.value)} /></label>
    <label>财务类别<Select ariaLabel="财务类别" value={category} onChange={setCategory} options={(contractQuery.data?.categories ?? []).map((option) => ({ value: option.code, label: option.label, description: flowForCategory(option.code) === "INCOME" ? "收入" : "支出" }))} /></label>
    <label>备注（可选）<textarea rows={3} value={note} onChange={(event) => setNote(event.target.value)} /></label>
    </fieldset>
    {mutation.isError && <div className="inline-error" role="alert">{describeError(mutation.error)}</div>}
  </Dialog>;
}

function EntryDialog({ rates, rateWarning, item, existing, onClose, onSaved }: {
  rates: ExchangeRate[];
  rateWarning: ReactNode;
  item: MonthlyItem;
  existing?: ActualEntry;
  onClose: () => void;
  onSaved: () => Promise<void>;
}) {
  const { month, flow_type: flow } = item;
  const [occurredOn, setOccurredOn] = useState(existing?.occurred_on ?? defaultActualEntryDate(month));
  const [effect, setEffect] = useState<"INCREASE" | "DECREASE">(existing?.effect ?? "INCREASE");
  const money = useEntryMoney(item.currency, occurredOn, rates, existing);
  const [saveAttempted, setSaveAttempted] = useState(false);
  const [note, setNote] = useState(existing?.note ?? "");
  const [detailGroup, setDetailGroup] = useState(existing?.detail_group ?? "");
  const savingEntry = useRef(false);
  const mutation = useMutation({
    mutationFn: (input: ActualEntryInput) => existing
      ? updateActualEntry({ ...input, id: existing.id })
      : createActualEntry(input),
    onSuccess: onSaved,
    onSettled: () => { savingEntry.current = false; },
  });
  const busy = mutation.isPending || money.manual.isPending;
  const increaseLabel = flow === "EXPENSE" ? "支出" : "收入";
  const decreaseLabel = flow === "EXPENSE" ? "退款" : "冲减";
  const entryLabel = flow === "EXPENSE" ? "支出或退款" : "收入或冲减";
  const lastDate = month + "-" + new Date(Number(month.slice(0,4)), Number(month.slice(5,7)), 0).getDate();
  const dateValid = occurredOn >= month + "-01" && occurredOn <= lastDate;
  const saveEntry = () => {
    if (savingEntry.current || !money.canSubmit || !money.snapshot) return;
    setSaveAttempted(true);
    if (!dateValid || !money.evaluation.ok) return;
    savingEntry.current = true;
    mutation.mutate({
      monthlyItemId: item.id,
      occurredOn,
      effect,
      amount: money.evaluation.amount,
      currency: money.currency,
      ...entryRateInput(money.snapshot),
      note: note.trim() || undefined,
      detailGroup: detailGroup.trim() || undefined,
    });
  };
  const close = () => { if (!savingEntry.current && !money.manual.isPending) onClose(); };
  return <Dialog
    className="entry-dialog"
    eyebrow={item.item_name}
    title={(existing ? "编辑" : "添加") + entryLabel}
    onClose={close}
    footer={<>
      <button className="button button-quiet" disabled={busy} type="button" onClick={close}>取消</button>
      <button className="button button-primary" disabled={busy || !money.canSubmit} type="button" onClick={saveEntry}>{mutation.isPending ? "保存中…" : "保存条目"}</button>
    </>}
  >
    {rateWarning}
    <fieldset className="form-fields" disabled={busy}>
      <div className="entry-detail-grid">
        <label>日期<input aria-label="日期" type="date" min={month + "-01"} max={lastDate} value={occurredOn} onChange={(event) => setOccurredOn(event.target.value)} />
          {saveAttempted && !dateValid && <em role="alert">请选择 {month} 内的日期。</em>}
        </label>
        <label>类型<Select ariaLabel="类型" value={effect} onChange={(value) => setEffect(value as "INCREASE" | "DECREASE")} options={[{ value: "INCREASE", label: increaseLabel }, { value: "DECREASE", label: decreaseLabel }]} /></label>
      </div>
      <EntryMoneyFields money={money} attempted={saveAttempted} disabled={busy} currencyLabel="实际条目币种" />
      <label>备注（可选）<textarea rows={2} value={note} onChange={(event) => setNote(event.target.value)} /></label>
      {(item.item_origin === "SPECIAL_PROJECT" || existing?.detail_group) && <label>明细分组（可选）<input value={detailGroup} onChange={(event) => setDetailGroup(event.target.value)} placeholder="例如：交通、住宿、材料" /></label>}
    </fieldset>
    {mutation.isError && <div className="inline-error" role="alert">{describeError(mutation.error)}</div>}
  </Dialog>;
}

function flowForCategory(category: string): "INCOME" | "EXPENSE" {
  return ["FIXED_INCOME", "VARIABLE_INCOME"].includes(category) ? "INCOME" : "EXPENSE";
}

function InitializationDialog({
  month,
  preview,
  rates,
  rateWarning,
  hasItems,
  onClose,
  onInitialized,
}: {
  month: string;
  preview: MonthPreview;
  rates: ExchangeRate[];
  rateWarning: ReactNode;
  hasItems: boolean;
  onClose: () => void;
  onInitialized: () => Promise<void>;
}) {
  const client = useQueryClient();
  const initializing = useRef(false);
  const [understood, setUnderstood] = useState(false);
  const [overrides, setOverrides] = useState<Record<string, string>>({});
  const mutation = useMutation({
    mutationFn: () => {
      const rateOverrides = Object.entries(overrides)
        .filter(([, rate]) => rate.trim())
        .map(([currency, rate]) => ({ currency, rate: rate.trim() }));
      return initializeMonth({ month, confirmed: true, rateOverrides });
    },
    onSuccess: onInitialized,
    onError: async (error) => {
      if (isAppError(error) && error.error_code === "MONTHLY_SNAPSHOT_CONFLICT") {
        setUnderstood(false);
        await client.invalidateQueries({ queryKey: queryKeys.monthPreview(month) });
      }
    },
    onSettled: () => { initializing.current = false; },
  });
  const conflict = preview.items.some((item) => item.status === "CONFLICT");
  const canSubmit = understood && !conflict && preview.missing_currencies.every((currency) => overrides[currency]?.trim());
  const submit = () => {
    if (initializing.current || !canSubmit) return;
    initializing.current = true;
    mutation.mutate();
  };
  const close = () => { if (!initializing.current) onClose(); };
  return (
      <Dialog
        className="initialization-dialog"
        eyebrow={preview.direction === "HISTORICAL" ? "历史补录" : "月度预算"}
        title={hasItems ? `补齐 ${month} 规则` : `初始化 ${month}`}
        onClose={close}
        footer={<>
          <button className="button button-quiet" disabled={mutation.isPending} type="button" onClick={close}>取消</button>
          <button className="button button-primary" disabled={!canSubmit || mutation.isPending} type="button" onClick={submit}>
            {mutation.isPending ? (hasItems ? "补齐中…" : "初始化中…") : (hasItems ? "确认补齐规则" : "确认创建月度快照")}
          </button>
        </>}
      >
        {rateWarning}
        {conflict && <p className="inline-error" role="alert">已有实际与当前规则冲突，请先核对规则。</p>}
        <p className="dialog-intro">{hasItems ? "只补充尚未加入该月的预算，已有计划金额和实际记录均会保留。" : "将适用于该月的预算加入月度执行，之后即可记录实际收支。"}</p>
        <div className="notice notice-warning">
          {preview.direction === "HISTORICAL"
            ? "当前汇率不一定代表当时汇率。你可以为本次补录临时覆盖汇率；覆盖值不会保存到汇率设置。"
            : "加入该月后，计划金额不再随预算规则或汇率变化。"}
        </div>
        <fieldset className="form-fields" disabled={mutation.isPending}>
        {rates.filter((rate) => !rate.is_base_currency).length > 0 && (
          <details>
            <summary>本次临时汇率覆盖（可选）</summary>
            <div className="override-grid">
              {rates.filter((rate) => !rate.is_base_currency).map((rate) => (
                <label key={rate.currency}>{rate.currency}<input inputMode="decimal" placeholder={"当前 " + rate.rate} value={overrides[rate.currency] ?? ""} onChange={(event) => setOverrides((current) => ({ ...current, [rate.currency]: event.target.value }))} /></label>
              ))}
            </div>
          </details>
        )}
        {preview.missing_currencies.map((currency) => (
          <label key={currency}>{currency} 临时汇率（必填）<input inputMode="decimal" value={overrides[currency] ?? ""} onChange={(event) => setOverrides((current) => ({ ...current, [currency]: event.target.value }))} /></label>
        ))}
        <label className="check-row"><input type="checkbox" checked={understood} onChange={(event) => setUnderstood(event.target.checked)} /><span>{hasItems ? "确认补充缺少的预算，保留已有计划和实际记录。" : "确认将预算加入该月，加入后计划金额保持不变。"}</span></label>
        </fieldset>
        {mutation.isError && <div className="inline-error" role="alert">{describeError(mutation.error)}</div>}
        {mutation.isSuccess && <div className="inline-success" role="status">{hasItems ? "规则已补齐。" : "月份已初始化。"}</div>}
      </Dialog>
  );
}
