import type { Closure } from "../engine/session";
import { amount } from "../format";
import type { MapView } from "../map/mapview";
import type { DayWorld } from "../world";
import { busiestLine } from "../diagram/corridor";

interface Props {
  pick: { kind: "place" | "section"; id: number };
  world: DayWorld;
  view: MapView;
  onClose: () => void;
  onBlock: (kind: Closure["kind"], id: number) => void;
  onCorridor: (corridor: number[]) => void;
}

export function PickCard({ pick, world, view, onClose, onBlock, onCorridor }: Props) {
  const { atlas } = world;
  const name = pick.kind === "place" ? atlas.names[pick.id]! : atlas.sectionName(pick.id);
  const trains = view.trainsAt(pick.kind, pick.id);
  return (
    <section className="card pick" aria-label={name}>
      <CloseButton onClose={onClose} />
      <h2>{name}</h2>
      <p>{trains === 0 ? "An diesem Tag fährt hier kein Zug." : `${amount(trains)} Züge an diesem Tag`}</p>
      <div className="actions">
        <button type="button" className="key alarm" disabled={trains === 0} onClick={() => onBlock(pick.kind, pick.id)}>
          {pick.kind === "place" ? "Bahnhof sperren" : "Strecke sperren"}
        </button>
        <button type="button" className="key" disabled={trains === 0} onClick={() => onCorridor(busiestLine(world, view, pick))}>
          Bildfahrplan
        </button>
      </div>
    </section>
  );
}

export function CloseButton({ onClose }: { onClose: () => void }) {
  return (
    <button type="button" className="close" aria-label="Schließen" onClick={onClose}>
      <svg viewBox="0 0 20 20" aria-hidden="true">
        <path d="m4 4 12 12M16 4 4 16" />
      </svg>
    </button>
  );
}
