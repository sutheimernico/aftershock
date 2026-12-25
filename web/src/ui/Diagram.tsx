import { context2d } from "../canvas";
import { useEffect, useMemo, useRef, useState } from "react";
import type { Clock } from "../clock";
import { mileage, pathsAlong, type Path } from "../diagram/corridor";
import type { Closure } from "../engine/session";
import { clock as hhmm } from "../format";
import type { MapView } from "../map/mapview";
import { legIfHeld, SIGNAL_STOP } from "../map/traffic";
import { INK, LAMP_RED, PANEL, SEAM, TRACK, lamp } from "../theme";
import type { DayWorld } from "../world";
import type { Result } from "./App";
import { CloseButton } from "./PickCard";
import { PlaceSearch } from "./PlaceSearch";

interface Props {
  corridor: number[];
  world: DayWorld;
  view: MapView;
  clock: Clock;
  closure: Closure | null;
  result: Result | null;
  train: number | null;
  onCorridor: (corridor: number[]) => void;
  onTrain: (run: number | null) => void;
  onClose: () => void;
}

const LEFT = 128;
const RIGHT = 16;
const TOP = 30;
const BOTTOM = 14;
const FONT = '"Barlow Condensed", sans-serif';

/** Space-time diagram: time runs to the right, the line from top to bottom. Steep lines are fast trains. */
export function Diagram(props: Props) {
  const { corridor, world, view, clock, closure, result, train, onCorridor, onTrain, onClose } = props;
  const canvas = useRef<HTMLCanvasElement>(null);
  const [lost, setLost] = useState(false);
  const miles = useMemo(() => mileage(world, corridor), [world, corridor]);
  const paths = useMemo(() => pathsAlong(view, world.runs, corridor, miles), [view, world, corridor, miles]);
  const [span, setSpan] = useState<[number, number]>(() => {
    const own = paths.find((p) => p.run === train);
    if (own) {
      // The asked train from end to end, at most six hours of it.
      const start = view.traffic.baseTime(own.nodes[0]!) - 20;
      return [start, Math.min(start + 360, view.traffic.time(own.nodes.at(-1)!) + 20)];
    }
    const from = closure ? closure.from - 30 : clock.minute - 45;
    return [from, from + 210];
  });

  useEffect(() => {
    const el = canvas.current!;
    let pending = 0;
    const paint = () => {
      pending = 0;
      draw(el, { ...props, paths, miles, span });
    };
    const request = () => {
      if (pending === 0) pending = requestAnimationFrame(paint);
    };
    request();
    void document.fonts.ready.then(request);
    const stop = clock.subscribe(request);
    const observer = new ResizeObserver(request);
    observer.observe(el);
    return () => {
      stop();
      observer.disconnect();
      cancelAnimationFrame(pending);
    };
  });

  const drag = useRef<{ x: number; span: [number, number]; moved: boolean } | null>(null);
  const width = () => canvas.current!.clientWidth - LEFT - RIGHT;
  const ends = [corridor[0], corridor.at(-1)] as const;
  const connect = (from: number | undefined, to: number | undefined) => {
    if (from === undefined || to === undefined || from === to) return;
    const path = world.atlas.path(from, to, view.rank);
    setLost(path === null);
    if (path) onCorridor(path);
  };
  const zoom = (factor: number, share = 0.5) => {
    const length = Math.min(24 * 60, Math.max(40, (span[1] - span[0]) * factor));
    const pivot = span[0] + (span[1] - span[0]) * share;
    setSpan([pivot - length * share, pivot + length * (1 - share)]);
  };
  const name = (p: number | undefined) => (p === undefined ? "" : world.atlas.names[p]!);
  const hit = new Set(result && closure ? result.hits.filter((h) => h.peak >= 3).map((h) => h.run) : []);
  const affected = paths.filter((p) => hit.has(p.run) && Array.from(p.nodes).some((n) => view.traffic.extra(n) >= 3));
  const hitCount = new Set(affected.map((p) => p.run)).size;
  const { traffic } = view;
  const shownCount = new Set(
    affected
      .filter((p) => Array.from(p.nodes).some((n) => traffic.extra(n) >= 3 && traffic.time(n) >= span[0] && traffic.time(n) <= span[1]))
      .map((p) => p.run),
  ).size;
  return (
    <section className="diagram" aria-label="Bildfahrplan">
      <header>
        <h2>
          Stringline <em className="plate">{closure ? "Simuliert" : "Beobachtet"}</em> <span>Bildfahrplan der Strecke</span>
        </h2>
        <PlaceSearch atlas={world.atlas} label="von" value={name(ends[0])} onChoose={(p) => connect(p, ends[1])} />
        <PlaceSearch atlas={world.atlas} label="nach" value={name(ends[1])} onChoose={(p) => connect(ends[0], p)} />
        <div className="zoom" role="group" aria-label="Zeitraum">
          <button type="button" className="key" aria-label="Kürzerer Zeitraum" onClick={() => zoom(0.7)}>
            +
          </button>
          <button type="button" className="key" aria-label="Längerer Zeitraum" onClick={() => zoom(1.4)}>
            −
          </button>
        </div>
        <CloseButton onClose={onClose} />
      </header>
      <p className="note">
        {lost
          ? "Zwischen diesen Bahnhöfen fährt an diesem Tag nichts durch."
          : closure
            ? `Jede Linie ist ein Zug. Dünn: so fuhr er wirklich. Farbig: so führe er mit der Sperrung, gelb ab 3, rot ab 15 min später. Betroffen: ${hitCount} am ganzen Tag, ${shownCount} in diesem Ausschnitt.`
            : "Jede Linie ist ein Zug. Gelb: ab 3 min zu spät, rot: ab 15 min."}
      </p>
      <canvas
        ref={canvas}
        tabIndex={0}
        role="img"
        aria-label={`${paths.length} Zugfahrten zwischen ${name(ends[0])} und ${name(ends[1])}, ${hhmm(span[0])} bis ${hhmm(span[1])}. Pfeiltasten verschieben die Zeit.`}
        onKeyDown={(e) => {
          const step = { ArrowLeft: -15, ArrowRight: 15 }[e.key];
          if (step) setSpan([span[0] + step, span[1] + step]);
          else if (e.key === "+") zoom(0.7);
          else if (e.key === "-") zoom(1.4);
          else return;
          e.preventDefault();
        }}
        onWheel={(e) => {
          const box = e.currentTarget.getBoundingClientRect();
          zoom(Math.exp(e.deltaY * 0.0015), Math.min(1, Math.max(0, (e.clientX - box.left - LEFT) / width())));
        }}
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId);
          drag.current = { x: e.clientX, span, moved: false };
        }}
        onPointerMove={(e) => {
          const d = drag.current;
          if (!d) return;
          const shift = ((d.x - e.clientX) / width()) * (d.span[1] - d.span[0]);
          if (Math.abs(d.x - e.clientX) > 4) d.moved = true;
          if (d.moved) setSpan([d.span[0] + shift, d.span[1] + shift]);
        }}
        onPointerUp={(e) => {
          const d = drag.current;
          drag.current = null;
          if (!d || d.moved) return;
          const box = e.currentTarget.getBoundingClientRect();
          onTrain(nearest(e.clientX - box.left, e.clientY - box.top, box, { ...props, paths, miles, span }));
        }}
      />
      {train !== null && !paths.some((p) => p.run === train) && (
        <p className="note">{world.runName(train)} fährt nicht auf dieser Strecke.</p>
      )}
    </section>
  );
}

