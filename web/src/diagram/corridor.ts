/** Which line a space-time diagram shows, and the train paths on it. */
import type { MapView } from "../map/mapview";
import type { DayWorld } from "../world";

/** Longest run through a place or section, long-distance first: the line people mean when they tap a dot on it. */
export function busiestLine(world: DayWorld, view: MapView, pick: { kind: "place" | "section"; id: number }): number[] {
  const { traffic } = view;
  let best = -1;
  let score = -1;
  for (const run of view.runsAt(pick.kind, pick.id)) {
    const [first, end] = traffic.nodes(run);
    const s = (world.cat[run] === 0 ? 1e6 : 0) + (end - first);
    if (s > score) [best, score] = [run, s];
  }
  return best < 0 ? [] : view.routeOf(best);
}

export interface Path {
  run: number;
  /** Pairs of corridor position (metres) and node. */
  at: Float32Array;
  nodes: Uint32Array;
}

/** Distance of every place from the start of the corridor, metres. */
export function mileage(world: DayWorld, corridor: number[]): Float32Array {
  const { atlas } = world;
  const out = new Float32Array(corridor.length);
  for (let i = 1; i < corridor.length; i++) {
    const [a, b] = [corridor[i - 1]!, corridor[i]!];
    const s = atlas.sectionBetween(a, b);
    const step = s === undefined ? Math.hypot(atlas.x[a]! - atlas.x[b]!, atlas.y[a]! - atlas.y[b]!) : atlas.length[s]!;
    out[i] = out[i - 1]! + step;
  }
  return out;
}

/** Pieces of train runs along the corridor. A run that leaves and returns gives two pieces. */
export function pathsAlong(view: MapView, runs: number, corridor: number[], miles: Float32Array): Path[] {
  const { traffic } = view;
  const position = new Map(corridor.map((p, i) => [p, i]));
  const out: Path[] = [];
  let at: number[] = [];
  let nodes: number[] = [];
  const flush = (run: number) => {
    if (nodes.length > 1 && at.some((v) => v !== at[0])) {
      out.push({ run, at: Float32Array.from(at), nodes: Uint32Array.from(nodes) });
    }
    at = [];
    nodes = [];
  };
  for (let run = 0; run < runs; run++) {
    const [first, end] = traffic.nodes(run);
    let last = -1;
    for (let n = first; n < end; n++) {
      if (!traffic.isAlive(n)) continue;
      const i = position.get(traffic.placeOf(n));
      if (i === undefined) {
        flush(run);
        last = -1;
        continue;
      }
      // Skipping places of the corridor means the train took another line in between.
      if (last >= 0 && Math.abs(i - last) > 1) flush(run);
      at.push(miles[i]!);
      nodes.push(n);
      last = i;
    }
    flush(run);
  }
  return out;
}

