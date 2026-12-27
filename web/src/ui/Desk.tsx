import { useEffect, useState, type Ref } from "react";
import type { Clock } from "../clock";
import type { Bands } from "../engine/ensemble";
import { MINUTE, type Closure } from "../engine/session";
import { amount, amountRange, clock as hhmm, clockRange, duration, exact, quarter } from "../format";
import type { MapView } from "../map/mapview";
import { gapOf } from "../gaps";
import { lamp } from "../theme";
import type { DayWorld } from "../world";
import type { Mode, Result } from "./App";
import { Metric } from "./Info";
import { PlaceSearch } from "./PlaceSearch";

const LIST = 80;
const DURATIONS = [15, 30, 60, 120];

interface Props {
  ref: Ref<HTMLElement>;
  world: DayWorld;
  view: MapView | null;
  clock: Clock;
  closure: Closure | null;
  mode: Mode;
  result: Result | null;
  bands: { bands: Bands; done: boolean } | null;
  train: number | null;
  /** How the model did on real closures. */
  caution: string;
  onClosure: (closure: Closure) => void;
  onMode: (mode: Mode) => void;
  onTrain: (run: number, minute?: number, node?: number) => void;
  onCorridor: (corridor: number[]) => void;
}

export function targetName(world: DayWorld, closure: Closure): string {
  return closure.kind === "place" ? world.atlas.names[closure.id]! : world.atlas.sectionName(closure.id);
}

export function Desk(props: Props) {
  const { world, view, clock, closure, mode, result, bands, onClosure, onMode } = props;
  const [open, setOpen] = useState(false);
  // On a phone the open sheet would hide the train that was just chosen.
  const { train } = props;
  useEffect(() => {
    if (train !== null) setOpen(false);
  }, [train]);
  const change = (part: Partial<Closure>) => {
    if (!closure) return;
    onClosure({ ...closure, ...part });
    onMode("closed");
  };
  const length = closure ? closure.until - closure.from : 30;
  return (
    <aside ref={props.ref} className={`desk ${open ? "open" : ""} ${mode === "real" ? "short" : ""}`} aria-label="Sperrung und Folgen">
      <div className="top">
        <button type="button" className="grip" aria-expanded={open} onClick={() => setOpen(!open)}>
          <span className="visually-hidden">{open ? "Weniger zeigen" : "Mehr zeigen"}</span>
        </button>
        <div className="switch" role="group" aria-label="Ansicht">
          <button type="button" aria-pressed={mode === "real"} onClick={() => onMode("real")}>
            Echter Tag
          </button>
          <button type="button" aria-pressed={mode === "closed"} onClick={() => onMode("closed")}>
            Mit Sperrung
          </button>
        </div>
      </div>
      {mode === "real" ? (
        <RealDay world={world} />
      ) : (
        <>
          <div className="controls">
            <h2>
              Red Signal <em className="plate">Simuliert</em>
              <span>Sperr einen Bahnhof: Wer kommt später?</span>
            </h2>
            <PlaceSearch
              atlas={world.atlas}
              label="Hier geht nichts mehr"
              value={closure ? targetName(world, closure) : ""}
              onTyping={() => setOpen(true)}
              onChoose={(id) => {
                const from = closure?.from ?? quarter(clock.minute);
                onClosure({ kind: "place", id, from, until: from + length });
                setOpen(false);
                document.querySelector(".desk")?.scrollTo(0, 0);
                view?.flyToPlace(id, 0.0016);
              }}
            />
            {closure && (
              <>
                <label className="slide">
                  <span>
                    ab <b>{hhmm(closure.from)}</b>
                  </span>
                  <input
                    type="range"
                    min={4 * 60}
                    max={23 * 60}
                    step={5}
                    value={closure.from}
                    aria-label="Beginn der Sperrung"
                    aria-valuetext={hhmm(closure.from)}
                    onChange={(e) => {
                      const from = Number(e.target.value);
                      change({ from, until: from + length });
                      clock.seek(from);
                    }}
                  />
                </label>
                <div className="durations" role="group" aria-label="Dauer der Sperrung">
                  {DURATIONS.map((d) => (
                    <button key={d} type="button" className="key" aria-pressed={d === length} onClick={() => change({ until: closure.from + d })}>
                      {duration(d)}
                    </button>
                  ))}
                </div>
              </>
            )}
          </div>
          {result && closure && <Consequences {...props} result={result} closure={closure} bands={bands} />}
        </>
      )}
    </aside>
  );
}

function RealDay({ world }: { world: DayWorld }) {
  const gap = gapOf(world.info.day);
  return (
    <div className="real">
      <p>
        {exact(world.runs - world.cancelled.all)} Züge, so wie sie an diesem Tag gefahren sind. Jede Lampe ist ein Zug.
      </p>
      <p>
        {exact(world.cancelled.all)} weitere fielen ganz aus und haben keine Lampe. {exact(world.cancelled.part)} fuhren nur einen Teil ihres
        Wegs.
      </p>
      {gap && (
        <p>
          <b>Vor {hhmm(gap.until)} fehlen Meldungen.</b> Züge sehen dort pünktlich aus, ohne dass es jemand weiß. Wie es am Ende des Tages
          nach Mitternacht ist, wissen wir nicht.
        </p>
      )}
      <ul className="legend">
        <li>
          <i style={{ background: lamp(0) }} /> unter 3 min zu spät
        </li>
        <li>
          <i style={{ background: lamp(5) }} /> ab 3 min
        </li>
        <li>
          <i style={{ background: lamp(20) }} /> ab 15 min
        </li>
      </ul>
      <p>Tipp auf einen Zug, dann siehst du, woher seine Verspätung kommt.</p>
    </div>
  );
}

