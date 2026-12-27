/** The loaded network and day, with names and shapes, on top of the engine session. */
import { cancellationOf, type Cancellation } from "./cancellations";
import { fetchUnpacked, parsePack, type Pack } from "./engine/pack";
import { MINUTE, NodeKind, NO_SECTION, Session } from "./engine/session";

export interface DayInfo {
  day: string;
  label: string;
  weekday: number;
  types: string[];
  lines: string[];
  runs: number;
}

export interface BenchmarkRow {
  slice: string;
  horizon: string;
  model: string;
  mae: string;
  pinball: string;
  coverage80: string;
}

/** `fresh`: days nobody had scored before. `first`: score that revealed an error. `fixed`: the same days after it. */
export interface Benchmark {
  id: "fresh" | "first" | "fixed";
  days: number;
  rows: BenchmarkRow[];
}

export interface CaseErrors {
  arrivals: number;
  trains?: number;
  mean_delay?: number;
  mean_predicted?: number;
  mae_told?: number;
  mae_blind?: number;
  mae_stays?: number;
}

export interface CaseStudies {
  standstills_found: number;
  direct: { cases: number; arrivals: number; mae_told: number; mae_blind: number; mae_stays: number; coverage80: number };
  spread: { cases: number; arrivals: number; mae_told: number; mae_blind: number; mae_stays: number; coverage80: number };
  cases: { day: string; name: string; from: number; until: number; direct: CaseErrors; spread: CaseErrors }[];
}

export interface Index {
  places: string[];
  days: DayInfo[];
  benchmarks: Benchmark[];
  cases?: CaseStudies;
  fit: { train_days: number; pairs_believed: number; platform_pairs: number; [key: string]: unknown };
}

/** Section shapes in map metres, y up. */
export class Atlas {
  readonly names: string[];
  readonly x: Int32Array;
  readonly y: Int32Array;
  readonly weight: Float32Array;
  readonly sectionU: Uint16Array;
  readonly sectionV: Uint16Array;
  readonly shapeFirst: Int32Array;
  readonly shapeX: Int32Array;
  readonly shapeY: Int32Array;
  /** Distance from the start of the section at every shape point. */
  readonly along: Float32Array;
  readonly length: Float32Array;
  /** Neighbouring places: [place, section]. */
  readonly neighbours: [number, number][][];

  constructor(pack: Pack, names: string[]) {
    // The data writes "Frankfurt(Main)Hbf".
    this.names = names.map((n) => n.replace(/(\S)\(/g, "$1 (").replace(/\)(\p{L})/gu, ") $1"));
    this.x = pack.place_x as Int32Array;
    this.y = pack.place_y as Int32Array;
    this.weight = pack.place_weight as Float32Array;
    this.sectionU = pack.section_u as Uint16Array;
    this.sectionV = pack.section_v as Uint16Array;
    this.shapeFirst = pack.shape_first as Int32Array;
    this.shapeX = pack.shape_x as Int32Array;
    this.shapeY = pack.shape_y as Int32Array;
    this.along = new Float32Array(this.shapeX.length);
    this.length = new Float32Array(this.sectionU.length);
    this.neighbours = names.map(() => []);
    for (let s = 0; s < this.sectionU.length; s++) {
      let total = 0;
      for (let i = this.shapeFirst[s]! + 1; i < this.shapeFirst[s + 1]!; i++) {
        total += Math.hypot(this.shapeX[i]! - this.shapeX[i - 1]!, this.shapeY[i]! - this.shapeY[i - 1]!);
        this.along[i] = total;
      }
      this.length[s] = total;
      this.neighbours[this.sectionU[s]!]!.push([this.sectionV[s]!, s]);
      this.neighbours[this.sectionV[s]!]!.push([this.sectionU[s]!, s]);
    }
  }

  sectionName(section: number): string {
    return `${this.names[this.sectionU[section]!]} – ${this.names[this.sectionV[section]!]}`;
  }

