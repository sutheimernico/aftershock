/** What the app says about cancelled trains and about its own ranges, on the days that ship with it. */
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, describe, expect, it } from "vitest";
import { Clock } from "./clock";
import { parsePack, type Pack } from "./engine/pack";
import { Session } from "./engine/session";
import { HELD } from "./held";
import type { MapView } from "./map/mapview";
import { Traffic } from "./map/traffic";
import { caution } from "./ui/App";
import { Desk } from "./ui/Desk";
import { Proof } from "./ui/Proof";
import { TrainCard } from "./ui/TrainCard";
import { Atlas, DayWorld, type Index } from "./world";

const file = (name: string) => readFileSync(new URL(`../public/${name}`, import.meta.url));
const unpacked = (name: string) => new Uint8Array(gunzipSync(file(`data/${name}.gz`)));
const index = JSON.parse(new TextDecoder().decode(unpacked("index.json"))) as Index;
const none = () => {};
const text = (element: ReactElement) =>
  renderToStaticMarkup(element)
    .replace(/<[^>]*>/g, "")
    .replace(/\s+/g, " ");

describe.each(index.days.map((d) => d.day))("%s", (day) => {
  let world: DayWorld;
  let pack: Pack;
  let view: MapView;
  /** Per run: stops where the train really called. Bit 1: arrival cancelled, bit 2: departure cancelled. */
  let served: number[][];

  beforeAll(async () => {
    const bytes = unpacked(`${day}.bin`);
    pack = parsePack(bytes);
    const session = await Session.open(await WebAssembly.compile(file("engine.wasm")), unpacked("net.bin"), bytes);
    const atlas = new Atlas(parsePack(unpacked("map.bin")), index.places);
    world = new DayWorld(index.days.find((d) => d.day === day)!, pack, session, atlas);
    view = { traffic: new Traffic(world, atlas) } as unknown as MapView;
    served = Array.from({ length: world.runs }, (_, run) => {
      const out = [];
      for (let i = pack.run_first![run]!; i < pack.run_first![run + 1]!; i++) if (pack.stop_flags![i] !== 3) out.push(i);
      return out;
    });
  });

  const isCut = (run: number) => pack.stop_flags!.subarray(pack.run_first![run]!, pack.run_first![run + 1]!).some((f) => f !== 0);
  const card = (run: number) =>
    text(
      <TrainCard
        run={run} event={null} world={world} view={view} clock={new Clock(600)} closure={null} bands={null} result={null}
        onTrain={none} onClose={none} onCorridor={none}
      />,
    );

  it("counts only trains that ran, and names the cancelled ones", () => {
    const said = text(
      <Desk
        ref={null} world={world} view={null} clock={new Clock(600)} closure={null} mode="real" result={null} bands={null} train={null}
        caution="" onClosure={none} onMode={none} onTrain={none} onCorridor={none}
      />,
    );
    const never = served.filter((s) => s.length < 2).length;
    const partly = served.filter((s, run) => s.length >= 2 && isCut(run)).length;
    expect(never).toBeGreaterThan(400);
    const exact = (n: number) => n.toLocaleString("de-DE");
    expect(said).toContain(`${exact(world.runs - never)} Züge, so wie sie an diesem Tag gefahren sind`);
    expect(said).toContain(`${exact(never)} weitere fielen ganz aus`);
    expect(said).toContain(`${exact(partly)} fuhren nur einen Teil`);
    // Hours in which the source reports nothing but "exactly on time".
    const until = { "2026-09-20": "04:00", "2026-09-26": "04:00" }[day];
    if (until) expect(said).toContain(`Vor ${until} fehlen Meldungen.`);
    else expect(said).not.toContain("fehlen Meldungen");
  });

  it("does not call a train punctual in hours without reports", () => {
    if (day !== "2026-09-20" && day !== "2026-09-26") return;
    const { traffic } = view;
    // A train that was over before 03:30 on both days.
    const run = served.findIndex((s, r) => {
      const [first, end] = traffic.nodes(r);
      const delay = (n: number) => traffic.time(n) - traffic.plannedTime(n);
      const all = Array.from({ length: end - first }, (_, i) => first + i);
      return s.length > 1 && !isCut(r) && traffic.plannedTime(end - 1) < 210 && all.every((n) => delay(n) < 1);
    });
    expect(run).toBeGreaterThanOrEqual(0);
    expect(card(run)).toContain("Keine Verspätung gemeldet. Um diese Zeit fehlen Meldungen.");
    expect(card(run)).not.toContain("Den ganzen Weg pünktlich");
  });

  it("never calls a partly cancelled train punctual all the way, and says what was cancelled", () => {
    let checked = 0;
    for (let run = 0; run < world.runs && checked < 120; run++) {
      const stops = served[run]!;
      if (stops.length < 2 || !isCut(run)) continue;
      checked++;
      const said = card(run);
      expect(said).not.toContain("Den ganzen Weg pünktlich");
      expect(said).toMatch(/Fiel ab .+ aus\.|Fuhr erst ab |Hielt nicht in |Ließ \d+ Halte aus/);
      if (stops.at(-1)! < world.runFirst[run + 1]! - 1) {
        expect(said).toContain(`Fiel ab ${world.atlas.names[world.stopPlace[stops.at(-1)!]!]} aus.`);
      }
    }
    expect(checked).toBe(120);
  }, 60_000);
});

describe("nights without reports", () => {
  it("are named where the limits stand", () => {
    expect(text(<Proof index={index} onClose={none} />)).toContain("In den Nächten auf den 20. und den 26. September fehlen Meldungen");
  });
});

describe("the ranges", () => {
  const proof = JSON.parse(readFileSync(new URL("../../results/ranges_proof.json", import.meta.url), "utf8"));
  const sets = [proof.november.main, proof.july.main];
  const percent = (share: number) => Math.round(share * 100);
  it("carry the measured shares", () => {
    expect(HELD.standstills).toBe(sets[0].closures + sets[1].closures);
    expect(HELD.trains).toEqual(sets.map((s) => percent(s.engine_draws.coverage80)));
    expect(HELD.number).toBe(Math.max(...sets.map((s) => percent(s.hit.engine_draws))));
    expect(HELD.minutes).toBe(Math.max(...sets.map((s) => percent(s.typical.engine_draws))));
  });
  it("of the forecast and of the what-if are told apart, both with their share", () => {
    const said = text(<Proof index={index} onClose={none} />);
    expect(said).toContain("Spannen der Vorhersage");
    expect(said).toContain("43 %");
    expect(said).toContain("lagen im November nur 7 % und im Juli nur 11 % darin");
    expect(said).not.toContain("nicht geprüft");
  });
  it("say next to the results how rarely they held", () => {
    expect(caution()).toContain("Nur etwa jeder zehnte Zug lag in seiner Spanne");
    expect(caution()).not.toContain("nicht geprüft");
  });
});
