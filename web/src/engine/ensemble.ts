/** Collects random draws from the workers into bands. */
import { BIN_MINUTES, MINUTE, type Closure } from "./session";
import type { DrawResult, ToWorker } from "./ensemble.worker";

export interface Range {
  low: number;
  mid: number;
  high: number;
}

export interface Bands {
  draws: number;
  hit: Range;
  /** Highest extra delay of a train that is hit, averaged over these trains, minutes. */
  typical: Range;
  /** Minutes since midnight; null if most draws show no effect. */
  calm: Range | null;
  low: Float32Array;
  high: Float32Array;
  /** Share of draws in which a run is at least three minutes later, per run. */
  risk: Map<number, number>;
  /** 10 to 90 % range of the highest extra delay per run, minutes. */
  peak: Map<number, Range>;
}

export function quantile(sorted: ArrayLike<number>, level: number): number {
  const at = level * (sorted.length - 1);
  const low = Math.floor(at);
  const a = sorted[low] ?? 0;
  return a + ((sorted[Math.min(low + 1, sorted.length - 1)] ?? 0) - a) * (at - low);
}

function range(values: number[]): Range {
  const sorted = Float64Array.from(values).sort();
  return { low: quantile(sorted, 0.1), mid: quantile(sorted, 0.5), high: quantile(sorted, 0.9) };
}

const HIT = 3 * MINUTE;

function typical(peaks: ArrayLike<number>): number {
  let [sum, count] = [0, 0];
  for (let i = 1; i < peaks.length; i += 2) if (peaks[i]! >= HIT) [sum, count] = [sum + peaks[i]!, count + 1];
  return count === 0 ? 0 : sum / count / MINUTE;
}

export function combine(draws: DrawResult[]): Bands {
  const n = draws.length;
  const bins = draws[0]?.curve.length ?? 0;
  const low = new Float32Array(bins);
  const high = new Float32Array(bins);
  const column = new Float64Array(n);
  for (let b = 0; b < bins; b++) {
    for (let i = 0; i < n; i++) column[i] = draws[i]!.curve[b]!;
    const sorted = column.slice().sort();
    low[b] = quantile(sorted, 0.1);
    high[b] = quantile(sorted, 0.9);
  }
  const perRun = new Map<number, number[]>();
  for (const d of draws) {
    for (let i = 0; i < d.peaks.length; i += 2) {
      const list = perRun.get(d.peaks[i]!);
      if (list) list.push(d.peaks[i + 1]!);
      else perRun.set(d.peaks[i]!, [d.peaks[i + 1]!]);
    }
  }
  const risk = new Map<number, number>();
  const peak = new Map<number, Range>();
  for (const [run, list] of perRun) {
    risk.set(run, list.filter((p) => p >= HIT).length / n);
    // Draws that leave the run alone do not report it: they count as zero.
    const all = range([...list, ...new Array<number>(n - list.length).fill(0)]);
    peak.set(run, { low: all.low / MINUTE, mid: all.mid / MINUTE, high: all.high / MINUTE });
  }
  const calms = draws.map((d) => d.calm).filter((c) => c !== null);
  return {
    draws: n,
    hit: range(draws.map((d) => d.hit)),
    typical: range(draws.map((d) => typical(d.peaks))),
    calm: calms.length * 2 > n ? range(calms) : null,
    low,
    high,
    risk,
    peak,
  };
}

export const BINS_PER_HOUR = 60 / BIN_MINUTES;

export class Ensemble {
  private readonly workers: Worker[];
  private job = 0;
  private draws: DrawResult[] = [];

  constructor(
    module: WebAssembly.Module,
    net: Uint8Array,
    day: Uint8Array,
    private readonly total: number,
    private readonly onBands: (bands: Bands, done: boolean) => void,
    count = Math.min(3, Math.max(1, (navigator.hardwareConcurrency || 2) - 1)),
  ) {
    this.workers = Array.from({ length: count }, () => {
      const worker = new Worker(new URL("./ensemble.worker.ts", import.meta.url), { type: "module" });
      worker.postMessage({ type: "open", module, net, day } satisfies ToWorker);
      worker.onmessage = (event: MessageEvent<DrawResult>) => this.receive(event.data);
      return worker;
    });
  }

  run(closures: Closure[]): void {
    this.job += 1;
    this.draws = [];
    this.workers.forEach((worker, w) => {
      const seeds = [];
      for (let seed = 1 + w; seed <= this.total; seed += this.workers.length) seeds.push(seed);
      worker.postMessage({ type: "draw", job: this.job, closures, seeds } satisfies ToWorker);
    });
  }

  cancel(): void {
    this.job += 1;
  }

  close(): void {
    for (const worker of this.workers) worker.terminate();
  }

  private receive(result: DrawResult): void {
    if (result.job !== this.job) return;
    this.draws.push(result);
    const n = this.draws.length;
    if (n === this.total || (n >= 16 && n % 16 === 0)) this.onBands(combine(this.draws), n === this.total);
  }
}