  /** Point at `share` (0..1) of a directed section, written to `out` as x, y, unit direction. */
  locate(directed: number, share: number, out: Float32Array): void {
    const s = directed >> 1;
    const back = (directed & 1) === 1;
    const first = this.shapeFirst[s]!;
    const last = this.shapeFirst[s + 1]! - 1;
    const target = (back ? 1 - share : share) * this.length[s]!;
    let low = first;
    let high = last;
    while (high - low > 1) {
      const mid = (low + high) >> 1;
      if (this.along[mid]! <= target) low = mid;
      else high = mid;
    }
    const span = this.along[high]! - this.along[low]! || 1;
    const t = Math.min(1, Math.max(0, (target - this.along[low]!) / span));
    const dx = this.shapeX[high]! - this.shapeX[low]!;
    const dy = this.shapeY[high]! - this.shapeY[low]!;
    const size = Math.hypot(dx, dy) || 1;
    const sign = back ? -1 : 1;
    out[0] = this.shapeX[low]! + dx * t;
    out[1] = this.shapeY[low]! + dy * t;
    out[2] = (dx / size) * sign;
    out[3] = (dy / size) * sign;
  }

  /** Way along the tracks as a list of places, preferring busy lines (`rank` 0..1 per section), or null. Dijkstra. */
  path(from: number, to: number, rank: ArrayLike<number>): number[] | null {
    const cost = new Map<number, number>([[from, 0]]);
    const came = new Map<number, number>();
    const heap: [number, number][] = [[0, from]];
    const done = new Set<number>();
    while (heap.length > 0) {
      const [c, p] = popHeap(heap);
      if (p === to) {
        const out = [to];
        while (out[0] !== from) out.unshift(came.get(out[0]!)!);
        return out;
      }
      if (done.has(p)) continue;
      done.add(p);
      for (const [q, s] of this.neighbours[p]!) {
        const next = c + this.length[s]! * (1.8 - (rank[s] ?? 0));
        if (next < (cost.get(q) ?? Infinity)) {
          cost.set(q, next);
          came.set(q, p);
          pushHeap(heap, [next, q]);
        }
      }
    }
    return null;
  }

  sectionBetween(a: number, b: number): number | undefined {
    return this.neighbours[a]!.find(([p]) => p === b)?.[1];
  }
}

function pushHeap(heap: [number, number][], item: [number, number]): void {
  heap.push(item);
  let i = heap.length - 1;
  while (i > 0) {
    const parent = (i - 1) >> 1;
    if (heap[parent]![0] <= heap[i]![0]) break;
    [heap[parent], heap[i]] = [heap[i]!, heap[parent]!];
    i = parent;
  }
}

function popHeap(heap: [number, number][]): [number, number] {
  const top = heap[0]!;
  const last = heap.pop()!;
  if (heap.length > 0) {
    heap[0] = last;
    let i = 0;
    for (;;) {
      const left = 2 * i + 1;
      if (left >= heap.length) break;
      const child = left + 1 < heap.length && heap[left + 1]![0] < heap[left]![0] ? left + 1 : left;
      if (heap[i]![0] <= heap[child]![0]) break;
      [heap[child], heap[i]] = [heap[i]!, heap[child]!];
      i = child;
    }
  }
  return top;
}

const OPERATOR_LINE = /^[A-Z]*\d/;

export class DayWorld {
  readonly runs: number;
  private readonly number: Int32Array;
  private readonly type: Uint8Array;
  private readonly line: Uint16Array;
  readonly cat: Uint8Array;
  readonly runFirst: Int32Array;
  readonly stopPlace: Uint16Array;
  readonly linkFrom: Int32Array;
  readonly linkTo: Int32Array;
  readonly linkBelief: Uint8Array;
  readonly linkKind: Uint8Array;
  private readonly stopFlags: Uint8Array;
  /** Trains that did not run at all, and trains that ran only part of their way. */
  readonly cancelled: { all: number; part: number };

