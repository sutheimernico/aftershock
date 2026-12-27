import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Clock } from "../clock";
import { Ensemble, type Bands } from "../engine/ensemble";
import type { Closure, RunHit, Wave } from "../engine/session";
import { shortDate } from "../format";
import { lamp } from "../theme";
import { MapView, type Pick } from "../map/mapview";
import { loadBase, loadDay, type DayWorld, type Loaded } from "../world";
import { Desk } from "./Desk";
import { Diagram } from "./Diagram";
import { PickCard } from "./PickCard";
import { Proof } from "./Proof";
import { Timeline } from "./Timeline";
import { TrainCard } from "./TrainCard";

const DRAWS = 200;
/** What people see first: the example from the project's headline. */
export function caution({ cases }: Loaded["index"]): string {
  if (!cases) return "";
  const worse = cases.cases.filter((c) => (c.direct.mean_predicted ?? 0) < (c.direct.mean_delay ?? 0)).length;
  const often = worse === cases.cases.length ? "jedes Mal" : `${worse}-mal`;
  return `Bei ${cases.cases.length} echten Sperrungen kam es ${often} schlimmer als vorhergesagt. Die Spannen hier sind nicht geprüft, wohl zu eng.`;
}

const EXAMPLE = { place: "Hannover Hbf", from: 8 * 60, until: 8 * 60 + 30 };

export type Mode = "real" | "closed";

interface Opened {
  world: DayWorld;
  bytes: Uint8Array;
}

export interface Result {
  wave: Wave;
  hits: RunHit[];
}

export function App() {
  const [base, setBase] = useState<Loaded | null>(null);
  const [day, setDay] = useState<string | null>(null);
  const [opened, setOpened] = useState<Opened | null>(null);
  const [received, setReceived] = useState(0);
  const [failure, setFailure] = useState<string | null>(null);

  useEffect(() => {
    loadBase((n) => setReceived((r) => r + n))
      .then((loaded) => {
        setBase(loaded);
        setDay(loaded.index.days[0]!.day);
      })
      .catch((e: unknown) => setFailure(String(e)));
  }, []);

  useEffect(() => {
    if (!base || !day) return;
    let stale = false;
    const info = base.index.days.find((d) => d.day === day)!;
    loadDay(base, info, (n) => setReceived((r) => r + n))
      .then((next) => {
        if (stale) next.world.session.close();
        else setOpened(next);
      })
      .catch((e: unknown) => setFailure(String(e)));
    return () => {
      stale = true;
    };
  }, [base, day]);

  if (failure) return <Failure text={failure} />;
  if (!base || !opened) return <Loading received={received} />;
  return (
    <Panel
      key={opened.world.info.day}
      base={base}
      opened={opened}
      loadingDay={opened.world.info.day !== day}
      onDay={setDay}
      onFailure={setFailure}
    />
  );
}

function Loading({ received }: { received: number }) {
  return (
    <main className="gate" aria-busy="true">
      <h1 className="wordmark">Aftershock</h1>
      <p role="status">Lade Fahrplan und Verspätungen eines Tages … {(received / 1e6).toFixed(1).replace(".", ",")} MB</p>
      <div className="lamps" aria-hidden="true">
        {[0, 1, 2, 3, 4].map((i) => (
          <i key={i} className={received > i * 750_000 ? "on" : ""} />
        ))}
      </div>
    </main>
  );
}

function Failure({ text }: { text: string }) {
  const webgl = text.includes("WebGL2");
  return (
    <main className="gate" role="alert">
      <h1 className="wordmark">Aftershock</h1>
      <p>
        {webgl
          ? "Dieser Browser kann die Karte nicht zeichnen, weil WebGL 2 fehlt oder abgeschaltet ist."
          : "Die Daten konnten nicht geladen werden."}
      </p>
      <button type="button" className="key" onClick={() => location.reload()}>
        Nochmal versuchen
      </button>
      <p className="small">{text}</p>
    </main>
  );
}

interface PanelProps {
  base: Loaded;
  opened: Opened;
  loadingDay: boolean;
  onDay: (day: string) => void;
  onFailure: (text: string) => void;
}

