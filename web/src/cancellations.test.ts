import { describe, expect, it } from "vitest";
import { cancellationOf, describeCancellation } from "./cancellations";

const place = (i: number) => "ABCDEFGH"[i]!;
const text = (flags: number[]) => describeCancellation(cancellationOf(flags), place);

describe("cancellation of a train", () => {
  it("knows a train that ran from end to end", () => {
    expect(cancellationOf([0, 0, 0])).toEqual({ kind: "none" });
    expect(text([0, 0, 0])).toBeNull();
  });
  it("knows a train that never ran, also if one stop alone was left standing", () => {
    expect(text([3, 3, 3])).toBe("Fiel an diesem Tag ganz aus.");
    expect(cancellationOf([3, 0, 3]).kind).toBe("all");
  });
  it("says where a train ended early or began late", () => {
    // It still arrives at C, only the departure from there is cancelled.
    expect(text([0, 0, 2, 3, 3])).toBe("Fiel ab C aus.");
    expect(text([3, 1, 0, 0])).toBe("Fuhr erst ab B.");
    expect(text([3, 1, 0, 2, 3])).toBe("Fuhr erst ab B. Fiel ab D aus.");
  });
  it("names stops left out on the way", () => {
    expect(text([0, 3, 3, 0])).toBe("Hielt nicht in B und C.");
    expect(text([0, 3, 3, 3, 3, 0])).toBe("Ließ 4 Halte aus, zuerst B.");
  });

  it("sees a journey that was cut at the edge of the data", () => {
    const place = (stop: number) => ["A", "B", "C"][stop]!;
    expect(describeCancellation(cancellationOf([0, 0, 2]), place)).toBe("Fiel ab C aus.");
    expect(describeCancellation(cancellationOf([1, 0, 0]), place)).toBe("Fuhr erst ab A.");
  });
});
