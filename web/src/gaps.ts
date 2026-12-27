/**
 * Hours without reports on the days that ship with the app. The source says "exactly on time" there instead of nothing.
 * Found by the share of exact zeros per half hour: up to 91 % (20 September) and 85 % (26 September), 46 % is usual.
 * Minutes since midnight.
 */
const GAPS: Record<string, { from: number; until: number }> = {
  "2026-09-20": { from: 90, until: 240 },
  "2026-09-26": { from: 120, until: 240 },
};

export function gapOf(day: string): { from: number; until: number } | null {
  return GAPS[day] ?? null;
}
