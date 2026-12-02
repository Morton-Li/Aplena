import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";

import { entryRateInput, entryRateSnapshot, type EntryRateSnapshot } from "../../shared/api/entryRateSnapshot";
import {
  createActualEntry,
  createManualMonthlyItem,
  getStartupStatus,
  importReferenceRates,
  initializeMonth,
  listExchangeRates,
  listMonthlyItems,
  previewMonth,
  queryKeys,
  updateActualEntry,
  type ActualEntry,
  type ExchangeRate,
  type MonthPreview,
  type MonthlyItem,
  type RateOverrideInput,
} from "../../shared/api/finance";
import {
  deriveReferenceRate,
  fetchEcbReferenceRates,
  isReferenceRateStale,
  SUPPORTED_CURRENCIES,
} from "../../shared/api/referenceRates";
import { getDomainContract } from "../../shared/api/domain";
import { describeError } from "../../shared/formatting/errors";
import { currencyName, formatEntryRateSource, formatExchangeRate, formatMoney, isValidMonth, monthLabel } from "../../shared/formatting/finance";
import { Dialog } from "../../shared/components/Dialog";
import { EmptyState } from "../../shared/components/EmptyState";
import { Select } from "../../shared/components/Select";
import { QueryErrorState } from "../../shared/components/QueryState";
import { AutomaticEntryNotices } from "../automatic/AutomaticEntryNotices";
import { refreshFinancialQueries } from "../automatic/refreshFinancialQueries";
import { MonthlyDetailDrawer } from "./MonthlyDetailDrawer";
import { MonthlyWorkspace } from "./MonthlyWorkspaceView";
import {
  defaultActualEntryDate,
  defaultMonthlyWorkspaceFilters,
  filterAndSortMonthlyItems,
  type MonthlyWorkspaceFilters,
} from "./monthlyWorkspace";
import {
  evaluateAmountExpression,
  type AmountExpressionError,
} from "./amountExpression";

type EntryDialogRequest = { item: MonthlyItem; existing?: ActualEntry } | null;

