import type { ActualEntry, ActualEntryInput, ExchangeRate } from "./finance";

export interface EntryRateSnapshot {
  rate: string;
  source: ActualEntryInput["exchangeRateSource"];
  observedOn: string;
  rebasedFromCurrency?: string | null;
  rebasedOn?: string | null;
}

/** Match the ledger's final half-up rounding, even for amounts beyond Number.MAX_SAFE_INTEGER. */
export function convertedEntryAmount(amount: string, rate: string): string | null {
  if (!/^\d+(?:\.\d{1,2})?$/.test(amount) || !/^\d+(?:\.\d{1,8})?$/.test(rate)) return null;
  const [units, fraction = ""] = amount.split(".");
  const [wholeRate, rateFraction = ""] = rate.split(".");
  const cents = BigInt(units + fraction.padEnd(2, "0"));
  const factor = BigInt(wholeRate + rateFraction.padEnd(8, "0"));
  const converted = (cents * factor + 50_000_000n) / 100_000_000n;
  return (converted / 100n).toString() + "." + (converted % 100n).toString().padStart(2, "0");
}

export function entryRateSnapshot(
  currency: string,
  baseCurrency: string,
  occurredOn: string,
  rates: ExchangeRate[],
  existing?: ActualEntry,
): EntryRateSnapshot | null {
  if (existing) {
    return {
      rate: existing.exchange_rate,
      source: existing.exchange_rate_source === "MIGRATED_BASE" ? "BASE_CURRENCY" : existing.exchange_rate_source,
      observedOn: existing.exchange_rate_observed_on,
      rebasedFromCurrency: existing.exchange_rate_rebased_from_currency,
      rebasedOn: existing.exchange_rate_rebased_on,
    };
  }
  if (currency === baseCurrency) return { rate: "1.00000000", source: "BASE_CURRENCY", observedOn: occurredOn };
  const rate = rates.find((candidate) => candidate.currency === currency && candidate.base_currency === baseCurrency);
  return rate ? {
    rate: rate.rate,
    source: rate.source,
    observedOn: rate.rebased_on ?? rate.observed_on ?? occurredOn,
    rebasedFromCurrency: rate.rebased_from_currency,
    rebasedOn: rate.rebased_on,
  } : null;
}

export function entryRateInput(snapshot: EntryRateSnapshot) {
  return {
    exchangeRate: snapshot.rate,
    exchangeRateSource: snapshot.source,
    exchangeRateObservedOn: snapshot.observedOn,
    ...(snapshot.rebasedFromCurrency && snapshot.rebasedOn && {
      exchangeRateRebasedFromCurrency: snapshot.rebasedFromCurrency,
      exchangeRateRebasedOn: snapshot.rebasedOn,
    }),
  };
}
