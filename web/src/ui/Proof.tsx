import { useEffect, useRef, useState } from "react";
import { clock } from "../format";
import { HELD } from "../held";
import type { Benchmark, CaseStudies, Index } from "../world";

const MODELS = [
  { id: "hybrid", name: "Netz + Lernverfahren", how: "beides zusammen" },
  { id: "network_full", name: "Netzmodell", how: "rechnet Züge, Strecken und Fahrzeuge durch, wie auf der Karte" },
  { id: "trees", name: "Lernverfahren ohne Netz", how: "lernt aus früheren Tagen, kennt andere Züge nicht" },
  { id: "persistence", name: "Verspätung bleibt, wie sie ist", how: "die einfachste Annahme" },
  { id: "historical_median", name: "Üblicher Wert dieses Zuges", how: "Mitte der früheren Tage" },
];
const HORIZONS = ["15", "30", "60", "120"];
const SLICES = [
  { id: "all", name: "Alle Züge" },
  { id: "running_late_5", name: "Schon 5 min zu spät" },
  { id: "long_distance", name: "Fernzüge" },
];

const SETS = {
  fresh: { name: "Frische Tage", note: "Diese Tage hat vor der letzten Fassung niemand ausgewertet. Das ist die Zahl, die zählt." },
  first: {
    name: "Erste Messung",
    note: "Hier fiel ein Fehler auf, der jetzt behoben ist: Fernzüge zwischen zwei Halten mussten im Modell hinter Zügen warten, die erst nach ihnen kamen.",
  },
  fixed: {
    name: "Gleiche Tage, Fehler behoben",
    note: "Dieselben Tage wie bei der ersten Messung. Weil der Fehler an ihnen gefunden wurde, sind sie kein unberührter Test mehr.",
  },
};

const one = (value: number, digits = 1) => value.toFixed(digits).replace(".", ",");

export function Proof({ index, onClose }: { index: Index; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => dialog.current!.showModal(), []);
  return (
    <dialog ref={dialog} className="proof" onClose={onClose} aria-label="Wie gut stimmt das?">
      <button type="button" className="close" aria-label="Schließen" onClick={() => dialog.current!.close()}>
        <svg viewBox="0 0 20 20" aria-hidden="true">
          <path d="m4 4 12 12M16 4 4 16" />
        </svg>
      </button>
      <h2>
        Track Record <span>Wie gut das Modell stimmt</span>
      </h2>
      {index.benchmarks.length > 0 ? (
        <Scores benchmarks={index.benchmarks} trainDays={index.fit.train_days} />
      ) : (
        <p>Die Treffsicherheit ist noch nicht gemessen. Bis dahin sind alle Zahlen zur Sperrung nur eine Modellrechnung.</p>
      )}
      {index.cases && <Cases studies={index.cases} />}
      <h3>Was es nicht kann</h3>
      <ul className="limits">
        <li>Bei einer Sperrung leitet das Modell niemanden um und streicht keinen Zug. Die echte Leitstelle tut beides.</li>
        <li>Es rechnet aus, was zu Fahrplan und Erfahrung passt. Ein Beweis, dass die Sperrung schuld wäre, ist das nicht.</li>
        <li>
          Welches Fahrzeug welchen Zug fährt, steht fast nie in den Daten. {index.fit.pairs_believed.toLocaleString("de-DE")}{" "}
          Übergaben sind aus Gleis, Uhrzeit und gemeinsamen Verspätungen geschlossen.
        </li>
        <li>Anschlüsse rechnet es nicht mit: Kein Zug wartet im Modell auf Umsteiger.</li>
        <li>Güterzüge fehlen, ebenso Züge ohne Livedaten.</li>
        <li>
          In den Nächten auf den 20. und den 26. September fehlen Meldungen, etwa von halb zwei bis vier. Züge sehen dort pünktlich aus,
          ohne dass es jemand weiß. Ob auch in den Stunden nach Mitternacht am Ende dieser Tage Meldungen fehlen, wissen wir nicht.
        </li>
      </ul>
      <h3>Woher die Daten kommen</h3>
      <p className="sources">
        Fahrplan und Verspätungen: Deutsche Bahn, gesammelt von{" "}
        <a href="https://huggingface.co/datasets/piebro/deutsche-bahn-data">piebro/deutsche-bahn-data</a> (CC BY 4.0),
        bereinigt und mit eigenen Berechnungen ergänzt. Strecken: ©{" "}
        <a href="https://www.openstreetmap.org/copyright">OpenStreetMap-Mitwirkende</a> (ODbL). Bahnhöfe:{" "}
        <a href="https://github.com/trainline-eu/stations">trainline-eu/stations</a> (ODbL). Aftershock ist ein privates
        Projekt und hat mit der Deutschen Bahn nichts zu tun.
      </p>
    </dialog>
  );
}

