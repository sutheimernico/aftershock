/** The interactive map: owns canvases, camera, input and the frame loop. React only tells it what to show. */
import type { Closure } from "../engine/session";
import { lamp } from "../theme";
import type { DayWorld } from "../world";
import { Camera, type Insets } from "./camera";
import { Labels } from "./labels";
import { Renderer } from "./renderer";
import { STRIDE, Traffic } from "./traffic";
import { WaveLight } from "./wavelight";

export type Pick = { kind: "place" | "train" | "section"; id: number };

export interface Scene {
  closures: Closure[];
  /** A rerun is shown: lamps carry its extra delay instead of the total delay. */
  wave: boolean;
  train: number | null;
  place: number | null;
  section: number | null;
}

const GERMANY = { x0: -335_000, y0: -440_000, x1: 330_000, y1: 435_000 };

export class MapView {
  readonly camera = new Camera();
  readonly traffic: Traffic;
  /** Trains per section, 0..1. */
  readonly rank: Float32Array;
  private readonly renderer: Renderer;
  private readonly labels: Labels;
  private readonly light: WaveLight;
  private scene: Scene = { closures: [], wave: false, train: null, place: null, section: null };
  private route: number[] | null = null;
  private frameId = 0;
  private dirty = true;
  private ratio = 1;
  private readonly observer: ResizeObserver;
  private readonly abort = new AbortController();
  private readonly still = matchMedia("(prefers-reduced-motion: reduce)");
  private framed = false;
  /** Milliseconds between the last frames while something moved, newest last. */
  readonly frameTimes: number[] = [];
  /** Script time per frame, milliseconds. */
  readonly workTimes: number[] = [];
  private lastFrame = 0;

  constructor(
    private readonly host: HTMLElement,
    private readonly world: DayWorld,
    private readonly tick: (now: number) => number,
    private readonly onPick: (pick: Pick | null) => void,
  ) {
    const glCanvas = document.createElement("canvas");
    const textCanvas = document.createElement("canvas");
    textCanvas.setAttribute("aria-hidden", "true");
    glCanvas.setAttribute("aria-hidden", "true");
    host.replaceChildren(glCanvas, textCanvas);
    this.traffic = new Traffic(world, world.atlas);
    this.rank = this.sectionTraffic();
    this.renderer = new Renderer(glCanvas, world.atlas, this.rank, world.runs);
    this.labels = new Labels(textCanvas, world.atlas, this.labelOrder());
    this.light = new WaveLight(world.atlas.sectionU.length);
    this.observer = new ResizeObserver(() => this.resize());
    this.observer.observe(host);
    this.listen();
    this.resize();
    this.frameId = requestAnimationFrame(this.frame);
  }

  /** Trains per section on this day, 0..1 on a square-root scale. */
  private sectionTraffic(): Float32Array {
    const out = new Float32Array(this.world.atlas.sectionU.length);
    const [, end] = this.traffic.nodes(this.world.runs - 1);
    for (let n = 0; n < end; n++) {
      const s = this.traffic.sectionOf(n);
      if (s !== 0xffffffff && this.traffic.isAlive(n)) out[s >> 1]! += 1;
    }
    // The busiest S-Bahn trunk must not make every main line look empty.
    const top = 320;
    return out.map((v) => (v === 0 ? 0 : Math.min(1, Math.sqrt(v / top))));
  }

  /** Long-distance stops first; by traffic alone, suburban platforms would push out whole cities. */
  private labelOrder(): number[] {
    const { atlas, stopPlace, runFirst, cat, runs } = this.world;
    const score = Float32Array.from(atlas.weight);
    for (let run = 0; run < runs; run++) {
      if (cat[run] !== 0) continue;
      for (let i = runFirst[run]!; i < runFirst[run + 1]!; i++) score[stopPlace[i]!]! += 1000;
    }
    return Array.from(score.keys()).sort((a, b) => score[b]! - score[a]!);
  }

  dispose(): void {
    cancelAnimationFrame(this.frameId);
    this.observer.disconnect();
    this.abort.abort();
    this.renderer.dispose();
    this.host.replaceChildren();
  }

  setInsets(insets: Insets): void {
    // What is on the screen stays where it is; only the next flight aims at the new middle.
    const [x, y] = this.camera.toMap(0, 0);
    this.camera.insets = insets;
    if (!this.framed) this.home(false);
    else {
      const [nx, ny] = this.camera.toMap(0, 0);
      this.camera.x += x - nx;
      this.camera.y += y - ny;
    }
    this.dirty = true;
  }

  setScene(scene: Scene): void {
    this.scene = scene;
    this.route = scene.train === null ? null : this.routeOf(scene.train);
    this.dirty = true;
  }

  /** Take over the times of the rerun the session holds, or return to the real day. */
  setWave(on: boolean): void {
    const session = this.world.session;
    if (on) this.traffic.sync(session);
    else this.traffic.reset();
    this.renderer.light.fill(0);
    this.light.load(on ? session.u32("moved") : new Uint32Array(0), this.traffic);
    this.dirty = true;
  }

