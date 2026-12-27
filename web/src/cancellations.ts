/** What was cancelled of a train, read from its stops. */

/** Bits of `stop_flags` in the day pack. */
const NO_ARRIVAL = 1;
const NO_DEPARTURE = 2;

export type Cancellation =
  | { kind: "none" }
  | { kind: "all" }
  | {
      kind: "part";
      /** Stops, as positions in the run: first and last one served, and those left out in between. */
      first: number;
      last: number;
      skipped: number[];
      startsLate: boolean;
      endsEarly: boolean;
    };

/** `flags` of the stops of one run, in order. */
export function cancellationOf(flags: ArrayLike<number>): Cancellation {
  const served: number[] = [];
  for (let i = 0; i < flags.length; i++) if ((flags[i]! & NO_ARRIVAL) === 0 || (flags[i]! & NO_DEPARTURE) === 0) served.push(i);
  // One stop alone is no journey.
  if (served.length < 2) return { kind: "all" };
  const [first, last] = [served[0]!, served.at(-1)!];
  const skipped: number[] = [];
  for (let i = first + 1; i < last; i++) if ((flags[i]! & NO_ARRIVAL) !== 0 && (flags[i]! & NO_DEPARTURE) !== 0) skipped.push(i);
  // The data may stop at the border: a cancelled departure from the last known stop also means that the train ended there.
  const startsLate = first > 0 || (flags[0]! & NO_ARRIVAL) !== 0;
  const endsEarly = last < flags.length - 1 || (flags[last]! & NO_DEPARTURE) !== 0;
  if (!startsLate && !endsEarly && skipped.length === 0) return { kind: "none" };
  return { kind: "part", first, last, skipped, startsLate, endsEarly };
}

/** "Fiel ab Göttingen aus." `place` names a stop by its position in the run. */
export function describeCancellation(c: Cancellation, place: (stop: number) => string): string | null {
  if (c.kind === "none") return null;
  if (c.kind === "all") return "Fiel an diesem Tag ganz aus.";
  const parts: string[] = [];
  if (c.startsLate) parts.push(`Fuhr erst ab ${place(c.first)}.`);
  if (c.skipped.length > 3) parts.push(`Ließ ${c.skipped.length} Halte aus, zuerst ${place(c.skipped[0]!)}.`);
  else if (c.skipped.length > 0) parts.push(`Hielt nicht in ${c.skipped.map(place).join(", ").replace(/, ([^,]*)$/, " und $1")}.`);
  if (c.endsEarly) parts.push(`Fiel ab ${place(c.last)} aus.`);
  return parts.join(" ");
}