function Consequences({ caution, world, result, closure, bands, train, onTrain }: Props & { result: Result; closure: Closure }) {
  const [tab, setTab] = useState<"trains" | "jumps">("trains");
  const { wave, hits } = result;
  const b = bands?.bands;
  const late = hits.filter((h) => h.peak >= 3);
  const typical = late.reduce((sum, h) => sum + h.peak, 0) / Math.max(1, late.length);
  if (wave.hit === 0) {
    return (
      <p className="quiet" role="status">
        In dieser Zeit fährt hier kein Zug, den die Sperrung spürbar aufhält. Probier eine andere Uhrzeit.
      </p>
    );
  }
  return (
    <>
      <dl className="numbers" data-draws={b?.draws ?? 0}>
        <Metric label="Züge später" more=" dran" value={b ? amountRange(b.hit) : `etwa ${amount(wave.hit)}`}>
          So viele Züge sind durch die Sperrung irgendwo mindestens 3 Minuten später als am echten Tag.
        </Metric>
        <Metric label="Im Schnitt" more=" später" value={`${b ? amountRange(b.typical) : `etwa ${amount(typical)}`} min`}>
          So viele Minuten verliert ein betroffener Zug zusätzlich, gemessen dort, wo es ihn am schlimmsten trifft.
        </Metric>
        <Metric
          label="Wieder ruhig"
          value={b?.calm ? clockRange(b.calm) : `gegen ${hhmm(quarter(wave.calm ?? closure.until))}`}
        >
          Ab dann ist weniger als ein Zwanzigstel der größten Welle übrig. Ausfälle und Umleitungen, mit denen die
          Leitstelle gegensteuert, rechnet das Modell nicht mit.
        </Metric>
      </dl>
      <p className="basis">
        {!bands?.done && `Rechnet noch, ${b?.draws ?? 0} von 200 Durchläufen fertig. `}
        Modellrechnung ohne Ausfälle und Umleitungen. {caution}
      </p>
      <div className="tabs" role="tablist" aria-label="Folgen">
        <button type="button" role="tab" id="tab-trains" aria-controls="folgen" aria-selected={tab === "trains"} onClick={() => setTab("trains")}>
          Betroffene Züge
        </button>
        <button type="button" role="tab" id="tab-jumps" aria-controls="folgen" aria-selected={tab === "jumps"} onClick={() => setTab("jumps")}>
          Wo es überspringt
        </button>
      </div>
      <div id="folgen" role="tabpanel" aria-labelledby={`tab-${tab}`} className="rows">
        {tab === "trains" ? (
          <Trains world={world} hits={hits} bands={b} train={train} onTrain={onTrain} />
        ) : (
          <Jumps world={world} hits={hits} train={train} onTrain={onTrain} />
        )}
      </div>
    </>
  );
}

interface RowsProps {
  world: DayWorld;
  hits: Result["hits"];
  onTrain: Props["onTrain"];
}

function firstTime(world: DayWorld, node: number): number {
  return world.session.i32("times")[node]! / 10;
}

function Trains({ world, hits, bands, train, onTrain }: RowsProps & { bands: Bands | undefined; train: number | null }) {
  const sorted = hits.filter((h) => h.peak >= 3).sort((a, b) => b.peak - a.peak);
  return (
    <ol>
      {sorted.slice(0, LIST).map((h) => {
        const range = bands?.peak.get(h.run);
        const low = range ? Math.round(range.low) : 0;
        const high = range ? Math.round(range.high) : 0;
        return (
          <li key={h.run}>
            <button type="button" aria-pressed={h.run === train} onClick={() => onTrain(h.run, firstTime(world, h.first))}>
              <i style={{ background: lamp(h.peak) }} />
              <b>{world.runName(h.run)}</b>
              <span>nach {world.goesTo(h.run)}</span>
              <em>{range && low !== high ? `+${low}–${high}` : `+${Math.round(h.peak)}`}</em>
            </button>
          </li>
        );
      })}
      {sorted.length > LIST && <li className="more">und {amount(sorted.length - LIST)} weitere mit weniger</li>}
    </ol>
  );
}

/** Published links are certain, inferred ones are not, and people should see which is which. */
function sameTrain(world: DayWorld, run: number): string {
  return world.linkInto(run)?.published ? "gleiches Fahrzeug" : "wohl gleiches Fahrzeug";
}

function Jumps({ world, hits, train, onTrain }: RowsProps & { train: number | null }) {
  const jumps = hits.filter((h) => h.parent >= 0 && h.downstream >= 5).sort((a, b) => b.downstream - a.downstream);
  if (jumps.length === 0) return <p className="quiet">Die Verspätung springt auf keinen anderen Zug über.</p>;
  const places = world.session.u16("place");
  // The delay at the moment it jumps over, the same number the train card opens with.
  const [times, base] = [world.session.i32("times"), world.session.i32("base")];
  return (
    <ol className="jumps">
      <li className="more">Oben steht, was die meisten weiteren Verspätungen auslöst.</li>
      {jumps.slice(0, 40).map((h) => (
        <li key={h.run}>
          <button type="button" aria-pressed={h.run === train} onClick={() => onTrain(h.run, firstTime(world, h.first), h.first)}>
            <i className={h.cause} aria-hidden="true" />
            <b>
              {world.runName(hits[h.parent]!.run)} → {world.runName(h.run)} nach {world.goesTo(h.run)}
            </b>
            <span>
              {hhmm(firstTime(world, h.first))} {world.atlas.names[places[h.first]!]},{" "}
              {h.cause === "turnaround" ? sameTrain(world, h.run) : "muss dahinter warten"}
            </span>
            <em>+{Math.round((times[h.first]! - base[h.first]!) / MINUTE)}</em>
          </button>
        </li>
      ))}
    </ol>
  );
}