  invalidate(): void {
    this.dirty = true;
  }

  home(animate = true): void {
    this.camera.minScale = this.camera.frame(GERMANY)[2] * 0.7;
    this.camera.fly(this.camera.frame(GERMANY), performance.now(), animate && !this.still.matches);
    this.dirty = true;
  }

  flyToPlace(place: number, scale = 0.0035): void {
    this.framed = true;
    const { x, y } = this.world.atlas;
    const target: [number, number, number] = [x[place]!, y[place]!, Math.max(scale, this.camera.scale)];
    this.camera.fly(target, performance.now(), !this.still.matches);
    this.dirty = true;
  }

  flyToRoute(run: number): void {
    this.framed = true;
    const places = this.routeOf(run);
    const { x, y } = this.world.atlas;
    const xs = places.map((p) => x[p]!);
    const ys = places.map((p) => y[p]!);
    const pad = 12_000 + 0.12 * Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys));
    const box = {
      x0: Math.min(...xs) - pad, y0: Math.min(...ys) - pad, x1: Math.max(...xs) + pad, y1: Math.max(...ys) + pad,
    };
    this.camera.fly(this.camera.frame(box), performance.now(), !this.still.matches);
    this.dirty = true;
  }

  routeOf(run: number): number[] {
    const [first, end] = this.traffic.nodes(run);
    const out: number[] = [];
    for (let n = first; n < end; n++) {
      const p = this.traffic.placeOf(n);
      if (this.traffic.isAlive(n) && out.at(-1) !== p) out.push(p);
    }
    return out;
  }

  runsAt(kind: "place" | "section", id: number): Set<number> {
    const out = new Set<number>();
    for (let run = 0; run < this.world.runs; run++) {
      const [first, end] = this.traffic.nodes(run);
      for (let n = first; n < end; n++) {
        if (!this.traffic.isAlive(n)) continue;
        const section = this.traffic.sectionOf(n);
        const here = kind === "place" ? this.traffic.placeOf(n) === id : section !== 0xffffffff && section >> 1 === id;
        if (here) {
          out.add(run);
          break;
        }
      }
    }
    return out;
  }

  trainsAt(kind: "place" | "section", id: number): number {
    return this.runsAt(kind, id).size;
  }

  private resize(): void {
    const { clientWidth, clientHeight } = this.host;
    this.ratio = Math.min(2, window.devicePixelRatio || 1);
    this.camera.width = clientWidth;
    this.camera.height = clientHeight;
    this.renderer.resize(clientWidth, clientHeight, this.ratio);
    this.labels.canvas.width = Math.round(clientWidth * this.ratio);
    this.labels.canvas.height = Math.round(clientHeight * this.ratio);
    if (!this.framed) this.home(false);
    this.dirty = true;
  }

  private readonly frame = (now: number): void => {
    this.frameId = requestAnimationFrame(this.frame);
    const minute = this.tick(now);
    const moved = this.camera.step(now);
    if (!this.dirty && !moved && minute === this.shown) {
      this.lastFrame = 0;
      return;
    }
    if (this.lastFrame > 0) this.record(this.frameTimes, now - this.lastFrame);
    this.lastFrame = now;
    const start = performance.now();
    this.dirty = false;
    this.shown = minute;
    const { train, wave, closures, place, section } = this.scene;
    const count = this.traffic.update(minute, train === null ? null : new Set([train]));
    if (wave) this.light.update(minute, this.renderer.light);
    this.renderer.draw(this.camera, this.ratio, this.traffic.instances, count, wave);
    this.labels.draw(this.camera, this.ratio, {
      closures, minute, selectedPlace: place, selectedSection: section, edges: this.camera.insets, route: this.route, tags: this.tags(train),
    });
    this.record(this.workTimes, performance.now() - start);
  };
  private shown = NaN;

  private record(list: number[], value: number): void {
    list.push(value);
    if (list.length > 600) list.shift();
  }

  private tags(train: number | null) {
    if (train === null) return [];
    const i = this.traffic.drawn.subarray(0, this.traffic.count).indexOf(train);
    if (i < 0) return [];
    const at = i * STRIDE;
    const [x = 0, y = 0, delay = 0, extra = 0] = this.traffic.instances.subarray(at, at + 4);
    const minutes = this.scene.wave ? extra : delay;
    const text = `${this.world.runName(train)}  jetzt +${Math.round(minutes)}`;
    return [{ x, y, text, color: lamp(minutes) }];
  }

  /** What lies under the pointer: a train first, then a station, then a section. */
  pick(px: number, py: number, isTouch = false): Pick | null {
    const { atlas } = this.world;
    const cam = this.camera;
    let best = isTouch ? 18 : 11;
    let found: Pick | null = null;
    for (let i = 0; i < this.traffic.count; i++) {
      const at = i * STRIDE;
      const [x, y] = cam.toScreen(this.traffic.instances[at]!, this.traffic.instances[at + 1]!);
      const extra = this.traffic.instances[at + (this.scene.wave ? 3 : 2)]!;
      // A late train is what people aim at; punctual ones need a direct hit.
      const d = Math.hypot(x - px, y - py) + (extra >= 3 ? 0 : 5);
      if (d < best) [best, found] = [d, { kind: "train", id: this.traffic.drawn[i]! }];
    }
    // Zoomed out, only the larger stations can be hit.
    const visible = Math.min(0.6, 0.6 * (0.001 / cam.scale) ** 0.8);
    const top = Math.sqrt(Math.max(...[atlas.weight[0]!]));
    let bestPlace = isTouch ? 24 : 13;
    for (let p = 0; p < atlas.x.length; p++) {
      if (Math.sqrt(atlas.weight[p]!) / top < visible * 0.6) break;
      const [x, y] = cam.toScreen(atlas.x[p]!, atlas.y[p]!);
      const d = Math.hypot(x - px, y - py);
      if (d < bestPlace) {
        bestPlace = d;
        if (found === null || d < best) found = { kind: "place", id: p };
      }
    }
    return found ?? this.pickSection(px, py);
  }

  private pickSection(px: number, py: number): Pick | null {
    const { atlas } = this.world;
    const [mx, my] = this.camera.toMap(px, py);
    let best = 8 / this.camera.scale;
    let section = -1;
    for (let s = 0; s < atlas.length.length; s++) {
      for (let i = atlas.shapeFirst[s]! + 1; i < atlas.shapeFirst[s + 1]!; i++) {
        const ax = atlas.shapeX[i - 1]!;
        const ay = atlas.shapeY[i - 1]!;
        const dx = atlas.shapeX[i]! - ax;
        const dy = atlas.shapeY[i]! - ay;
        const t = Math.min(1, Math.max(0, ((mx - ax) * dx + (my - ay) * dy) / (dx * dx + dy * dy || 1)));
        const d = Math.hypot(ax + dx * t - mx, ay + dy * t - my);
        if (d < best) [best, section] = [d, s];
      }
    }
    return section < 0 ? null : { kind: "section", id: section };
  }

  private listen(): void {
    const { signal } = this.abort;
    const pointers = new Map<number, { x: number; y: number }>();
    let travelled = 0;
    let spread = 0;
    const local = (e: PointerEvent | WheelEvent) => {
      const box = this.host.getBoundingClientRect();
      return { x: e.clientX - box.left, y: e.clientY - box.top };
    };
    this.host.addEventListener(
      "pointerdown",
      (e) => {
        this.host.setPointerCapture(e.pointerId);
        pointers.set(e.pointerId, local(e));
        if (pointers.size === 1) travelled = 0;
        spread = 0;
      },
      { signal },
    );
    this.host.addEventListener(
      "pointermove",
      (e) => {
        const at = local(e);
        const before = pointers.get(e.pointerId);
        if (!before) {
          if (e.pointerType === "mouse") this.host.style.cursor = this.pick(at.x, at.y) ? "pointer" : "grab";
          return;
        }
        pointers.set(e.pointerId, at);
        const [a, b] = [...pointers.values()];
        if (a && b) {
          const distance = Math.hypot(a.x - b.x, a.y - b.y);
          if (spread > 0) this.camera.zoom(distance / spread, (a.x + b.x) / 2, (a.y + b.y) / 2);
          spread = distance;
          travelled = 99;
        } else {
          travelled += Math.hypot(at.x - before.x, at.y - before.y);
          if (travelled > 4) this.camera.pan(at.x - before.x, at.y - before.y);
        }
        this.framed = true;
        this.dirty = true;
      },
      { signal },
    );
    const release = (e: PointerEvent) => {
      const known = pointers.delete(e.pointerId);
      if (known && e.type === "pointerup" && travelled <= 4 && pointers.size === 0) {
        const at = local(e);
        this.onPick(this.pick(at.x, at.y, e.pointerType !== "mouse"));
      }
    };
    this.host.addEventListener("pointerup", release, { signal });
    this.host.addEventListener("pointercancel", release, { signal });
    this.host.addEventListener(
      "wheel",
      (e) => {
        e.preventDefault();
        const at = local(e);
        const step = e.deltaMode === 1 ? e.deltaY * 30 : e.deltaY;
        this.camera.zoom(Math.exp(-Math.max(-160, Math.min(160, step)) * 0.0022), at.x, at.y);
        this.framed = true;
        this.dirty = true;
      },
      { signal, passive: false },
    );
    this.host.addEventListener(
      "keydown",
      (e) => {
        const centre: [number, number] = [this.camera.width / 2, this.camera.height / 2];
        const pan: Record<string, [number, number]> = {
          ArrowLeft: [80, 0], ArrowRight: [-80, 0], ArrowUp: [0, 80], ArrowDown: [0, -80],
        };
        const move = pan[e.key];
        if (move) this.camera.pan(...move);
        else if (e.key === "+" || e.key === "=") this.camera.zoom(1.4, ...centre);
        else if (e.key === "-") this.camera.zoom(1 / 1.4, ...centre);
        else if (e.key === "0") this.home();
        else return;
        e.preventDefault();
        this.framed = true;
        this.dirty = true;
      },
      { signal },
    );
  }
}
