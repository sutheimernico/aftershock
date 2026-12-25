/** The compiled engine on the real days that ship with the app. */
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { beforeAll, describe, expect, it } from "vitest";
import type { Index } from "../world";
import { BIN_MINUTES, MINUTE, Session, type Closure } from "./session";

const file = (name: string) => readFileSync(new URL(`../../public/${name}`, import.meta.url));
const unpacked = (name: string) => new Uint8Array(gunzipSync(file(`data/${name}.gz`)));
const index = JSON.parse(new TextDecoder().decode(unpacked("index.json"))) as Index;

describe.each(index.days.map((d) => d.day))("%s", (day) => {
  let session: Session;
  const closure: Closure = { kind: "place", id: index.places.indexOf("Hannover Hbf"), from: 480, until: 510 };
  beforeAll(async () => {
    session = await Session.open(await WebAssembly.compile(file("engine.wasm")), unpacked("net.bin"), unpacked(`${day}.bin`));
  });

  /** Regression: headways learned from departures only let a 30 minute closure grow all day, up to 440 trains. */
  it("a 30 minute closure of Hannover Hbf dies out the same day", () => {
    session.setClosures([closure]);
    for (let seed = 0; seed < 20; seed++) {
      const wave = session.draw(seed);
      expect(wave.hit).toBeGreaterThan(5);
      expect(wave.hit).toBeLessThan(150);
      expect(wave.calm).toBeLessThan(closure.until + 10 * 60);
    }
  });

  it("the wave grows while the station is still shut", () => {
    session.setClosures([closure]);
    const { curve } = session.show();
    const at = (minute: number) => curve[Math.floor(minute / BIN_MINUTES)]!;
    expect(at(closure.from - 10)).toBe(0);
    expect(at(closure.from + 15)).toBeGreaterThan(5);
    expect(at(closure.until - 5)).toBeGreaterThan(at(closure.from + 10));
  });

  it("nothing moves before the closure", () => {
    session.setClosures([closure]);
    session.show();
    const [base, times] = [session.i32("base"), session.i32("times")];
    let early = 0;
    let moved = 0;
    for (let n = 0; n < base.length; n++) {
      if (times[n] === base[n]) continue;
      moved++;
      if (base[n]! < closure.from * MINUTE) early++;
    }
    expect(moved).toBeGreaterThan(100);
    expect(early).toBe(0);
  });
});
