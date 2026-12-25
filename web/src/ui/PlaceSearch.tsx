import { useEffect, useId, useMemo, useRef, useState } from "react";
import type { Atlas } from "../world";

const fold = (text: string) =>
  text.toLowerCase().replaceAll("ä", "ae").replaceAll("ö", "oe").replaceAll("ü", "ue").replaceAll("ß", "ss").replace(/[()\s]+/g, " ");

export function searchPlaces(names: string[], query: string, limit = 8): number[] {
  const wanted = fold(query.trim());
  if (!wanted) return [];
  const starts: number[] = [];
  const contains: number[] = [];
  // Names are sorted by traffic, so the first matches are the ones people mean.
  names.forEach((name, i) => {
    const folded = fold(name);
    if (folded.startsWith(wanted)) starts.push(i);
    else if (folded.includes(wanted)) contains.push(i);
  });
  return [...starts, ...contains].slice(0, limit);
}

interface Props {
  atlas: Atlas;
  label: string;
  value: string;
  onChoose: (place: number) => void;
  onTyping?: () => void;
}

/** Text field with suggestions (WAI-ARIA combobox: focus stays in the field, arrows move the active option). */
export function PlaceSearch({ atlas, label, value, onChoose, onTyping }: Props) {
  const id = useId();
  const [query, setQuery] = useState<string | null>(null);
  const [active, setActive] = useState(0);
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (query !== null) field.current?.scrollIntoView({ block: "nearest" });
  }, [query]);
  const found = useMemo(() => searchPlaces(atlas.names, query ?? ""), [atlas, query]);
  const choose = (place: number) => {
    setQuery(null);
    onChoose(place);
    field.current?.blur();
  };
  return (
    <div className="search">
      <label htmlFor={id}>{label}</label>
      <input
        ref={field}
        id={id}
        role="combobox"
        aria-expanded={found.length > 0}
        aria-controls={`${id}-list`}
        aria-activedescendant={found.length > 0 ? `${id}-${active}` : undefined}
        aria-autocomplete="list"
        autoComplete="off"
        spellCheck={false}
        placeholder="Bahnhof suchen"
        value={query ?? value}
        onFocus={(e) => e.target.select()}
        onChange={(e) => {
          setQuery(e.target.value);
          setActive(0);
          onTyping?.();
        }}
        onBlur={() => setQuery(null)}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown") setActive(Math.min(active + 1, found.length - 1));
          else if (e.key === "ArrowUp") setActive(Math.max(active - 1, 0));
          else if (e.key === "Enter" && found[active] !== undefined) choose(found[active]);
          else if (e.key === "Escape") setQuery(null);
          else return;
          e.preventDefault();
          e.stopPropagation();
        }}
      />
      {query !== null && query.trim() !== "" && (
        <ul id={`${id}-list`} role="listbox" aria-label="Vorschläge">
          {found.map((place, i) => (
            <li
              key={place}
              id={`${id}-${i}`}
              role="option"
              aria-selected={i === active}
              // Before blur, which would close the list.
              onPointerDown={(e) => {
                e.preventDefault();
                choose(place);
              }}
            >
              {atlas.names[place]}
            </li>
          ))}
          {found.length === 0 && <li className="none">Kein Bahnhof mit diesem Namen</li>}
        </ul>
      )}
    </div>
  );
}