function Scores({ benchmarks, trainDays }: { benchmarks: Benchmark[]; trainDays: number }) {
  const [slice, setSlice] = useState("all");
  const [set, setSet] = useState(benchmarks[0]!.id);
  const { rows, days } = benchmarks.find((b) => b.id === set)!;
  const cell = (model: string, horizon: string) =>
    rows.find((r) => r.slice === slice && r.model === model && r.horizon === horizon);
  const best = (horizon: string) =>
    Math.min(...MODELS.map((m) => Number(cell(m.id, horizon)?.mae ?? Infinity)).map((v) => Math.round(v * 100)));
  // The verdict follows the numbers, so it stays true when they change.
  const wins = (a: string, b: string) => HORIZONS.filter((h) => Number(cell(a, h)?.mae) < Number(cell(b, h)?.mae));
  const alone = wins("network_full", "trees");
  const verdict = [
    alone.length === 0
      ? "Das Netzmodell allein ist schlechter als das Lernverfahren ohne Netz."
      : alone.length === HORIZONS.length
        ? "Schon das Netzmodell allein ist besser als das Lernverfahren ohne Netz."
        : `Das Netzmodell allein schlägt das Lernverfahren ohne Netz nur bei ${alone.join(" und ")} min Vorschau.`,
    wins("hybrid", "trees").length === HORIZONS.length && "Zusammen sind sie immer besser als das Lernverfahren allein.",
  ].filter(Boolean);
  const coverage = HORIZONS.map((h) => Number(cell("network_full", h)?.coverage80 ?? 0) * 100);
  const top = Math.max(...rows.filter((r) => r.slice === slice && HORIZONS.includes(r.horizon)).map((r) => Number(r.mae)));
  return (
    <>
      <p>
        Gelernt aus {trainDays} Tagen bis Juli 2026, geprüft an {days} Testtagen im September und Oktober. Die Tabelle zeigt,
        um wie viele Minuten jede Vorhersage im Schnitt danebenliegt. Kurzer Balken ist besser, der beste ist schwarz.
      </p>
      {benchmarks.length > 1 && (
        <label className="which">
          Messung{" "}
          <select value={set} onChange={(e) => setSet(e.target.value as Benchmark["id"])}>
            {benchmarks.map((b) => (
              <option key={b.id} value={b.id}>
                {SETS[b.id].name}
              </option>
            ))}
          </select>
        </label>
      )}
      <p>{SETS[set].note}</p>
      {verdict.length > 0 && (
        <p>
          <b>{verdict.join(" ")}</b>
        </p>
      )}
      <div className="switch wrap" role="group" aria-label="Welche Züge">
        {SLICES.map((s) => (
          <button key={s.id} type="button" aria-pressed={slice === s.id} onClick={() => setSlice(s.id)}>
            {s.name}
          </button>
        ))}
      </div>
      <table>
        <thead>
          <tr>
            <th scope="col">Fehler in Minuten, Vorhersage für</th>
            {HORIZONS.map((h) => (
              <th key={h} scope="col">
                in {h} min
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {MODELS.map((m) => (
            <tr key={m.id}>
              <th scope="row">
                {m.name} <small>{m.how}</small>
              </th>
              {HORIZONS.map((h) => {
                const value = Number(cell(m.id, h)?.mae ?? NaN);
                const wins = Math.round(value * 100) === best(h);
                return (
                  <td key={h} className={wins ? "best" : ""}>
                    <i style={{ width: `${(value / top) * 100}%` }} aria-hidden="true" />
                    {one(value, 2)}
                    {wins && <span className="visually-hidden"> (beste)</span>}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
      <p>
        Das Netzmodell nennt auch eine Spanne, in der 80 % der Züge liegen sollen. Gemessen sind es{" "}
        {Math.round(Math.min(...coverage))} bis {Math.round(Math.max(...coverage))} %.
      </p>
    </>
  );
}

function Cases({ studies }: { studies: CaseStudies }) {
  const { direct, spread } = studies;
  const worseThanSaid = studies.cases.filter((c) => (c.direct.mean_predicted ?? 0) < (c.direct.mean_delay ?? 0)).length;
  const misled = studies.cases.filter((c) => (c.spread.mae_told ?? 0) > (c.spread.mae_blind ?? 0)).length;
  return (
    <>
      <h3>Echte Sperrungen nachgerechnet</h3>
      <p>
        Dafür sind {direct.cases} andere Testtage ausgesucht: Dort stand ein Bahnhof wirklich still. Das Modell kennt den Tag bis zehn Minuten danach und
        bekommt gesagt, wie lange es noch dauert.
      </p>
      <p>
        <b>
          Die Spannen der Vorhersage sind bei Sperrungen zu eng: Statt 80 % lagen nur {Math.round(direct.coverage80 * 100)} % der Ankünfte
          darin.{" "}
          {worseThanSaid > 0 &&
            (worseThanSaid === studies.cases.length
              ? "Und es kam in jedem Fall schlimmer als berechnet."
              : `In ${worseThanSaid} von ${studies.cases.length} Fällen kam es schlimmer als berechnet.`)}
        </b>
      </p>
      <p>
        <b>
          Die Spannen, die du bei einer Sperrung siehst, sind durchgefallen: Von den Zügen lagen im November nur {HELD.trains[0]} % und im Juli
          nur {HELD.trains[1]} % darin, 80 % sollten es sein.
        </b>{" "}
        Die Zahl der Züge lag bei höchstens {HELD.number} % der {HELD.standstills} Stillstände in ihrer Spanne, die Minuten bei höchstens{" "}
        {HELD.minutes} %. Nimm die Zahlen als grobe Richtung.
      </p>
      <p>
        Züge durch den gesperrten Bahnhof: Das Modell liegt im Schnitt {one(direct.mae_told)} Minuten daneben. Lässt man die
        Verspätung einfach stehen, sind es {one(direct.mae_stays)}.
      </p>
      <p>
        Züge, die dort gar nicht halten und die das Modell trotzdem später erwartet, sind die eigentliche Probe:{" "}
        {one(spread.mae_told)} Minuten daneben, ohne Wissen um die Sperrung {one(spread.mae_blind)}. Das sind nur{" "}
        {spread.arrivals} Ankünfte, und in {misled} von {spread.cases} Fällen machte dieses Wissen die Vorhersage schlechter.
      </p>
      <p>Tage, an denen dort vor allem Züge ausfielen, sind nicht dabei.</p>
      <table className="cases">
        <thead>
          <tr>
            <th scope="col">Stillstand</th>
            <th scope="col">Echt</th>
            <th scope="col">Modell</th>
          </tr>
        </thead>
        <tbody>
          {studies.cases.map((c) => (
            <tr key={c.day}>
              <th scope="row">
                {c.name}{" "}
                <small>
                  {new Date(`${c.day}T12:00`).toLocaleDateString("de-DE", { day: "numeric", month: "short" })},{" "}
                  {clock(c.from)} bis {clock(c.until)}
                </small>
              </th>
              <td>{c.direct.mean_delay === undefined ? "–" : `+${one(c.direct.mean_delay)}`}</td>
              <td>{c.direct.mean_predicted === undefined ? "–" : `+${one(c.direct.mean_predicted)}`}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="small">Mittlere Verspätung in Minuten bei den Zügen, die durch den Bahnhof mussten.</p>
    </>
  );
}
