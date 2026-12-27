/** German wording for times, amounts and ranges. */
import type { Range } from "./engine/ensemble";

export function clock(minute: number): string {
  const m = Math.floor(minute + 1e-6);
  return `${String(Math.floor(m / 60) % 24).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
}

const NUMBER = new Intl.NumberFormat("de-DE");

/** Two significant digits: the model does not know more. */
export function rounded(value: number): number {
  const v = Math.round(value);
  if (v < 20) return v;
  const step = 10 ** (Math.floor(Math.log10(v)) - 1);
  return Math.round(v / step) * step;
}

export function amount(value: number): string {
  return NUMBER.format(rounded(value));
}

/** For what was counted on a real day; `amount` rounds because it words results of the model. */
export function exact(value: number): string {
  return NUMBER.format(value);
}

export function amountRange(range: Range): string {
  const [low, high] = [amount(range.low), amount(range.high)];
  return low === high ? `etwa ${low}` : `${low} bis ${high}`;
}

export function quarter(minute: number): number {
  return Math.round(minute / 5) * 5;
}

export function clockRange(range: Range): string {
  const [low, high] = [clock(quarter(range.low)), clock(quarter(range.high))];
  return low === high ? `gegen ${low}` : `${low} bis ${high}`;
}

export function duration(minutes: number): string {
  if (minutes < 60) return `${minutes} min`;
  const rest = minutes % 60;
  return rest === 0 ? `${minutes / 60} h` : `${Math.floor(minutes / 60)} h ${rest} min`;
}

/** "10.9.26": short enough to survive in a narrow picker. */
export function shortDate(iso: string): string {
  return new Date(`${iso}T12:00:00`).toLocaleDateString("de-DE", {
    day: "numeric", month: "numeric", year: "2-digit",
  });
}
