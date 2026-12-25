/** Turns the engine's event-by-event trace into a chain people can read: one entry per train. */
import type { Cause, TraceStep } from "./engine/session";

export interface ChainEntry {
  run: number;
  /** Event through which the train passed its delay on; for the asked train the asked event. */
  handover: number;
  /** Event where the train got its delay from the entry after this one. */
  node: number;
  /** How the delay came in: from the next entry, from the closure, or unexplained. */
  cause: Cause;
  /** Largest loss that has no reason in the data. */
  jump: { node: number; minutes: number } | null;
  /** The constraint led to a train that was punctual itself: it explains nothing. */
  isDeadEnd: boolean;
}

/** Entries run from the asked train back to the origin. */
export function toChain(steps: TraceStep[], runOf: (node: number) => number): ChainEntry[] {
  const chain: ChainEntry[] = [];
  for (const step of steps) {
    const run = runOf(step.node);
    let entry = chain.at(-1);
    if (!entry || entry.run !== run) {
      entry = { run, handover: step.node, node: step.node, cause: step.cause, jump: null, isDeadEnd: false };
      chain.push(entry);
    }
    entry.node = step.node;
    entry.cause = step.cause;
    const unexplained = step.cause === "run" || step.cause === "timetable";
    if (unexplained && step.added >= 1 && step.added > (entry.jump?.minutes ?? 0)) {
      entry.jump = { node: step.node, minutes: step.added };
    }
  }
  return chain;
}

/** Drops trains that had no delay when they passed it on: a punctual train is never the reason for a late one. */
export function withoutPunctual(chain: ChainEntry[], delayAt: (node: number) => number): ChainEntry[] {
  const end = chain.findIndex((entry, i) => i > 0 && delayAt(entry.handover) < 1);
  if (end < 0) return chain;
  return chain.slice(0, end).map((entry, i) => {
    if (i < end - 1) return entry;
    // What the train already had where the trace breaks off may be more than any loss after it.
    const jump = entry.jump && entry.jump.minutes >= delayAt(entry.node) ? entry.jump : null;
    return { ...entry, jump, isDeadEnd: true };
  });
}