type Scene = Props & { paths: Path[]; miles: Float32Array; span: [number, number] };

function scales(width: number, height: number, { miles, span }: Scene) {
  const total = miles.at(-1) || 1;
  return {
    x: (m: number) => LEFT + ((m - span[0]) / (span[1] - span[0])) * (width - LEFT - RIGHT),
    y: (v: number) => TOP + (v / total) * (height - TOP - BOTTOM),
  };
}

function nearest(px: number, py: number, box: DOMRect, scene: Scene): number | null {
  const { x, y } = scales(box.width, box.height, scene);
  const { traffic } = scene.view;
  let best = 14;
  let run: number | null = null;
  for (const path of scene.paths) {
    for (let i = 1; i < path.nodes.length; i++) {
      const [ax, ay] = [x(traffic.time(path.nodes[i - 1]!)), y(path.at[i - 1]!)];
      const [dx, dy] = [x(traffic.time(path.nodes[i]!)) - ax, y(path.at[i]!) - ay];
      const t = Math.min(1, Math.max(0, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy || 1)));
      const d = Math.hypot(ax + dx * t - px, ay + dy * t - py);
      if (d < best) [best, run] = [d, path.run];
    }
  }
  return run;
}

function draw(el: HTMLCanvasElement, scene: Scene): void {
  const { view, world, corridor, miles, span, paths, closure, train, clock } = scene;
  const ratio = Math.min(2, devicePixelRatio || 1);
  const { clientWidth: w, clientHeight: h } = el;
  if (el.width !== Math.round(w * ratio) || el.height !== Math.round(h * ratio)) {
    el.width = Math.round(w * ratio);
    el.height = Math.round(h * ratio);
  }
  const c = context2d(el);
  c.setTransform(ratio, 0, 0, ratio, 0, 0);
  c.fillStyle = PANEL;
  c.fillRect(0, 0, w, h);
  const { x, y } = scales(w, h, scene);
  const { traffic } = view;

  const length = span[1] - span[0];
  const step = length <= 90 ? 10 : length <= 260 ? 30 : length <= 700 ? 60 : 180;
  c.font = `500 13px ${FONT}`;
  c.textAlign = "center";
  for (let m = Math.ceil(span[0] / step) * step; m <= span[1]; m += step) {
    c.fillStyle = SEAM;
    c.fillRect(x(m), TOP, 1, h - TOP - BOTTOM);
    c.fillStyle = TRACK;
    c.fillText(hhmm((m + 1440) % 1440), x(m), TOP - 10);
  }
  // Names by importance until the axis is full.
  c.textAlign = "right";
  const used: number[] = [];
  const order = corridor.map((p, i) => [world.atlas.weight[p]! + (i === 0 || i === corridor.length - 1 ? 1e9 : 0), i] as const);
  for (const [, i] of order.sort((a, b) => b[0] - a[0])) {
    const at = y(miles[i]!);
    if (used.some((u) => Math.abs(u - at) < 17)) continue;
    used.push(at);
    c.fillStyle = SEAM;
    c.fillRect(LEFT, at, w - LEFT - RIGHT, 1);
    c.fillStyle = TRACK;
    let text = world.atlas.names[corridor[i]!]!;
    while (c.measureText(text).width > LEFT - 14) text = `${text.replace(/…$/, "").slice(0, -1)}…`;
    c.fillText(text, LEFT - 8, at + 4);
  }

  c.save();
  c.beginPath();
  c.rect(LEFT, TOP - 2, w - LEFT - RIGHT, h - TOP - BOTTOM + 4);
  c.clip();
  if (closure) paintClosure(c, closure, scene, x, y);

  /** Adds the way from event i - 1 to event i. */
  const leg = (path: Path, i: number, time: (n: number) => number) => {
    const [n, m] = [path.nodes[i]!, path.nodes[i - 1]!];
    c.lineTo(x(time(m)), y(path.at[i - 1]!));
    // As on the map: a held train runs up to the signal and stands there, it does not crawl.
    const usual = legIfHeld(time(n) - time(m), traffic.baseTime(n) - traffic.baseTime(m));
    if (usual !== null && path.at[i] !== path.at[i - 1]) {
      const stop = y(path.at[i - 1]! + (path.at[i]! - path.at[i - 1]!) * SIGNAL_STOP);
      c.lineTo(x(time(m) + usual * SIGNAL_STOP), stop);
      c.lineTo(x(time(n) - usual * (1 - SIGNAL_STOP)), stop);
    }
    c.lineTo(x(time(n)), y(path.at[i]!));
  };
  const trace = (path: Path, time: (n: number) => number) => {
    c.beginPath();
    for (let i = 1; i < path.nodes.length; i++) leg(path, i, time);
    c.stroke();
  };
  const lateness = (n: number) => (closure ? traffic.extra(n) : traffic.baseTime(n) - traffic.plannedTime(n));
  /** Coloured by the delay at each point, the same number card and map show there. */
  const traceLamps = (path: Path, from: number) => {
    for (let i = 1; i < path.nodes.length; i++) {
      const color = lamp(lateness(path.nodes[i]!));
      if (lateness(path.nodes[i]!) < from) continue;
      c.beginPath();
      c.strokeStyle = color;
      leg(path, i, (n) => traffic.time(n));
      while (i + 1 < path.nodes.length && lamp(lateness(path.nodes[i + 1]!)) === color) leg(path, ++i, (n) => traffic.time(n));
      c.stroke();
    }
  };
  const visible = paths.filter((p) => {
    const start = traffic.baseTime(p.nodes[0]!);
    const end = Math.max(traffic.time(p.nodes.at(-1)!), traffic.baseTime(p.nodes.at(-1)!));
    return end >= span[0] && start <= span[1];
  });
  c.lineJoin = "round";
  c.strokeStyle = TRACK;
  c.lineWidth = 1;
  c.globalAlpha = 0.45;
  for (const p of visible) trace(p, (n) => traffic.baseTime(n));
  c.globalAlpha = 1;
  c.lineWidth = 1.75;
  for (const p of visible) traceLamps(p, 3);
  for (const p of visible.filter((v) => v.run === train)) {
    c.strokeStyle = INK;
    c.lineWidth = 7;
    trace(p, (n) => traffic.time(n));
    c.lineWidth = 4;
    traceLamps(p, -Infinity);
    const [n, v] = [p.nodes[0]!, p.at[0]!];
    const text = world.runName(p.run);
    c.font = `600 14px ${FONT}`;
    c.textAlign = "left";
    const tx = Math.max(LEFT + 4, x(traffic.time(n)) + 6);
    const ty = v < miles.at(-1)! / 2 ? y(v) + 18 : y(v) - 8;
    c.fillStyle = INK;
    c.fillRect(tx - 4, ty - 14, c.measureText(text).width + 8, 19);
    c.fillStyle = TRACK;
    c.fillText(text, tx, ty);
  }
  c.fillStyle = TRACK;
  c.fillRect(x(clock.minute) - 1, TOP, 2, h - TOP - BOTTOM);
  c.restore();
}

function paintClosure(
  c: CanvasRenderingContext2D, closure: Closure, { corridor, miles, world }: Scene, x: (m: number) => number, y: (v: number) => number,
): void {
  let top: number;
  let bottom: number;
  if (closure.kind === "place") {
    const i = corridor.indexOf(closure.id);
    if (i < 0) return;
    [top, bottom] = [y(miles[i]!) - 5, y(miles[i]!) + 5];
  } else {
    const [u, v] = [world.atlas.sectionU[closure.id]!, world.atlas.sectionV[closure.id]!];
    const [i, j] = [corridor.indexOf(u), corridor.indexOf(v)];
    if (i < 0 || j < 0) return;
    [top, bottom] = [y(miles[Math.min(i, j)]!), y(miles[Math.max(i, j)]!)];
  }
  c.fillStyle = LAMP_RED;
  c.globalAlpha = 0.75;
  c.fillRect(x(closure.from), top, x(closure.until) - x(closure.from), bottom - top);
  c.globalAlpha = 1;
}
