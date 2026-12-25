import { useEffect, useRef } from "react";
import type { Index } from "../world";

export function Proof({ index, onClose }: { index: Index; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => dialog.current!.showModal(), []);
  return (
    <dialog ref={dialog} className="proof" onClose={onClose} aria-label="Wie gut stimmt das?">
      <h2>
        Track Record <span>Wie gut das Modell stimmt</span>
      </h2>
      <p>{index.fit.train_days} Trainingstage</p>
      <button type="button" className="key" onClick={() => dialog.current!.close()}>
        Schließen
      </button>
    </dialog>
  );
}
