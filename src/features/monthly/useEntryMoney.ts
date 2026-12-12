import { onlineManager, useMutation, useQueryClient } from "@tanstack/react-query";
import { useContext, useRef, useState } from "react";

import { entryRateSnapshot, type EntryRateSnapshot } from "../../shared/api/entryRateSnapshot";
import { queryKeys, upsertExchangeRate, type ActualEntry, type ExchangeRate } from "../../shared/api/finance";
import { deriveReferenceRate, fetchEcbReferenceRates, SUPPORTED_CURRENCIES } from "../../shared/api/referenceRates";
import { FinanceRefreshContext } from "../../shared/components/FinanceRefreshContext";
import { currencyName } from "../../shared/formatting/finance";
import { evaluateAmountExpression } from "./amountExpression";

interface Quote {
  currency: string;
  snapshot: EntryRateSnapshot | null;
  loading?: boolean;
  notice?: string;
}

// Quotes belong to the draft. Window focus, query invalidation and submitting must
// never replace a displayed quote. Only a currency change or explicit refresh can.
export function useEntryMoney(baseCurrency: string, occurredOn: string, rates: ExchangeRate[], existing?: ActualEntry) {
  const client = useQueryClient();
  const refreshRequired = useContext(FinanceRefreshContext) !== null;
  const request = useRef(0);
  const savingManual = useRef(false);
  const [amount, setAmount] = useState(existing?.source_amount ?? "");
  const [manualRate, setManualRate] = useState("");
  const [currencies, setCurrencies] = useState<string[]>([]);
  const [quote, setQuote] = useState<Quote>({ currency: existing?.source_currency ?? baseCurrency, snapshot: null });
  const { currency, loading, notice } = quote;
  const stored = entryRateSnapshot(currency, baseCurrency, occurredOn, rates, existing);
  const snapshot = existing || currency === baseCurrency ? stored : quote.snapshot;
  const currencyOptions = Array.from(new Set([
    baseCurrency, currency, ...SUPPORTED_CURRENCIES, ...rates.map((rate) => rate.currency), ...currencies,
  ])).sort().map((value) => ({ value, label: currencyName(value) }));
  const manual = useMutation({
    scope: { id: "finance-settings" },
    mutationFn: async (rate: string) => {
      if (!/^\d+(\.\d{1,8})?$/.test(rate) || !/[1-9]/.test(rate)) {
        throw new Error("请输入大于 0 的汇率，最多保留八位小数。");
      }
      return upsertExchangeRate({ currency, rate });
    },
    onSuccess: async (updated) => {
      const next = entryRateSnapshot(currency, baseCurrency, occurredOn, updated);
      if (!next) throw new Error("未找到刚保存的备用汇率，请重新读取。");
      setQuote({ currency, snapshot: next });
      client.setQueryData(queryKeys.rates, updated);
      await Promise.all([
        client.invalidateQueries({ queryKey: ["month-preview"] }),
        client.invalidateQueries({ queryKey: queryKeys.budgetProjection }),
      ]);
    },
    onSettled: () => { savingManual.current = false; },
  });

  const saveManual = () => {
    if (savingManual.current || !manualRate.trim()) return;
    savingManual.current = true;
    manual.mutate(manualRate.trim());
  };
  const loadQuote = async (next: string) => {
    if (existing || savingManual.current) return;
    const id = ++request.current;
    if (next !== currency) {
      setManualRate("");
      manual.reset();
    }
    if (next === baseCurrency) {
      setQuote({ currency: next, snapshot: null });
      return;
    }
    const previous = next === currency ? snapshot : null;
    const fallback = previous ?? entryRateSnapshot(next, baseCurrency, occurredOn, rates);
    if (!onlineManager.isOnline() || !navigator.onLine) {
      setQuote({ currency: next, snapshot: fallback, notice: "当前离线，未获取新的官方汇率。" });
      return;
    }

    setQuote({ currency: next, snapshot: previous, loading: true });
    try {
      const observations = await fetchEcbReferenceRates();
      if (id !== request.current) return;
      setCurrencies(observations.map((value) => value.currency));
      const rate = deriveReferenceRate(observations, next, baseCurrency);
      if (!rate || rate.rate === "0.00000000") {
        setQuote({ currency: next, snapshot: fallback, notice: "当前币种没有可用的官方汇率。" });
        return;
      }
      setQuote({ currency: next, snapshot: { ...rate, source: "ECB_REFERENCE" } });
    } catch (error) {
      if (id !== request.current) return;
      const notice = error instanceof Error && error.message.includes("超时") ? "读取官方汇率超时。" : "暂时无法获取官方汇率。";
      setQuote({ currency: next, snapshot: fallback, notice });
    }
  };
  const keepQuote = () => {
    request.current++;
    setQuote({ currency, snapshot: snapshot ?? stored });
  };

  return {
    amount, setAmount, evaluation: evaluateAmountExpression(amount), currency, currencyOptions, baseCurrency,
    existing: Boolean(existing), snapshot, stored, loading, notice, loadQuote, keepQuote, manualRate, setManualRate,
    manual, saveManual, refreshRequired, canSubmit: Boolean(snapshot) && !loading && !manual.isPending && !refreshRequired,
  };
}
