import { loanFrequencyLabels, loanInterestModeLabels, type LoanFrequency, type LoanInterestMode } from "../../shared/api/loans";
import { Select } from "../../shared/components/Select";
import type { LoanInterestDraft } from "./loanInterest";

export function LoanInterestFields({ value, onChange, currency, started, today }: {
  value: LoanInterestDraft; onChange: (value: LoanInterestDraft) => void; currency: string; started: string; today: string;
}) {
  return <section className="loan-interest-settings" aria-label="计息设置">
    <label className="loan-checkbox">
      <input type="checkbox" checked={value.enabled} onChange={(event) => onChange({ ...value, enabled: event.target.checked })} />
      启用计息
    </label>
    {value.enabled && <>
      <div className="loan-form-grid">
        <label>计息模式<Select ariaLabel="计息模式" value={value.mode} onChange={(mode) => onChange({ ...value, mode: mode as LoanInterestMode })} options={Object.entries(loanInterestModeLabels).map(([mode, label]) => ({ value: mode, label }))} /></label>
        <label>计息周期<Select ariaLabel="计息周期" value={value.frequency} onChange={(frequency) => onChange({ ...value, frequency: frequency as LoanFrequency })} options={Object.entries(loanFrequencyLabels).map(([frequency, label]) => ({ value: frequency, label }))} /></label>
        {value.mode === "FIXED"
          ? <label>每{loanFrequencyLabels[value.frequency]}固定利息（{currency}）<input required inputMode="decimal" pattern="[0-9]+([.][0-9]{1,2})?" value={value.fixed} onChange={(event) => onChange({ ...value, fixed: event.target.value })} /></label>
          : <label>每{loanFrequencyLabels[value.frequency]}利率（%）<input required type="number" min="0" max="100" step="0.00000001" value={value.rate} onChange={(event) => onChange({ ...value, rate: event.target.value })} /><small>最多八位小数。</small></label>}
        <label>起息日期<input required type="date" min={started} max={today} value={value.started || started} onChange={(event) => onChange({ ...value, started: event.target.value })} /></label>
      </div>
      <p className="chart-note">含起息日，不含截止日。不足一期按天折算。
        {value.mode === "COMPOUND" ? "未结利息从下一期起计息。" : value.mode === "FIXED" ? "结清后停止计息。" : "还款后按剩余本息计息。"}</p>
    </>}
  </section>;
}
