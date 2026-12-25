/** Lights up sections that carried extra delay, fading as the last late train is further back. */
import { NO_SECTION } from "../engine/session";
import type { Traffic } from "./traffic";

const HALF_LIFE = 45; // minutes
const FULL = 45; // minutes of extra delay for the brightest light

export class WaveLight {
  private times = new Float32Array(0);
  private sections = new Uint32Array(0);
  private extras = new Float32Array(0);
  private next = 0;
  private clock = -Infinity;
  private readonly level: Float32Array;
  private readonly since: Float32Array;
  private lit = new Set<number>();

  constructor(sections: number) {
    this.level = new Float32Array(sections);
    this.since = new Float32Array(sections);
  }

  /** `moved`: nodes whose time changed in the rerun. */
  load(moved: Uint32Array, traffic: Traffic): void {
    const events: [number, number, number][] = [];
    for (const n of moved) {
      const section = traffic.sectionOf(n);
      const extra = traffic.extra(n);
      if (section === NO_SECTION || extra < 1) continue;
      events.push([traffic.time(n), section >> 1, extra]);
    }
    events.sort((a, b) => a[0] - b[0]);
    this.times = Float32Array.from(events, (e) => e[0]);
    this.sections = Uint32Array.from(events, (e) => e[1]);
    this.extras = Float32Array.from(events, (e) => e[2]);
    this.rewind();
  }

  private rewind(): void {
    this.next = 0;
    this.clock = -Infinity;
    this.level.fill(0);
  }

  update(minute: number, out: Uint8Array): void {
    if (minute < this.clock) this.rewind();
    this.clock = minute;
    while (this.next < this.times.length && this.times[this.next]! <= minute) {
      const s = this.sections[this.next]!;
      const at = this.times[this.next]!;
      const old = this.level[s]! * 0.5 ** ((at - this.since[s]!) / HALF_LIFE);
      this.level[s] = Math.max(old, Math.min(1, this.extras[this.next]! / FULL));
      this.since[s] = at;
      this.lit.add(s);
      this.next++;
    }
    for (const s of this.lit) {
      const now = this.level[s]! * 0.5 ** ((minute - this.since[s]!) / HALF_LIFE);
      const visible = this.level[s]! > 0 && now > 0.015;
      out[s] = visible ? Math.round(255 * now ** 0.7) : 0;
      if (!visible) this.lit.delete(s);
    }
  }
}