  constructor(
    readonly info: DayInfo,
    pack: Pack,
    readonly session: Session,
    readonly atlas: Atlas,
  ) {
    this.runs = info.runs;
    this.number = pack.run_number as Int32Array;
    this.type = pack.run_type as Uint8Array;
    this.line = pack.run_line as Uint16Array;
    this.cat = pack.run_cat as Uint8Array;
    this.runFirst = pack.run_first as Int32Array;
    this.stopPlace = pack.stop_place as Uint16Array;
    this.linkFrom = pack.link_from as Int32Array;
    this.linkTo = pack.link_to as Int32Array;
    this.linkBelief = pack.link_belief as Uint8Array;
    this.linkKind = pack.link_kind as Uint8Array;
    this.stopFlags = pack.stop_flags as Uint8Array;
    const count = { none: 0, all: 0, part: 0 };
    for (let run = 0; run < this.runs; run++) count[this.cancellation(run).kind]++;
    this.cancelled = { all: count.all, part: count.part };
  }

  cancellation(run: number): Cancellation {
    return cancellationOf(this.stopFlags.subarray(this.runFirst[run]!, this.runFirst[run + 1]!));
  }

  /** Name of a stop by its position in the run. */
  stopName(run: number, stop: number): string {
    return this.atlas.names[this.stopPlace[this.runFirst[run]! + stop]!]!;
  }

  /** "ICE 77", "RE1", "S5": what stands on the platform display. */
  runName(run: number): string {
    const type = this.info.types[this.type[run]!] ?? "";
    const line = this.info.lines[this.line[run]!];
    if (this.cat[run] === 0 || line === undefined) return `${type} ${this.number[run]}`.trim();
    if (OPERATOR_LINE.test(line) && /^[A-Z]/.test(line)) return line;
    return this.cat[run] === 2 && type === "S" ? `S${line}` : `${type} ${line}`;
  }

  trainNumber(run: number): number {
    return this.number[run]!;
  }

  origin(run: number): string {
    return this.atlas.names[this.stopPlace[this.runFirst[run]!]!]!;
  }

  /** Where the train really went; `destination` is the end of its timetable. */
  goesTo(run: number): string {
    const c = this.cancellation(run);
    return c.kind === "part" ? this.stopName(run, c.last) : this.destination(run);
  }

  destination(run: number): string {
    return this.atlas.names[this.stopPlace[this.runFirst[run + 1]! - 1]!]!;
  }

  /** Confidence of the turnaround into the first departure of `run`: 100 and published, or a posterior. */
  linkInto(run: number): { belief: number; published: boolean } | null {
    const at = this.linkTo.indexOf(this.runFirst[run]!);
    return at < 0 ? null : { belief: this.linkBelief[at]!, published: this.linkKind[at] === 0 };
  }
}

export interface Loaded {
  index: Index;
  atlas: Atlas;
  module: WebAssembly.Module;
  net: Uint8Array;
}

const DATA = `${import.meta.env.BASE_URL}data`;

export async function loadBase(onBytes: (n: number) => void): Promise<Loaded> {
  const [index, map, net, wasm] = await Promise.all([
    fetchUnpacked(`${DATA}/index.json.gz`, onBytes),
    fetchUnpacked(`${DATA}/map.bin.gz`, onBytes),
    fetchUnpacked(`${DATA}/net.bin.gz`, onBytes),
    fetchUnpacked(`${import.meta.env.BASE_URL}engine.wasm`, onBytes),
  ]);
  const parsed = JSON.parse(new TextDecoder().decode(index)) as Index;
  return {
    index: parsed,
    atlas: new Atlas(parsePack(map), parsed.places),
    net,
    module: await WebAssembly.compile(wasm as Uint8Array<ArrayBuffer>),
  };
}

export async function loadDay(base: Loaded, info: DayInfo, onBytes: (n: number) => void) {
  const bytes = await fetchUnpacked(`${DATA}/${info.day}.bin.gz`, onBytes);
  const session = await Session.open(base.module, base.net, bytes);
  return { bytes, world: new DayWorld(info, parsePack(bytes), session, base.atlas) };
}

export { MINUTE, NodeKind, NO_SECTION };
