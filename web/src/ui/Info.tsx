import { useId, useState, type ReactNode } from "react";

const intoView = (el: HTMLElement | null) => el?.scrollIntoView({ block: "nearest" });

/** Small "i" next to a number. Opens one sentence below it. */
export function Info({ label, children }: { label: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <>
      <button
        type="button"
        className="info"
        aria-label={`Was heißt „${label}“?`}
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen(!open)}
      >
        i
      </button>
      {open && (
        <p id={id} className="info-text" ref={intoView}>
          {children}
        </p>
      )}
    </>
  );
}
