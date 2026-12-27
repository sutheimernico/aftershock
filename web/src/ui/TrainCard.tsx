import { useMemo } from "react";
import { toChain, withoutPunctual, type ChainEntry } from "../chain";
import { describeCancellation } from "../cancellations";
import type { Clock } from "../clock";
import type { Bands } from "../engine/ensemble";
import { NodeKind, type Closure } from "../engine/session";
import { clock as hhmm } from "../format";
import { gapOf } from "../gaps";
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
    const chain = withoutPunctual(toChain(world.session.trace(worst, closure !== null), (n) => runs[n]!), measure);
    return { chain, worst, value: measure(worst), isFixed };
  }, [traffic, world, run, event, closure, result]);

  const range = bands?.peak.get(run);
  // Without reports "on time" is not an observation.
  const isUnseen = traffic.plannedTime(traffic.nodes(run)[0]) < (gapOf(world.info.day)?.until ?? 0);
  const names = world.atlas.names;
  const where = names[traffic.placeOf(worst)]!;
  const cancelled = describeCancellation(world.cancellation(run), (stop) => world.stopName(run, stop));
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
          <span>{closure ? "Von der Sperrung nicht betroffen" : isUnseen ? "Keine Verspätung gemeldet. Um diese Zeit fehlen Meldungen." : cancelled ? "Pünktlich, solange er fuhr" : "Den ganzen Weg pünktlich"}</span>
        ) : (
          <span>
            {!isFixed && "höchstens "}
            <b>+{Math.round(value)} min</b> {closure ? "zusätzlich" : "zu spät"} in {where}
            {closure && !isFixed && range && Math.round(range.low) !== Math.round(range.high) && (
              <small>
                {" "}
                gerechnet {Math.round(range.low)} bis {Math.round(range.high)}, das stimmte aber nur bei etwa jedem zehnten Zug
              </small>
            )}
          </span>
        )}
      </p>
      {cancelled && (
        <p>
          <b>{cancelled}</b> {closure ? "So war es am echten Tag, die Rechnung ändert daran nichts." : "Warum, steht nicht in den Daten."}
        </p>
      )}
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
  const place = (node: number) => world.atlas.names[traffic.placeOf(node)]!;
  const delay = (node: number) => (closure ? traffic.extra(node) : traffic.time(node) - traffic.plannedTime(node));
  const at = traffic.time(entry.handover);
  return (
    <li className={next ? entry.cause : "origin"}>
      <i style={{ background: lamp(delay(entry.handover)) }} aria-hidden="true" />
      <div>
        {isAsked ? (
          <b>{world.runName(entry.run)}</b>
        ) : (
          <button type="button" className="link" onClick={() => onTrain(entry.run, at)}>
            {world.runName(entry.run)}
          </button>
        )}{" "}
        <span className="when">
          {hhmm(at)} {place(entry.handover)}
        </span>
        <p>{reason(entry, next, world, closure, place, delay)}</p>
      </div>
      <em>+{Math.max(0, Math.round(delay(entry.handover)))}</em>
    </li>
  );
}

function reason(
  entry: ChainEntry, next: ChainEntry | undefined, world: DayWorld, closure: Closure | null,
  place: (node: number) => string, delay: (node: number) => number,
) {
  const missing = "Der Grund steht nicht in den Daten.";
  if (entry.cause === "closure" && closure) return `Stand vor der Sperrung ${targetName(world, closure)}.`;
  if (next && !entry.isDeadEnd && (entry.cause === "headway" || entry.cause === "turnaround")) {
    const other = world.runName(next.run);
    const link = world.linkInto(entry.run);
    const came = Math.round(delay(next.handover));
    const had = Math.round(delay(entry.node));
    const more = Math.round(delay(entry.handover)) - had;
    return (
      <>
        {entry.cause === "headway" ? `Musste in ${place(entry.node)} hinter ${other} warten.` : `Fährt mit dem Fahrzeug von ${other}, das zu spät ankam.`}{" "}
        <small>
          {entry.cause === "headway"
            ? "Aus dem üblichen Abstand auf dieser Strecke geschlossen."
            : link?.published
              ? "Steht so im Fahrplan."
              : `Aus Gleis und Uhrzeit geschlossen, zu ${link?.belief ?? "?"}\u00a0% sicher.`}
        </small>
        {!closure && came + 1 < had && ` Das erklärt ${came} von ${had} min, der Rest steht nicht in den Daten.`}
        {!closure && more >= 3 && ` Danach verlor er noch ${more} min.${came + 1 < had ? "" : ` ${missing}`}`}
      </>
    );
  }
  if (entry.jump) return `Größter Verlust: ${Math.round(entry.jump.minutes)} min in ${place(entry.jump.node)}. ${missing}`;
  if (entry.isDeadEnd) return `Hatte in ${place(entry.node)} schon +${Math.round(delay(entry.node))} min. ${missing}`;
  return `Verlor unterwegs immer wieder etwas Zeit. ${missing}`;
}
