import { useId, useState, type ReactNode } from "react";

const intoView = (el: HTMLElement | null) => el?.scrollIntoView({ block: "nearest" });

interface Props {
  label: string;
  /** Rest of the label, dropped where three results share a line. */
  more?: string;
  value: ReactNode;
  children: ReactNode;
}

/** One result in a `dl`: label with a small "i", value, and on demand a sentence that says what it means. */
export function Metric({ label, more = "", value, children }: Props) {
  const [isOpen, setIsOpen] = useState(false);
  const id = useId();
  return (
    <div>
      <dt>
        {label}
        <i>{more}</i>
        <button
          type="button"
          className="info"
          aria-label={`Was heißt „${label}${more}“?`}
          aria-expanded={isOpen}
          aria-controls={id}
          onClick={() => setIsOpen(!isOpen)}
        >
          i
        </button>
      </dt>
      <dd className="value">{value}</dd>
      {isOpen && (
        <dd id={id} className="info-text" ref={intoView}>
          {children}
        </dd>
      )}
    </div>
  );
}
