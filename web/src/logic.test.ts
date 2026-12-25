import { Camera } from "./map/camera";
import { describe, expect, it } from "vitest";
import { toChain, withoutPunctual } from "./chain";
import { combine, quantile } from "./engine/ensemble";
import { parsePack } from "./engine/pack";
import { amount, amountRange, clock, clockRange, duration, rounded } from "./format";
import { searchPlaces } from "./ui/PlaceSearch";

describe("format", () => {
  it("wraps after midnight and floors the minute", () => {
    expect(clock(1445.9)).toBe("00:05");
    expect(clock(59)).toBe("00:59");
  });
  it("keeps two significant digits, no more than the model knows", () => {
    expect(rounded(17.4)).toBe(17);
    expect(rounded(3347)).toBe(3300);
    expect(amount(12_860)).toBe("13.000");
  });
  it("words ranges", () => {
    expect(amountRange({ low: 29, mid: 31, high: 35 })).toBe("29 bis 35");
    expect(amountRange({ low: 5, mid: 5, high: 5.2 })).toBe("etwa 5");
    expect(clockRange({ low: 681, mid: 690, high: 682 })).toBe("gegen 11:20");
    expect(duration(90)).toBe("1 h 30 min");
  });
});

describe("station search", () => {
  const names = ["Hannover Hbf", "Göttingen", "Hannover-Nordstadt", "Bad Göttingen"];
  it("accepts umlauts written out and prefers the start of the name", () => {
    expect(searchPlaces(names, "goett")).toEqual([1, 3]);
    expect(searchPlaces(names, "HANN")).toEqual([0, 2]);
    expect(searchPlaces(names, "  ")).toEqual([]);
  });
});

describe("chain", () => {
  const step = (node: number, cause: "run" | "turnaround" | "headway" | "closure", delay: number, added: number) => ({
    node, cause, delay, added,
  });
  it("groups events by train and keeps the event where the delay came in", () => {
    const chain = toChain(
      [step(9, "run", 12, 0), step(8, "turnaround", 12, -2), step(4, "run", 14, 9), step(3, "headway", 5, 5), step(1, "closure", 6, 6)],
      (n) => (n > 5 ? 2 : n > 2 ? 1 : 0),
    );
    expect(chain.map((e) => [e.run, e.node, e.cause])).toEqual([[2, 8, "turnaround"], [1, 3, "headway"], [0, 1, "closure"]]);
    expect(chain[1]!.jump).toEqual({ node: 4, minutes: 9 });
  });
});

describe("a chain", () => {
  const step = (node: number, cause: "run" | "headway", delay: number, added: number) => ({ node, cause, delay, added });
  const late = new Map([[9, 51], [8, 40], [3, 0], [2, 34]]);
  const delayAt = (node: number) => late.get(node) ?? 0;

  it("keeps the event through which a train passed its delay on", () => {
    const [asked] = toChain([step(9, "run", 51, 11), step(8, "headway", 40, 6), step(2, "run", 34, 5)], (n) => (n > 5 ? 1 : 0));
    expect([asked!.handover, asked!.node]).toEqual([9, 8]);
  });

  /** Regression: "+51, has to wait behind RB59", and RB59 was punctual. */
  it("never names a punctual train as the reason", () => {
    const chain = toChain([step(9, "run", 51, 11), step(8, "headway", 40, 40), step(3, "run", 0, 0)], (n) => (n > 5 ? 1 : 0));
    const cut = withoutPunctual(chain, delayAt);
    expect(cut.map((e) => [e.run, e.isDeadEnd])).toEqual([[1, true]]);
  });

  /** Regression: "+66, largest loss 3 min", while the train already had +40 where the trace broke off. */
  it("names no largest loss when more was lost before the trace broke off", () => {
    const steps = (lost: number) => [step(9, "run", 51, lost), step(8, "headway", 40, 40), step(3, "run", 0, 0)];
    const jump = (lost: number) => withoutPunctual(toChain(steps(lost), (n) => (n > 5 ? 1 : 0)), delayAt)[0]!.jump;
    expect(jump(3)).toBeNull();
    expect(jump(45)).toEqual({ node: 9, minutes: 45 });
  });

  it("stays whole while every train in it was late", () => {
    const chain = toChain([step(8, "headway", 40, 6), step(2, "run", 34, 5)], (n) => (n > 5 ? 1 : 0));
    expect(withoutPunctual(chain, delayAt)).toEqual(chain);
  });
});

describe("camera", () => {
  /** Regression: choosing the same train again made the map black. */
  it("stays valid when it flies to where it almost is", () => {
    for (let i = 1; i < 400; i++) {
      const camera = new Camera();
      const scale = 0.0004 + i * 1.7e-5;
      camera.jump([1000, 2000, scale]);
      camera.fly([1000, 2000, scale * (1 + 2 ** -52)], 0, true);
      camera.step(100);
      expect(Number.isFinite(camera.x + camera.y + camera.scale)).toBe(true);
    }
  });
});

describe("ensemble", () => {
  it("interpolates quantiles", () => {
    expect(quantile([0, 10], 0.25)).toBe(2.5);
    expect(quantile([], 0.5)).toBe(0);
  });
  it("counts draws that spare a train as zero delay", () => {
    const draw = (peaks: number[]) => ({
      job: 1, hit: peaks.length / 2, minutes: 10, calm: 600, curve: new Float32Array([1, 2]), peaks: Int32Array.from(peaks),
    });
    const bands = combine([draw([7, 60]), draw([7, 40]), draw([]), draw([])]);
    expect(bands.risk.get(7)).toBe(0.5);
    expect(bands.peak.get(7)!.low).toBe(0);
    expect(bands.peak.get(7)!.mid).toBe(2);
  });
});

describe("pack", () => {
  it("rejects foreign and cut-off files", () => {
    expect(() => parsePack(new Uint8Array(20))).toThrow("Keine");
    const cut = new Uint8Array(40);
    const view = new DataView(cut.buffer);
    view.setUint32(0, 0x314d4f44, true);
    view.setUint32(4, 1, true);
    view.setUint32(24, 2, true);
    view.setUint32(28, 100, true);
    expect(() => parsePack(cut)).toThrow("unvollständig");
  });
});
