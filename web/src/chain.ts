/** Turns the engine's event-by-event trace into a chain people can read: one entry per train. */
import type { Cause, TraceStep } from "./engine/session";

export interface ChainEntry {
  run: number;
  /** Event where the train got its delay from the entry after this one. */
  node: number;
  delay: number;
  /** How the delay came in: from the next entry, from the closure, or unexplained. */
  cause: Cause;
  /** Largest jump that has no reason in the data. */
  jump: { node: number; minutes: number } | null;
}

/** Entries run from the asked train back to the origin. */
export function toChain(steps: TraceStep[], runOf: (node: number) => number): ChainEntry[] {
  const chain: ChainEntry[] = [];
  let peak = 0;
  for (const step of steps) {
    const run = runOf(step.node);
    let entry = chain.at(-1);
    if (!entry || entry.run !== run) {
      entry = { run, node: step.node, delay: step.delay, cause: step.cause, jump: null };
      chain.push(entry);
    }
    entry.node = step.node;
    entry.delay = step.delay;
    entry.cause = step.cause;
    const unexplained = step.cause === "run" || step.cause === "timetable";
    if (unexplained && step.added >= 1 && step.added > (entry.jump?.minutes ?? 0)) {
      entry.jump = { node: step.node, minutes: step.added };
      peak = step.delay;
    }
  }
  // The chain ends where the largest unexplained loss happened, not at the punctual event before it.
  const origin = chain.at(-1);
  if (origin?.jump && (origin.cause === "run" || origin.cause === "timetable")) {
    origin.node = origin.jump.node;
    origin.delay = peak;
  }
  return chain;
}
