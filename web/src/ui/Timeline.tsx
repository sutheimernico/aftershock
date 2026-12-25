import { context2d } from "../canvas";
import { useEffect, useRef, useSyncExternalStore } from "react";
import { DAY_END, DAY_START, SPEEDS, type Clock } from "../clock";
import { BIN_MINUTES, type Closure, type Wave } from "../engine/session";
import type { Bands } from "../engine/ensemble";
import { amount, clock as hhmm } from "../format";
import { LAMP_RED, LAMP_YELLOW, TRACK } from "../theme";

interface Props {
  clock: Clock;
  wave: Wave | null;
  bands: Bands | null;
  closure: Closure | null;
}

const PAD = 14;
const SPEED_NAMES = ["Langsam", "Normal", "Schnell"];

export function Timeline({ clock, wave, bands, closure }: Props) {
  const minute = useSyncExternalStore(clock.subscribe, () => Math.floor(clock.minute));
  const playing = useSyncExternalStore(clock.subscribe, () => clock.playing);
  const speed = useSyncExternalStore(clock.subscribe, () => clock.speed);
  const step = SPEEDS.findIndex((s) => s === speed);
  const canvas = useRef<HTMLCanvasElement>(null);
  const hasPlayed = useRef(false);
  if (playing) hasPlayed.current = true;

  useEffect(() => {
    const el = canvas.current!;
    const paint = () => draw(el, wave, bands, closure);
    paint();
    const observer = new ResizeObserver(paint);
    observer.observe(el);
    void document.fonts.ready.then(paint);
    return () => observer.disconnect();
  }, [wave, bands, closure]);

  const share = (minute - DAY_START) / (DAY_END - DAY_START);
  const bin = Math.floor(minute / BIN_MINUTES);
  const level = wave ? (wave.curve[bin] ?? 0) : 0;
  // The label goes to the side where it covers less of the curve, if it fits there.
  const room = (canvas.current?.clientWidth ?? 0) * share;
  const peak = (from: number, to: number) => (wave ? wave.curve.slice(Math.max(0, from), to).reduce((a, b) => Math.max(a, b), 0) : 0);
  const isLeft = share > 0.8 || (room > 200 && peak(bin - 48, bin) < peak(bin + 1, bin + 49));
  return (
    <section className={`timeline ${hasPlayed.current ? "" : "fresh"}`} aria-label="Uhrzeit">
      <button type="button" className="key play" aria-label={playing ? "Anhalten" : "Abspielen"} onClick={() => clock.play(!playing)}>
        <svg viewBox="0 0 20 20" aria-hidden="true">
          {playing ? <path d="M5 3h3.5v14H5zM11.5 3H15v14h-3.5z" /> : <path d="M5 2.5 17 10 5 17.5z" />}
        </svg>
        {!hasPlayed.current && <span aria-hidden="true">Abspielen</span>}
      </button>
      <output className="time" aria-live="off">
        {hhmm(minute)}
      </output>
      <div className="speeds" role="group" aria-label="Tempo">
        {SPEEDS.map((s, i) => (
          <button key={s} type="button" className="key" aria-pressed={s === speed} onClick={() => clock.setSpeed(s)}>
            {SPEED_NAMES[i]}
          </button>
        ))}
      </div>
      {/* Phones have room for one button: it shows the speed and steps to the next. */}
      <button
        type="button"
        className="key speed"
        aria-label={`Tempo ${SPEED_NAMES[step]}, tippen für das nächste`}
        onClick={() => clock.setSpeed(SPEEDS[(step + 1) % SPEEDS.length]!)}
      >
        {SPEED_NAMES[step]}
      </button>
      <div className="track">
        <canvas ref={canvas} aria-hidden="true" />
        <div className="needle" style={{ left: `calc(${PAD}px + (100% - ${2 * PAD}px) * ${share})` }}>
          {level >= 1 && <span className={isLeft ? "left" : ""}><b>alle: </b>+{amount(level)} min<i>, alle Züge zusammen</i></span>}
        </div>
        <input
          type="range"
          min={DAY_START}
          max={DAY_END}
          step={1}
          value={minute}
          aria-label="Uhrzeit"
          aria-valuetext={hhmm(minute)}
          onChange={(e) => clock.seek(Number(e.target.value))}
        />
      </div>
    </section>
  );
}

function draw(el: HTMLCanvasElement, wave: Wave | null, bands: Bands | null, closure: Closure | null): void {
  const ratio = Math.min(2, devicePixelRatio || 1);
  const { clientWidth: w, clientHeight: h } = el;
  el.width = Math.round(w * ratio);
  el.height = Math.round(h * ratio);
  const c = context2d(el);
  c.scale(ratio, ratio);
  const x = (m: number) => PAD + ((m - DAY_START) / (DAY_END - DAY_START)) * (w - 2 * PAD);
  const floor = h - 20;
  c.font = '500 13px "Barlow Condensed", sans-serif';
  c.textAlign = "center";
  const every = w < 420 ? 6 : w < 760 ? 3 : 2;
  for (let hour = DAY_START / 60; hour <= DAY_END / 60; hour++) {
    const major = (hour - 3) % every === 0;
    c.fillStyle = TRACK;
    c.globalAlpha = major ? 0.7 : 0.3;
    c.fillRect(x(hour * 60) - 0.5, floor, 1, major ? 6 : 4);
    c.globalAlpha = 1;
    if (major) c.fillText(String(hour % 24), x(hour * 60), h - 2);
  }
  if (closure) {
    c.fillStyle = LAMP_RED;
    c.globalAlpha = 0.35;
    c.fillRect(x(closure.from), 0, Math.max(2, x(closure.until) - x(closure.from)), floor);
    c.globalAlpha = 1;
    c.fillRect(x(closure.from), floor, Math.max(2, x(closure.until) - x(closure.from)), 4);
  }
  c.fillStyle = TRACK;
  c.globalAlpha = 0.6;
  c.fillRect(PAD, floor - 0.5, w - 2 * PAD, 1);
  c.globalAlpha = 1;
  if (!wave) return;
  const top = Math.max(30, ...wave.curve, ...(bands?.high ?? []));
  const y = (v: number) => floor - (v / top) * (floor - 6);
  const at = (b: number) => x((b + 0.5) * BIN_MINUTES);
  const first = DAY_START / BIN_MINUTES;
  const last = DAY_END / BIN_MINUTES;
  if (bands) {
    c.beginPath();
    for (let b = first; b < last; b++) c.lineTo(at(b), y(bands.high[b]!));
    for (let b = last - 1; b >= first; b--) c.lineTo(at(b), y(bands.low[b]!));
    c.fillStyle = LAMP_YELLOW;
    c.globalAlpha = 0.32;
    c.fill();
    c.globalAlpha = 1;
  }
  c.beginPath();
  for (let b = first; b < last; b++) c.lineTo(at(b), y(wave.curve[b]!));
  c.strokeStyle = LAMP_YELLOW;
  c.lineWidth = 2;
  c.lineJoin = "round";
  c.stroke();
}
