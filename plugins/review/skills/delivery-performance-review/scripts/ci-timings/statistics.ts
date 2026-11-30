/** Shared reporting statistics. Nearest-rank percentiles deliberately do not interpolate. */
export interface Summary {
  count: number;
  min: number;
  median: number;
  p90: number;
  max: number;
  mean: number;
}

export function percentile(sorted: readonly number[], quantile: number): number {
  if (!sorted.length) throw new RangeError("a percentile needs at least one value");
  return sorted[Math.min(sorted.length, Math.max(1, Math.ceil(quantile * sorted.length))) - 1]!;
}

export function summarize(values: Iterable<number>): Summary {
  const sorted = [...values].sort((a, b) => a - b);
  if (!sorted.length) return { count: 0, min: 0, median: 0, p90: 0, max: 0, mean: 0 };
  return {
    count: sorted.length,
    min: sorted[0]!,
    median: percentile(sorted, 0.5),
    p90: percentile(sorted, 0.9),
    max: sorted[sorted.length - 1]!,
    mean: sorted.reduce((a, b) => a + b, 0) / sorted.length,
  };
}

/** .NET Math.Round's default midpoint-to-even behavior, including decimal precision. */
export function roundEven(value: number, digits = 0): number {
  if (Math.abs(value) >= 1e16) return value;
  const factor = 10 ** digits;
  const scaled = value * factor;
  const floor = Math.floor(scaled);
  const fraction = scaled - floor;
  return (fraction === 0.5 ? (floor % 2 === 0 ? floor : floor + 1) : Math.round(scaled)) / factor;
}

/** Format fixed decimals with .NET's midpoint-to-even rule for exact binary ties. */
export function fixed(value: number, digits: number): string {
  if (!Number.isFinite(value) || Math.abs(value) >= 1e21) return value.toFixed(digits);
  const absolute = Math.abs(value);
  const scaled = absolute * 10 ** digits;
  const lower = Math.floor(scaled);
  if (scaled - lower !== 0.5) return value.toFixed(digits);
  const buffer = new ArrayBuffer(8);
  const view = new DataView(buffer);
  view.setFloat64(0, absolute);
  const bits = view.getBigUint64(0);
  const exponentBits = Number((bits >> 52n) & 0x7ffn);
  const mantissa = (bits & ((1n << 52n) - 1n)) | (exponentBits === 0 ? 0n : 1n << 52n);
  const exponent = (exponentBits === 0 ? -1022 : exponentBits - 1023) - 52;
  const numerator = mantissa * 10n ** BigInt(digits) * 2n;
  const midpoint = BigInt(lower) * 2n + 1n;
  const exact = exponent >= 0
    ? (numerator << BigInt(exponent)) === midpoint
    : numerator === (midpoint << BigInt(-exponent));
  if (!exact || lower % 2 !== 0) return value.toFixed(digits);
  return (Math.sign(value) * lower / 10 ** digits).toFixed(digits);
}
