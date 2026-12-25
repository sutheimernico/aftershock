import { useMemo } from "react";
import { toChain, type ChainEntry } from "../chain";
import type { Clock } from "../clock";
import type { Bands } from "../engine/ensemble";
import { NodeKind, type Closure } from "../engine/session";
import { clock as hhmm } from "../format";
import type { MapView } from "../map/mapview";
import { lamp } from "../theme";
import type { DayWorld } from "../world";
import type { Result } from "./App";
import { targetName } from "./Desk";
import { CloseButton } from "./PickCard";

interface Props {
  run: number;
  /** Event to explain; null means the one with the largest delay. */
  event: number | null;
  world: DayWorld;
  view: MapView;
  clock: Clock;
  /** Set when the rerun with a closure is shown. */
  closure: Closure | null;
  bands: Bands | null;
  result: Result | null;
  onTrain: (run: number, minute?: number) => void;
  onClose: () => void;
  onCorridor: (corridor: number[]) => void;
}

const SHOWN = 7;

export function TrainCard({ run, event, world, view, clock, closure, bands, result, onTrain, onClose, onCorridor }: Props) {
  const { traffic } = view;
  const { chain, worst, value, isFixed } = useMemo(() => {
    // `result` only marks that the engine holds a new rerun.
    void result;
    const [first, end] = traffic.nodes(run);
    const measure = (n: number) => (closure ? traffic.extra(n) : traffic.time(n) - traffic.plannedTime(n));
    const isFixed = event !== null && measure(event) >= 1;
    let worst = isFixed ? event : first;
    for (let n = first; !isFixed && n < end; n++) {
      if (traffic.isAlive(n) && traffic.kindOf(n) !== NodeKind.Pass && measure(n) > measure(worst)) worst = n;
    }
    const runs = world.session.u32("run").slice();
    let chain = toChain(world.session.trace(worst, closure !== null), (n) => runs[n]!);
    if (closure) {
      // Behind the last train the closure still touches, the real day takes over.
      const end = chain.findIndex((e) => traffic.extra(e.node) < 1);
      if (end > 0) chain = chain.slice(0, end);
    }
    return { chain, worst, value: measure(worst), isFixed };
  }, [traffic, world, run, event, closure, result]);

  const range = bands?.peak.get(run);
  const names = world.atlas.names;
  const where = names[traffic.placeOf(worst)]!;
  const shown = chain.slice(0, SHOWN);
  const hidden = chain.length - shown.length;
  return (
    <section className="card train" aria-label={`Zug ${world.runName(run)}`}>
      <CloseButton onClose={onClose} />
      <h2>
        {world.runName(run)} <span className="plate">{closure ? "Simuliert" : "Beobachtet"}</span>
      </h2>
      <p>
        {world.origin(run)} – {world.destination(run)}
      </p>
      <p className="late">
        <i style={{ background: lamp(value) }} />
        {value < 1 ? (
          <span>{closure ? "Von der Sperrung nicht betroffen" : "Den ganzen Weg pünktlich"}</span>
        ) : (
          <span>
            <b>+{Math.round(value)} min</b> {closure ? "zusätzlich" : "zu spät"} in {where}
            {closure && !isFixed && range && Math.round(range.low) !== Math.round(range.high) && (
              <small>
                {" "}
                meist {Math.round(range.low)} bis {Math.round(range.high)}
              </small>
            )}
          </span>
        )}
      </p>
      {value >= 1 && (
        <>
          <h3>
            Backtrack <span>Woher die Verspätung kommt</span>
          </h3>
          <ol className="chain">
            {shown.map((entry, i) => (
              <Link
                key={`${entry.run}-${i}`}
                entry={entry}
                next={chain[i + 1]}
                world={world}
                view={view}
                closure={closure}
                isAsked={i === 0}
                onTrain={onTrain}
              />
            ))}
            {hidden > 0 && <li className="more">und noch {hidden} Züge weiter zurück</li>}
          </ol>
        </>
      )}
      <div className="actions">
        <button
          type="button"
          className="key"
          onClick={() => {
            clock.seek(traffic.time(worst));
            view.flyToPlace(traffic.placeOf(worst));
          }}
        >
          Zur Stelle
        </button>
        <button type="button" className="key" onClick={() => onCorridor(view.routeOf(run))}>
          Bildfahrplan
        </button>
      </div>
    </section>
  );
}

interface LinkProps {
  entry: ChainEntry;
  next: ChainEntry | undefined;
  world: DayWorld;
  view: MapView;
  closure: Closure | null;
  isAsked: boolean;
  onTrain: (run: number, minute?: number) => void;
}

function Link({ entry, next, world, view, closure, isAsked, onTrain }: LinkProps) {
  const { traffic } = view;
  const place = world.atlas.names[traffic.placeOf(entry.node)]!;
  const minutes = closure ? traffic.extra(entry.node) : entry.delay;
  const at = traffic.time(entry.node);
  return (
    <li className={next ? entry.cause : "origin"}>
      <i style={{ background: lamp(minutes) }} aria-hidden="true" />
      <div>
        {isAsked ? (
          <b>{world.runName(entry.run)}</b>
        ) : (
          <button type="button" className="link" onClick={() => onTrain(entry.run, at)}>
            {world.runName(entry.run)}
          </button>
        )}{" "}
        <span className="when">
          {hhmm(at)} {place}
        </span>
        <p>{reason(entry, next, world, closure)}</p>
      </div>
      <em>+{Math.max(0, Math.round(minutes))}</em>
    </li>
  );
}

function reason(entry: ChainEntry, next: ChainEntry | undefined, world: DayWorld, closure: Closure | null) {
  const other = next ? world.runName(next.run) : "";
  if (entry.cause === "closure" && closure) return `Steht vor der Sperrung ${targetName(world, closure)}.`;
  if (entry.cause === "headway" && next) {
    return (
      <>
        Muss hinter {other} warten. <small>Aus dem üblichen Abstand auf dieser Strecke geschlossen.</small>
      </>
    );
  }
  if (entry.cause === "turnaround" && next) {
    const link = world.linkInto(entry.run);
    return (
      <>
        Fährt mit dem Fahrzeug von {other}, das zu spät ankommt.{" "}
        <small>
          {link?.published ? "Steht so im Fahrplan." : `Aus Gleis und Uhrzeit geschlossen, zu ${link?.belief ?? "?"} % sicher.`}
        </small>
      </>
    );
  }
  if (entry.jump) {
    return `Verliert hier ${Math.round(entry.jump.minutes)} min. Der Grund steht nicht in den Daten.`;
  }
  return "Verliert unterwegs immer wieder etwas Zeit. Der Grund steht nicht in den Daten.";
}
