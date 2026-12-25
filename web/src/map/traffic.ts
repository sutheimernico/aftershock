/** Where every train is at a moment, for the real day or the rerun. */
import { MINUTE, NodeKind, NO_SECTION, type Session } from "../engine/session";
import type { Atlas, DayWorld } from "../world";

/** Values per train in the instance buffer: x, y, delay, extra, category, highlighted. */
export const STRIDE = 6;
/** A train held outside a station stops at this share of its last section. */
export const SIGNAL_STOP = 0.93;

/** Minutes a leg needs without the wait in front of a signal, or null if the train is not held on it. */
export function legIfHeld(span: number, usual: number): number | null {
  return span > Math.max(0.1, usual) * 1.3 ? Math.max(0.1, usual) : null;
}

export class Traffic {
  readonly instances: Float32Array;
  /** Run of each instance. */
  readonly drawn: Uint32Array;
  count = 0;
  private readonly cursor: Uint32Array;
  private readonly alive: Uint8Array;
  private readonly runNode: Uint32Array;
  private readonly kind: Uint8Array;
  private readonly place: Uint16Array;
  private readonly section: Uint32Array;
  private readonly planned: Int32Array;
  private readonly base: Int32Array;
  private times: Int32Array;
  /** First and last living node per run. */
  private readonly head: Uint32Array;
  private readonly tail: Uint32Array;
  private readonly spot = new Float32Array(4);

  constructor(
    private readonly world: DayWorld,
    private readonly atlas: Atlas,
  ) {
    const s = world.session;
    // Copies: engine memory moves when it grows, these never change.
    this.alive = s.u8("alive").slice();
    this.runNode = s.u32("runNode").slice();
    this.kind = s.u8("kind").slice();
    this.place = s.u16("place").slice();
    this.section = s.u32("section").slice();
    this.planned = s.i32("planned").slice();
    this.base = s.i32("base").slice();
    this.times = this.base;
    this.cursor = new Uint32Array(world.runs);
    this.head = new Uint32Array(world.runs);
    this.tail = new Uint32Array(world.runs);
    for (let r = 0; r < world.runs; r++) {
      let first = this.runNode[r]!;
      let last = this.runNode[r + 1]! - 1;
      while (first <= last && !this.alive[first]) first++;
      while (last > first && !this.alive[last]) last--;
      this.head[r] = first;
      this.tail[r] = last;
      this.cursor[r] = first;
    }
    this.instances = new Float32Array(world.runs * STRIDE);
    this.drawn = new Uint32Array(world.runs);
  }

  /** Take over the times of the latest rerun. */
  sync(session: Session): void {
    this.times = session.i32("times").slice();
  }

  reset(): void {
    this.times = this.base;
  }

  time(node: number): number {
    return this.times[node]! / MINUTE;
  }

  baseTime(node: number): number {
    return this.base[node]! / MINUTE;
  }

  plannedTime(node: number): number {
    return this.planned[node]! / MINUTE;
  }

  extra(node: number): number {
    return (this.times[node]! - this.base[node]!) / MINUTE;
  }

  placeOf(node: number): number {
    return this.place[node]!;
  }

  sectionOf(node: number): number {
    return this.section[node]!;
  }

  kindOf(node: number): NodeKind {
    return this.kind[node]!;
  }

  isAlive(node: number): boolean {
    return this.alive[node] === 1;
  }

  nodes(run: number): [number, number] {
    return [this.runNode[run]!, this.runNode[run + 1]!];
  }

  /** Fill `instances` for `minute`. Late trains come last so they are drawn on top. */
  update(minute: number, selected: ReadonlySet<number> | null): number {
    const now = minute * MINUTE;
    let count = 0;
    for (let r = 0; r < this.cursor.length; r++) {
      const first = this.head[r]!;
      const last = this.tail[r]!;
      if (last <= first || this.times[first]! > now || this.times[last]! < now) continue;
      const node = this.seek(r, now, first, last);
      if (!this.position(node, now, last)) continue;
      const at = count * STRIDE;
      this.instances[at] = this.spot[0]!;
      this.instances[at + 1] = this.spot[1]!;
      // A train that is held gets later while it stands there, not only when it moves again.
      const next = this.after(node, last);
      const [due, usual] = next > last ? [now, now] : [this.planned[next]!, this.base[next]!];
      this.instances[at + 2] = Math.max(0, this.times[node]! - this.planned[node]!, now - due) / MINUTE;
      this.instances[at + 3] = Math.max(0, this.times[node]! - this.base[node]!, now - usual) / MINUTE;
      this.instances[at + 4] = this.world.cat[r]!;
      this.instances[at + 5] = selected === null ? 1 : selected.has(r) ? 2 : 0;
      this.drawn[count] = r;
      count++;
    }
    this.count = count;
    return count;
  }

  /** Last node that happened by `now`. Time usually moves a little, so start from the previous answer. */
  private seek(run: number, now: number, first: number, last: number): number {
    let n = this.cursor[run]!;
    while (n > first && (this.times[n]! > now || !this.alive[n])) n--;
    for (;;) {
      let next = n + 1;
      while (next <= last && !this.alive[next]) next++;
      if (next > last || this.times[next]! > now) break;
      n = next;
    }
    this.cursor[run] = n;
    return n;
  }

  /** Next living node; beyond `last` if there is none. */
  private after(node: number, last: number): number {
    let next = node + 1;
    while (next <= last && !this.alive[next]) next++;
    return next;
  }

  private position(node: number, now: number, last: number): boolean {
    const section = this.section[node]!;
    const place = this.place[node]!;
    const next = this.after(node, last);
    if (this.kind[node] === NodeKind.Arrival || next > last) {
      this.spot[0] = this.atlas.x[place]!;
      this.spot[1] = this.atlas.y[place]!;
      this.spot[2] = this.spot[3] = 0;
      return true;
    }
    const start = this.times[node]!;
    const span = Math.max(1, this.times[next]! - start);
    // Run at normal speed and wait in front of the signal instead of crawling.
    const usual = legIfHeld(span / MINUTE, (this.base[next]! - this.base[node]!) / MINUTE);
    const share = usual === null ? (now - start) / span : Math.min(SIGNAL_STOP, (now - start) / MINUTE / usual);
    const target = this.place[next]!;
    if (section === NO_SECTION || this.otherEnd(section) !== target) {
      this.spot[0] = this.atlas.x[place]! + (this.atlas.x[target]! - this.atlas.x[place]!) * share;
      this.spot[1] = this.atlas.y[place]! + (this.atlas.y[target]! - this.atlas.y[place]!) * share;
      return true;
    }
    this.atlas.locate(section, share, this.spot);
    return true;
  }

  private otherEnd(directed: number): number {
    const s = directed >> 1;
    return (directed & 1) === 0 ? this.atlas.sectionV[s]! : this.atlas.sectionU[s]!;
  }
}
