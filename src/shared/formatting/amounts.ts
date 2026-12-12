export function sumAmounts(values: Array<string | null>): bigint | null {
  const amounts = values.map(parseCents).filter((value): value is bigint => value !== null);
  if (amounts.length === 0) return null;
  return amounts.reduce((total, value) => total + value, 0n);
}

export function parseCents(value: string | null): bigint | null {
  if (value === null) return null;
  const match = /^(-?)(\d+)(?:\.(\d{1,2}))?$/.exec(value.trim());
  if (!match) return null;
  const sign = match[1] === "-" ? -1n : 1n;
  const fractional = (match[3] ?? "").padEnd(2, "0");
  return sign * (BigInt(match[2]) * 100n + BigInt(fractional));
}

export function formatCents(value: bigint | null): string | null {
  if (value === null) return null;
  const sign = value < 0n ? "-" : "";
  const absolute = value < 0n ? -value : value;
  return `${sign}${absolute / 100n}.${String(absolute % 100n).padStart(2, "0")}`;
}

export function sharePercent(totalCents: bigint | null, amountCents: bigint | null): string | null {
  if (totalCents === null || totalCents <= 0n || amountCents === null) return null;
  return percentOfPositiveTotal(amountCents, totalCents);
}

function percentOfPositiveTotal(value: bigint, total: bigint): string | null {
  const scaled = value * 10_000n;
  const rounded = (scaled + (scaled >= 0n ? total / 2n : -total / 2n)) / total;
  return formatCents(rounded);
}