function Panel({ base, opened, loadingDay, onDay, onFailure }: PanelProps) {
  const { world, bytes } = opened;
  const { atlas } = base;
  const host = useRef<HTMLDivElement>(null);
  const desk = useRef<HTMLElement>(null);
  const [view, setView] = useState<MapView | null>(null);
  const [clock] = useState(() => new Clock(EXAMPLE.from - 5));
  const ensemble = useRef<Ensemble | null>(null);
  const [closure, setClosure] = useState<Closure | null>(() => {
    const id = atlas.names.indexOf(EXAMPLE.place);
    return id < 0 ? null : { kind: "place", id, from: EXAMPLE.from, until: EXAMPLE.until };
  });
  const [mode, setMode] = useState<Mode>("closed");
  const [bands, setBands] = useState<{ of: Closure; bands: Bands; done: boolean } | null>(null);
  const [picked, setPicked] = useState<{ kind: "place" | "section"; id: number } | null>(null);
  const [train, setTrainOnly] = useState<number | null>(null);
  const [event, setEvent] = useState<number | null>(null);
  const setTrain = useCallback((run: number | null, node: number | null = null) => {
    setTrainOnly(run);
    setEvent(node);
  }, []);
  const [corridor, setCorridor] = useState<number[] | null>(null);
  const [proof, setProof] = useState(false);

  const onPick = useRef<(pick: Pick | null) => void>(() => {});
  onPick.current = (pick) => {
    setTrain(pick?.kind === "train" ? pick.id : null);
    setPicked(pick && pick.kind !== "train" ? { kind: pick.kind, id: pick.id } : null);
  };

  useEffect(() => {
    let created: MapView;
    try {
      created = new MapView(host.current!, world, (now) => clock.tick(now), (p) => onPick.current(p));
    } catch (e) {
      onFailure(String(e));
      return;
    }
    setView(created);
    if (import.meta.env.DEV || location.search.includes("probe")) Object.assign(window, { aftershock: { view: created, clock, world } });
    const stop = clock.subscribe(() => created.invalidate());
    return () => {
      stop();
      created.dispose();
    };
  }, [world, clock, onFailure]);

  useEffect(() => {
    const made = new Ensemble(base.module, base.net, bytes, DRAWS, (next, done) => {
      if (asked.current) setBands({ of: asked.current, bands: next, done });
    });
    ensemble.current = made;
    return () => {
      made.close();
      world.session.close();
    };
  }, [base, bytes, world]);
  const asked = useRef<Closure | null>(null);

  // The rerun takes a few milliseconds, so it runs right here while a slider moves.
  const result = useMemo<Result | null>(() => {
    if (!closure) return null;
    world.session.setClosures([closure]);
    const wave = world.session.show();
    return { wave, hits: world.session.runHits() };
  }, [closure, world]);

  useEffect(() => {
    asked.current = closure;
    if (!closure) return ensemble.current?.cancel();
    const wait = setTimeout(() => ensemble.current?.run([closure]), 120);
    return () => clearTimeout(wait);
  }, [closure]);

  // A phone shows the country too small to see the first trains stop, so it starts at the closed station.
  useEffect(() => {
    if (view && window.innerWidth < 760) view.flyToPlace(world.atlas.names.indexOf(EXAMPLE.place), 0.0011);
  }, [view, world]);

  const closed = mode === "closed" && closure !== null;
  // During render, not in an effect: the train card below reads the times of the chosen world while it renders.
  useMemo(() => {
    void result; // marks that the engine holds a new rerun
    view?.setWave(closed);
  }, [view, closed, result]);
  useEffect(() => {
    view?.setScene({
      closures: closed ? [closure] : [],
      wave: closed,
      train,
      place: picked?.kind === "place" ? picked.id : null,
      section: picked?.kind === "section" ? picked.id : null,
    });
  }, [view, closed, closure, train, picked]);

  /** Train to fly to once its card is there and the free part of the map is known. */
  const route = useRef<number | null>(null);
  // Keep the country in the part of the map that no plate covers.
  useEffect(() => {
    if (!view) return;
    const measure = () => {
      const plate = desk.current!.getBoundingClientRect();
      const wide = window.innerWidth >= 760;
      // The open sheet closes again when a train is chosen, so the map aims at the space above the closed one.
      const sheet = desk.current!.classList.contains("open") ? window.innerHeight - 72 - Math.min(436, window.innerHeight * 0.52) : plate.top;
      const cover = document.querySelector(".card")?.getBoundingClientRect();
      const card = cover?.top ?? Infinity;
      // Next to the card, unless that leaves only a slit.
      const isDocked = cover !== undefined && cover.left < plate.right + 60;
      const beside = cover && cover.left - plate.right > 300 ? window.innerWidth - cover.left : 12;
      view.setInsets(
        wide
          ? { left: plate.right, right: beside, top: window.innerWidth <= 1100 ? 116 : 60, bottom: isDocked ? window.innerHeight - cover.top : 126 }
          : { left: 0, right: 0, top: 76, bottom: Math.max(0, window.innerHeight - Math.min(sheet - 28, card)) },
      );
    };
    measure();
    if (route.current !== null) view.flyToRoute(route.current);
    route.current = null;
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, [view, train, event, picked, mode]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const typing = e.target instanceof HTMLInputElement && e.target.type !== "range";
      if (e.key === " " && !typing && !(e.target instanceof HTMLButtonElement)) {
        e.preventDefault();
        clock.play(!clock.playing);
      } else if (e.key === "Escape") {
        if (proof) setProof(false);
        else if (corridor) setCorridor(null);
        else {
          setTrain(null);
          setPicked(null);
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [clock, proof, corridor, setTrain]);

  const close = useCallback(
    (kind: Closure["kind"], id: number) => {
      const start = Math.min(25 * 60, Math.round(clock.minute / 5) * 5);
      const length = closure ? closure.until - closure.from : 30;
      const from = closure?.from ?? start;
      setClosure({ kind, id, from, until: from + length });
      setMode("closed");
      setPicked(null);
      setTrain(null);
      clock.seek(from - 5);
      clock.play(true);
    },
    [clock, closure, setTrain],
  );

  const showTrain = useCallback(
    (run: number, minute?: number, node?: number) => {
      setPicked(null);
      setTrain(run, node);
      route.current = run;
      if (minute !== undefined) clock.seek(minute);
    },
    [clock, setTrain],
  );

  const currentBands = bands && bands.of === closure ? bands : null;
  return (
    <main className="panel">
      <div
        ref={host}
        className="map"
        tabIndex={0}
        role="application"
        aria-label="Karte des Bahnnetzes. Pfeiltasten verschieben, Plus und Minus zoomen, 0 zeigt ganz Deutschland."
      />
      {!corridor && (
        <ul className="legend onmap" aria-label="Farben auf der Karte">
          <li className="plate">{closed ? "Simuliert" : "Beobachtet"}</li>
          <li>
            <i style={{ background: lamp(5) }} /> ab 3 min
          </li>
          <li>
            <i style={{ background: lamp(20) }} /> <span>
              ab 15 min {closed ? "später" : "zu spät"}
              {closed && <em> durch die Sperrung</em>}
            </span>
          </li>
        </ul>
      )}
      {!corridor && <p className="credit"><i>Strecken </i>© OpenStreetMap, <i>Fahrplan: </i>Deutsche Bahn. Kein Bahn-Angebot.</p>}
      <header className="head">
        <h1 className="wordmark">Aftershock</h1>
        <label className="day">
          <span className="visually-hidden">Tag</span>
          <select value={loadingDay ? undefined : world.info.day} onChange={(e) => onDay(e.target.value)} disabled={loadingDay}>
            {base.index.days.map((d) => (
              <option key={d.day} value={d.day}>
                {shortDate(d.day)}
                {window.innerWidth >= 760 && ` · ${d.label}`}
              </option>
            ))}
          </select>
        </label>
        <button type="button" className="key" onClick={() => setProof(true)}>
          Wie gut stimmt das?
        </button>
      </header>
      <Desk
        ref={desk}
        world={world}
        view={view}
        clock={clock}
        closure={closure}
        mode={mode}
        result={result}
        bands={currentBands}
        train={train}
        caution={caution(base.index)}
        onClosure={setClosure}
        onMode={setMode}
        onTrain={showTrain}
        onCorridor={setCorridor}
      />
      {view && picked && (
        <PickCard pick={picked} world={world} view={view} onClose={() => setPicked(null)} onBlock={close} onCorridor={setCorridor} />
      )}
      {view && train !== null && (
        <TrainCard
          key={`${train}-${event}`}
          run={train}
          event={closed ? event : null}
          world={world}
          view={view}
          clock={clock}
          closure={closed ? closure : null}
          bands={closed ? (currentBands?.bands ?? null) : null}
          result={closed ? result : null}
          onTrain={showTrain}
          onClose={() => setTrain(null)}
          onCorridor={setCorridor}
        />
      )}
      <Timeline clock={clock} wave={closed ? (result?.wave ?? null) : null} bands={closed ? (currentBands?.bands ?? null) : null} closure={closed ? closure : null} />
      {view && corridor && (
        <Diagram
          corridor={corridor}
          world={world}
          view={view}
          clock={clock}
          closure={closed ? closure : null}
          result={result}
          train={train}
          onCorridor={setCorridor}
          onTrain={setTrain}
          onClose={() => setCorridor(null)}
        />
      )}
      {proof && <Proof index={base.index} onClose={() => setProof(false)} />}
    </main>
  );
}
