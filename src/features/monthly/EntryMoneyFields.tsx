import { convertedEntryAmount } from "../../shared/api/entryRateSnapshot";
import { isReferenceRateStale } from "../../shared/api/referenceRates";
import { Select } from "../../shared/components/Select";
import { describeError } from "../../shared/formatting/errors";
import { formatEntryRateSource, formatExchangeRate, formatMoney } from "../../shared/formatting/finance";
import type { AmountExpressionError } from "./amountExpression";
import type { useEntryMoney } from "./useEntryMoney";

interface EntryMoneyFieldsProps {
  money: ReturnType<typeof useEntryMoney>;
  currencyLabel: string;
  attempted: boolean;
  disabled: boolean;
}

export function EntryMoneyFields({ money, currencyLabel, attempted, disabled }: EntryMoneyFieldsProps) {
  const { amount, evaluation, baseCurrency, currency, existing, snapshot, loading, notice, manual } = money;
  const converted = evaluation.ok && snapshot ? convertedEntryAmount(evaluation.amount, snapshot.rate) : null;
  return <>
    <div className="entry-money-grid">
      <label>币种<Select ariaLabel={currencyLabel} disabled={existing || disabled} value={currency} onChange={money.loadQuote} options={money.currencyOptions} /></label>
      <label>
        原币金额
        <input autoFocus data-dialog-initial-focus aria-label="原币金额" aria-invalid={(attempted && !evaluation.ok) || undefined}
          disabled={disabled} inputMode="text" maxLength={120} placeholder="例如 120+35.50" spellCheck={false}
          value={amount} onChange={(event) => money.setAmount(event.target.value)} />
        {/[+\-*/×÷()（）]/.test(amount) && evaluation.ok
          ? <small>计算结果：{formatMoney(evaluation.amount, currency)}；保存时仅记录结果。</small>
          : <small>支持 +、−、×、÷ 和括号；保存时仅记录计算结果。</small>}
        {attempted && !evaluation.ok && <em role="alert">{amountExpressionErrorMessage(evaluation.error)}</em>}
      </label>
    </div>
    {currency !== baseCurrency && <div className="entry-rate-snapshot">
      <div className="entry-rate-heading">
        <span>本次换算基准</span>
        {!existing && <button type="button" className="text-button" disabled={disabled || loading} onClick={() => void money.loadQuote(currency)}>
          {loading ? "正在读取官方汇率…" : "刷新汇率"}
        </button>}
      </div>
      <div aria-live="polite">
        {snapshot && <>
          <strong>1 {currency} = {formatExchangeRate(snapshot.rate)} {baseCurrency}</strong>
          {converted && <strong>折合 {formatMoney(converted, baseCurrency)}</strong>}
          <small>
            {formatEntryRateSource(snapshot.source, snapshot.observedOn, snapshot.rebasedFromCurrency, snapshot.rebasedOn)}
            {snapshot.source === "ECB_REFERENCE" && isReferenceRateStale(snapshot.observedOn) && " · 数据日期较早"}
            {existing ? " · 编辑仍沿用原快照" : " · 保存后固定"}
          </small>
        </>}
        {notice && <small role={snapshot ? "status" : "alert"}>{notice}{snapshot ? "保存将使用以上汇率。" : "请补充备用汇率或重试。"}</small>}
      </div>
      {(loading || !snapshot) && (snapshot || money.stored) && (
        <button type="button" className="text-button" disabled={disabled} onClick={money.keepQuote}>
          {snapshot ? "沿用当前汇率" : "使用已存汇率"}
        </button>
      )}
      {!loading && !snapshot && !money.stored && (
        <div className="entry-rate-manual">
          <label>备用汇率（1 {currency} 折合 {baseCurrency}）
            <input aria-label="备用汇率" disabled={disabled} inputMode="decimal" maxLength={32} value={money.manualRate} onChange={(event) => money.setManualRate(event.target.value)} />
          </label>
          <button className="button button-secondary" type="button" disabled={disabled || money.refreshRequired || !money.manualRate.trim()} onClick={money.saveManual}>
            {manual.isPending ? "保存中…" : "保存备用汇率"}
          </button>
          <small>也会保存到设置，供后续换算使用。</small>
          {manual.isError && <div className="inline-error" role="alert">{describeError(manual.error)}</div>}
        </div>
      )}
    </div>}
  </>;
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
