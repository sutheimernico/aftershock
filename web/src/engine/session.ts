/** Typed access to the WASM engine. Results are read straight from its memory. */

type Pointer = number;

interface Exports {
  memory: WebAssembly.Memory;
  reserve(len: number): Pointer;
  session_open(net: Pointer, netLen: number, day: Pointer, dayLen: number): Pointer;
  session_close(session: Pointer): void;
  error_ptr(): Pointer;
  error_len(): number;
  buffer_ptr(session: Pointer, which: number): Pointer;
  buffer_len(session: Pointer, which: number): number;
  clear_closures(session: Pointer): void;
  add_closure(session: Pointer, kind: number, id: number, from: number, until: number): void;
  show(session: Pointer): void;
  draw(session: Pointer, seed: number): void;
  trace(session: Pointer, node: number, rerun: number): void;
}

/** Order as in engine/src/wasm.rs. */
const BUFFERS = {
  kind: 0, place: 1, section: 2, stop: 3, planned: 4, base: 5, times: 6, alive: 7, runNode: 8, moved: 9, curve: 10,
  runs: 11, summary: 12, steps: 13, peaks: 14, run: 15,
} as const;

/** Engine time unit: tenths of a minute since midnight. */
export const MINUTE = 10;
export const NO_SECTION = 0xffffffff;
export const NO_NODE = 0xffffffff;
export const enum NodeKind {
  Departure = 0,
  Arrival = 1,
  Pass = 2,
}

export const CAUSES = ["timetable", "run", "turnaround", "connection", "headway", "closure"] as const;
export type Cause = (typeof CAUSES)[number];

export interface Closure {
  kind: "place" | "section";
  id: number;
  /** Minutes since midnight. */
  from: number;
  until: number;
}

export interface RunHit {
  run: number;
  /** First event with extra delay. */
  first: number;
  /** Minutes. */
  peak: number;
  atEnd: number;
  cause: Cause;
  /** Index of the run that passed the delay on, or -1. */
  parent: number;
  own: number;
  downstream: number;
}

export interface Wave {
  hit: number;
  minutes: number;
  /** Minutes since midnight, or null if nothing happened. */
  calm: number | null;
  /** Extra delay minutes of all moving trains per five-minute bin. */
  curve: Float32Array;
}

export interface TraceStep {
  node: number;
  cause: Cause;
  delay: number;
  added: number;
}

export const BIN_MINUTES = 5;

export class Session {
  private constructor(
    private readonly wasm: Exports,
    private readonly pointer: Pointer,
  ) {}

  static async open(module: WebAssembly.Module, net: Uint8Array, day: Uint8Array): Promise<Session> {
    const instance = await WebAssembly.instantiate(module, {});
    const wasm = instance.exports as unknown as Exports;
    const put = (bytes: Uint8Array) => {
      const at = wasm.reserve(bytes.byteLength);
      new Uint8Array(wasm.memory.buffer, at, bytes.byteLength).set(bytes);
      return at;
    };
    const netAt = put(net);
    const pointer = wasm.session_open(netAt, net.byteLength, put(day), day.byteLength);
    if (pointer === 0) {
      const text = new Uint8Array(wasm.memory.buffer, wasm.error_ptr(), wasm.error_len());
      throw new Error(new TextDecoder().decode(text));
    }
    return new Session(wasm, pointer);
  }

  close(): void {
    this.wasm.session_close(this.pointer);
  }

  private address(name: keyof typeof BUFFERS): [ArrayBuffer, Pointer, number] {
    const which = BUFFERS[name];
    const at = this.wasm.buffer_ptr(this.pointer, which);
    return [this.wasm.memory.buffer as ArrayBuffer, at, this.wasm.buffer_len(this.pointer, which)];
  }

  /** Views become invalid when the engine allocates, so take them again after every call. */
  u8(name: "kind" | "alive"): Uint8Array {
    return new Uint8Array(...this.address(name));
  }
  u16(name: "place"): Uint16Array {
    return new Uint16Array(...this.address(name));
  }
  u32(name: "section" | "stop" | "runNode" | "moved" | "run"): Uint32Array {
    return new Uint32Array(...this.address(name));
  }
  i32(name: "planned" | "base" | "times" | "runs" | "steps" | "peaks"): Int32Array {
    return new Int32Array(...this.address(name));
  }
  private f32(name: "curve" | "summary"): Float32Array {
    return new Float32Array(...this.address(name));
  }

  setClosures(closures: Closure[]): void {
    this.wasm.clear_closures(this.pointer);
    for (const c of closures) {
      const kind = c.kind === "place" ? 0 : 1;
      this.wasm.add_closure(this.pointer, kind, c.id, Math.round(c.from * MINUTE), Math.round(c.until * MINUTE));
    }
  }

  private wave(): Wave {
    const [hit = 0, minutes = 0, calm = -1] = this.f32("summary");
    return { hit, minutes, calm: calm < 0 ? null : calm / MINUTE, curve: this.f32("curve").slice() };
  }

  /** Central scenario. Updates `times`. */
  show(): Wave {
    this.wasm.show(this.pointer);
    return this.wave();
  }

  /** One random draw; `peaks` holds pairs of run and highest extra delay in tenths. */
  draw(seed: number): Wave & { peaks: Int32Array } {
    this.wasm.draw(this.pointer, seed);
    return { ...this.wave(), peaks: this.i32("peaks").slice() };
  }

  runHits(): RunHit[] {
    const flat = this.i32("runs");
    const out: RunHit[] = [];
    for (let i = 0; i < flat.length; i += 8) {
      out.push({
        run: flat[i]!,
        first: flat[i + 1]!,
        peak: flat[i + 2]! / MINUTE,
        atEnd: flat[i + 3]! / MINUTE,
        cause: CAUSES[flat[i + 4]!]!,
        parent: flat[i + 5]!,
        own: flat[i + 6]!,
        downstream: flat[i + 7]!,
      });
    }
    return out;
  }

  trace(node: number, rerun: boolean): TraceStep[] {
    this.wasm.trace(this.pointer, node, rerun ? 1 : 0);
    const flat = this.i32("steps");
    const out: TraceStep[] = [];
    for (let i = 0; i < flat.length; i += 4) {
      out.push({
        node: flat[i]!,
        cause: CAUSES[flat[i + 1]!]!,
        delay: flat[i + 2]! / MINUTE,
        added: flat[i + 3]! / MINUTE,
      });
    }
    return out;
  }
}