export function MonthlyPage() {
  const queryClient = useQueryClient();
  const [searchParams] = useSearchParams();
  const startupQuery = useQuery({ queryKey: queryKeys.startup, queryFn: () => getStartupStatus() });
  const ratesQuery = useQuery({ queryKey: queryKeys.rates, queryFn: () => listExchangeRates() });
  const [previewOverrides, setPreviewOverrides] = useState<RateOverrideInput[]>([]);
  const currentMonth = startupQuery.data?.current_month ?? "";
  const requestedMonth = searchParams.get("month");
  const month = isValidMonth(requestedMonth) ? requestedMonth : currentMonth;
  const isCurrentMonth = month === currentMonth;
  const isHistoricalMonth = Boolean(currentMonth && month < currentMonth);
  const itemsQuery = useQuery({
    queryKey: queryKeys.monthly(month),
    queryFn: () => listMonthlyItems(month),
    enabled: Boolean(month),
  });
  const previewQuery = useQuery({
    queryKey: queryKeys.monthPreview(month, previewOverrides),
    queryFn: () => previewMonth({ month, rateOverrides: previewOverrides }),
    enabled: Boolean(month),
  });
  const [initializing, setInitializing] = useState(false);
  const [filters, setFilters] = useState<MonthlyWorkspaceFilters>(defaultMonthlyWorkspaceFilters);
  const [selectedItemId, setSelectedItemId] = useState<string | null>(() => searchParams.get("item"));
  const [creatingTemporaryCategory, setCreatingTemporaryCategory] = useState(false);
  const [entryDialog, setEntryDialog] = useState<EntryDialogRequest>(null);

  const invalidateMonth = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: queryKeys.startup }),
      refreshFinancialQueries(queryClient),
    ]);
  };
  const items = useMemo(() => itemsQuery.data ?? [], [itemsQuery.data]);
  const visibleItems = useMemo(() => filterAndSortMonthlyItems(items, filters), [filters, items]);
  const selectedItem = items.find((item) => item.id === selectedItemId) ?? null;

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
        <div className="header-actions"><button className="button button-primary" type="button" onClick={() => setCreatingTemporaryCategory(true)}>添加临时类目</button></div>
      </header>

      {startupQuery.data?.error && (
        <div className="inline-error" role="alert">
          当前自然月自动初始化失败：{describeError(startupQuery.data.error)}
        </div>
      )}
      {startupQuery.data?.initialization && startupQuery.data.initialization.created_count > 0 && isCurrentMonth && (
        <div className="success-banner" role="status">
          当前月已自动检查：新增 {startupQuery.data.initialization.created_count} 项，保留 {startupQuery.data.initialization.skipped_existing_count} 项。
        </div>
      )}

      <AutomaticEntryNotices month={month} currentMonth={currentMonth} />

      {ratesQuery.isError && <QueryErrorState error={ratesQuery.error} title="汇率暂时无法读取" retrying={ratesQuery.isFetching} onRetry={() => void ratesQuery.refetch()} />}
      {(initializing || entryDialog) && !ratesQuery.data && ratesQuery.isPending && <p className="state-card" role="status">正在读取录入所需的汇率…</p>}

      {previewQuery.data && (previewQuery.data.candidate_count > 0 || previewQuery.data.missing_currencies.length > 0) && (
        <MonthContext
          preview={previewQuery.data}
          hasItems={(itemsQuery.data?.length ?? 0) > 0}
          onInitialize={() => setInitializing(true)}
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
          onSelectItem={setSelectedItemId}
          selectedItemId={selectedItemId}
          visibleItems={visibleItems}
        />
      )}

      {itemsQuery.data?.length === 0 && previewQuery.data?.candidate_count === 0 && previewQuery.data.missing_currencies.length === 0 && (
        <EmptyState eyebrow="该月还没有数据" title="先添加一个临时类目" description={`临时类目只属于 ${month}，创建后可在详情中记录收入、支出、退款或冲减。`} action={<div className="empty-actions"><button className="button button-primary" type="button" onClick={() => setCreatingTemporaryCategory(true)}>添加临时类目</button>{isCurrentMonth && <Link className="button button-secondary" to="/goals">配置下月预算（可选）</Link>}</div>} />
      )}

      {initializing && previewQuery.data && ratesQuery.data && (
        <InitializationDialog
          month={month}
          preview={previewQuery.data}
          rates={ratesQuery.data}
          hasItems={items.length > 0}
          onClose={() => setInitializing(false)}
          onInitialized={async (overrides) => {
            setPreviewOverrides(overrides);
            setInitializing(false);
            await invalidateMonth();
          }}
        />
      )}
      {creatingTemporaryCategory && (
        <TemporaryCategoryDialog
          month={month}
          onClose={() => setCreatingTemporaryCategory(false)}
          onCreated={async (item) => {
            setCreatingTemporaryCategory(false);
            setSelectedItemId(item.id);
            await invalidateMonth();
          }}
        />
      )}
      {entryDialog && ratesQuery.data && (
        <EntryDialog
          rates={ratesQuery.data}
          existing={entryDialog.existing}
          item={entryDialog.item}
          onClose={() => setEntryDialog(null)}
          onSaved={async () => {
            setEntryDialog(null);
            await invalidateMonth();
          }}
        />
      )}
      {selectedItem && (
        <MonthlyDetailDrawer
          entryDialogOpen={Boolean(entryDialog && ratesQuery.data)}
          item={selectedItem}
          key={selectedItem.id}
          onAddEntry={(item) => setEntryDialog({ item })}
          onClose={() => setSelectedItemId(null)}
          onDeleted={async () => {
            setSelectedItemId(null);
            await invalidateMonth();
          }}
          onEditEntry={(item, existing) => setEntryDialog({ item, existing })}
          onSaved={invalidateMonth}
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

function TemporaryCategoryDialog({ month, onClose, onCreated }: {
  month: string;
  onClose: () => void;
  onCreated: (item: MonthlyItem) => Promise<void>;
}) {
  const contractQuery = useQuery({ queryKey: queryKeys.domain, queryFn: () => getDomainContract() });
  const [name, setName] = useState("");
  const [category, setCategory] = useState("ESSENTIAL_EXPENSE");
  const [note, setNote] = useState("");
  const mutation = useMutation({
    mutationFn: () => createManualMonthlyItem({
      name: name.trim(),
      month,
      category,
      note: note.trim() || undefined,
    }),
    onSuccess: onCreated,
  });

  return <Dialog
    className="temporary-category-dialog"
    eyebrow="本月非预算类目"
    title="添加临时类目"
    onClose={() => { if (!mutation.isPending) onClose(); }}
    footer={<>
      <button className="button button-quiet" disabled={mutation.isPending} type="button" onClick={onClose}>取消</button>
      <button className="button button-primary" disabled={mutation.isPending || !name.trim() || !category} type="button" onClick={() => mutation.mutate()}>{mutation.isPending ? "创建中…" : "创建临时类目"}</button>
    </>}
  >
    <p className="dialog-intro">临时类目只属于 {month}，不进入周期预算；创建后可在项目详情中添加实际条目，也可连同其条目一起删除。</p>
    <fieldset className="form-fields" disabled={mutation.isPending}>
    <label>类目名称<input autoFocus data-dialog-initial-focus placeholder="例如：临时维修、一次性奖金" value={name} onChange={(event) => setName(event.target.value)} /></label>
    <label>财务类别<Select ariaLabel="财务类别" value={category} onChange={setCategory} options={(contractQuery.data?.categories ?? []).map((option) => ({ value: option.code, label: option.label, description: flowForCategory(option.code) === "INCOME" ? "收入" : "支出" }))} /></label>
    <label>备注（可选）<textarea rows={3} value={note} onChange={(event) => setNote(event.target.value)} /></label>
    </fieldset>
    {mutation.isError && <div className="inline-error" role="alert">{describeError(mutation.error)}</div>}
  </Dialog>;
}

function EntryDialog({ rates, item, existing, onClose, onSaved }: { rates: ExchangeRate[]; item: MonthlyItem; existing?: ActualEntry; onClose: () => void; onSaved: () => Promise<void> }) {
  const queryClient = useQueryClient();
  const month = item.month;
  const flow = item.flow_type;
  const [occurredOn, setOccurredOn] = useState(existing?.occurred_on ?? defaultActualEntryDate(month));
  const [effect, setEffect] = useState<"INCREASE" | "DECREASE">(existing?.effect ?? "INCREASE");
  const baseCurrency = item.currency;
  const [currency, setCurrency] = useState(existing?.source_currency ?? baseCurrency);
  const referenceQuery = useQuery({
    queryKey: ["ecb-reference-rates"],
    queryFn: () => fetchEcbReferenceRates(),
    enabled: !existing && currency !== baseCurrency,
    retry: false,
    staleTime: 0,
  });
  const [amount, setAmount] = useState(existing?.source_amount ?? "");
  const [saveAttempted, setSaveAttempted] = useState(false);
  const [note, setNote] = useState(existing?.note ?? "");
  const [detailGroup, setDetailGroup] = useState(existing?.detail_group ?? "");
  const savingEntry = useRef(false);
  const cachedSnapshot = entryRateSnapshot(currency, baseCurrency, occurredOn, rates, existing);
  const officialRate = useMemo(
    () => deriveReferenceRate(referenceQuery.data ?? [], currency, baseCurrency),
    [baseCurrency, currency, referenceQuery.data],
  );
  const ratePreview: EntryRateSnapshot | null = !existing && currency !== baseCurrency && officialRate && !referenceQuery.isError
    ? { ...officialRate, source: "ECB_REFERENCE" }
    : cachedSnapshot;
  const currencyOptions = useMemo(() => Array.from(new Set([
    baseCurrency,
    ...SUPPORTED_CURRENCIES,
    ...rates.map((rate) => rate.currency),
    ...(referenceQuery.data ?? []).map((rate) => rate.currency),
  ])).sort().map((code) => ({ value: code, label: currencyName(code), description: code })), [baseCurrency, rates, referenceQuery.data]);
  const amountEvaluation = evaluateAmountExpression(amount);
  const amountIsInvalid = !amountEvaluation.ok;
  const amountUsesOperators = /[+\-*/×÷()（）]/.test(amount);
  const mutation = useMutation({
    mutationFn: async (resolvedAmount: string) => {
      let exchangeRate = cachedSnapshot;
      if (!existing && currency !== baseCurrency) {
        try {
          const refreshed = await referenceQuery.refetch();
          if (refreshed.error) throw refreshed.error;
          const observations = refreshed.data ?? await fetchEcbReferenceRates();
          const updatedRates = await importReferenceRates({ observations, currencies: [currency] });
          queryClient.setQueryData(queryKeys.rates, updatedRates);
          exchangeRate = entryRateSnapshot(currency, baseCurrency, occurredOn, updatedRates) ?? exchangeRate;
        } catch (error) {
          if (!exchangeRate) throw error;
        }
      }
      if (!exchangeRate) throw new Error(`缺少 ${currency} 可用汇率，请先更新官方汇率。`);
      const input = {
        id: existing?.id,
        monthlyItemId: item.id,
        occurredOn,
        effect,
        amount: resolvedAmount,
        currency,
        ...entryRateInput(exchangeRate),
        note: note.trim() || undefined,
        detailGroup: detailGroup.trim() || undefined,
      };
      return existing ? updateActualEntry({ ...input, id: existing.id }) : createActualEntry(input);
    },
    onSuccess: onSaved,
    onSettled: () => { savingEntry.current = false; },
  });
  const increaseLabel = flow === "EXPENSE" ? "支出" : "收入";
  const decreaseLabel = flow === "EXPENSE" ? "退款" : "冲减";
  const entryLabel = flow === "EXPENSE" ? "支出或退款" : "收入或冲减";
  const saveEntry = () => {
    if (savingEntry.current) return;
    setSaveAttempted(true);
    if (amountEvaluation.ok) {
      savingEntry.current = true;
      mutation.mutate(amountEvaluation.amount);
    }
  };
  return <Dialog
    className="entry-dialog"
    eyebrow={item.item_name}
    title={existing ? `编辑${entryLabel}` : `添加${entryLabel}`}
    onClose={() => { if (!savingEntry.current) onClose(); }}
    footer={<><button className="button button-quiet" disabled={mutation.isPending} type="button" onClick={() => { if (!savingEntry.current) onClose(); }}>取消</button><button className="button button-primary" disabled={mutation.isPending} type="button" onClick={saveEntry}>{mutation.isPending ? "保存中…" : "保存条目"}</button></>}
  >
    <fieldset className="form-fields" disabled={mutation.isPending}>
    <div className="entry-detail-grid">
      <label>日期<input type="date" min={`${month}-01`} max={`${month}-${new Date(Number(month.slice(0,4)), Number(month.slice(5,7)), 0).getDate()}`} value={occurredOn} onChange={(event) => setOccurredOn(event.target.value)} /></label>
      <label>类型<Select ariaLabel="类型" value={effect} onChange={(value) => setEffect(value as "INCREASE" | "DECREASE")} options={[{ value: "INCREASE", label: increaseLabel }, { value: "DECREASE", label: decreaseLabel }]} /></label>
    </div>
    <div className="entry-money-grid">
      <label>币种<Select ariaLabel="实际条目币种" disabled={Boolean(existing)} value={currency} onChange={setCurrency} options={currencyOptions} /></label>
      <label>
        原币金额
        <input autoFocus data-dialog-initial-focus aria-label="原币金额" aria-invalid={(saveAttempted && amountIsInvalid) || undefined} inputMode="text" maxLength={120} placeholder="例如 120+35.50" spellCheck={false} value={amount} onChange={(event) => setAmount(event.target.value)} />
        {amountUsesOperators && amountEvaluation.ok
          ? <small>计算结果：{formatMoney(amountEvaluation.amount, currency)}；保存时仅记录结果。</small>
          : <small>支持 +、−、×、÷ 和括号；保存时仅记录计算结果。</small>}
        {saveAttempted && !amountEvaluation.ok && <em role="alert">{amountExpressionErrorMessage(amountEvaluation.error)}</em>}
      </label>
    </div>
    {currency !== baseCurrency && (
      <div className="entry-rate-snapshot" aria-live="polite">
        <span>本次换算基准</span>
        {ratePreview ? <>
          <strong>1 {currency} = {formatExchangeRate(ratePreview.rate)} {baseCurrency}</strong>
          <small>
            {formatEntryRateSource(ratePreview.source, ratePreview.observedOn, ratePreview.rebasedFromCurrency, ratePreview.rebasedOn)}
            {ratePreview.source === "ECB_REFERENCE" && isReferenceRateStale(ratePreview.observedOn) && " · 数据日期较早"}
            {existing ? " · 编辑仍沿用原快照" : " · 保存后固定"}
          </small>
        </> : <><strong>{referenceQuery.isPending ? "正在获取欧洲央行每日参考汇率…" : "暂无可用汇率"}</strong><small>无法获取时可使用设置页中已经保存的备用汇率。</small></>}
      </div>
    )}
    <label>备注（可选）<textarea rows={2} value={note} onChange={(event) => setNote(event.target.value)} /></label>
    {(item.item_origin === "SPECIAL_PROJECT" || existing?.detail_group) && <label>明细分组（可选）<input value={detailGroup} onChange={(event) => setDetailGroup(event.target.value)} placeholder="例如：交通、住宿、材料" /></label>}
    </fieldset>
    {mutation.isError && <div className="inline-error" role="alert">{describeError(mutation.error)}</div>}
  </Dialog>;
}

function flowForCategory(category: string): "INCOME" | "EXPENSE" {
  return ["FIXED_INCOME", "VARIABLE_INCOME"].includes(category) ? "INCOME" : "EXPENSE";
}

function amountExpressionErrorMessage(error: AmountExpressionError) {
  switch (error) {
    case "EMPTY":
      return "请输入大于 0 的金额。";
    case "DIVISION_BY_ZERO":
      return "除数不能为 0。";
    case "NON_POSITIVE":
      return "运算结果必须大于 0。";
    case "RESULT_TOO_SMALL":
      return "运算结果四舍五入到分后必须大于 0.00。";
    case "RESULT_OUT_OF_RANGE":
      return "运算结果超出可保存的金额范围。";
    case "INVALID_EXPRESSION":
      return "请输入有效金额或运算式（支持 +、−、×、÷ 和括号）。";
  }
}

function InitializationDialog({
  month,
  preview,
  rates,
  hasItems,
  onClose,
  onInitialized,
}: {
  month: string;
  preview: MonthPreview;
  rates: ExchangeRate[];
  hasItems: boolean;
  onClose: () => void;
  onInitialized: (overrides: RateOverrideInput[]) => Promise<void>;
}) {
  const [understood, setUnderstood] = useState(false);
  const [overrides, setOverrides] = useState<Record<string, string>>({});
  const mutation = useMutation({
    mutationFn: () => {
      const rateOverrides = Object.entries(overrides)
        .filter(([, rate]) => rate.trim())
        .map(([currency, rate]) => ({ currency, rate: rate.trim() }));
      return initializeMonth({ month, confirmed: true, rateOverrides }).then((result) => ({ result, rateOverrides }));
    },
    onSuccess: ({ rateOverrides }) => onInitialized(rateOverrides),
  });
  return (
      <Dialog
        className="initialization-dialog"
        eyebrow={preview.direction === "HISTORICAL" ? "历史补录" : "月度预算"}
        title={hasItems ? `补齐 ${month} 规则` : `初始化 ${month}`}
        onClose={() => { if (!mutation.isPending) onClose(); }}
        footer={<><button className="button button-quiet" disabled={mutation.isPending} type="button" onClick={onClose}>取消</button><button className="button button-primary" disabled={!understood || mutation.isPending || preview.missing_currencies.some((currency) => !overrides[currency]?.trim())} type="button" onClick={() => mutation.mutate()}>{mutation.isPending ? (hasItems ? "补齐中…" : "初始化中…") : (hasItems ? "确认补齐规则" : "确认创建月度快照")}</button></>}
      >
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
