/** Random draws of the what-if, off the main thread. */
import { Session, type Closure } from "./session";

export type ToWorker =
  | { type: "open"; module: WebAssembly.Module; net: Uint8Array; day: Uint8Array }
  | { type: "draw"; job: number; closures: Closure[]; seeds: number[] };

export interface DrawResult {
  job: number;
  hit: number;
  minutes: number;
  calm: number | null;
  curve: Float32Array;
  peaks: Int32Array;
}

let opened: Promise<Session> | null = null;
let current = -1;

self.onmessage = async (event: MessageEvent<ToWorker>) => {
  const message = event.data;
  if (message.type === "open") {
    opened = Session.open(message.module, message.net, message.day);
    return;
  }
  const session = await opened;
  if (!session) return;
  current = message.job;
  for (const seed of message.seeds) {
    // Let a newer request overtake: a dragged slider sends many.
    await new Promise((resolve) => setTimeout(resolve, 0));
    if (current !== message.job) return;
    session.setClosures(message.closures);
    const result: DrawResult = { job: message.job, ...session.draw(seed) };
    self.postMessage(result);
  }
};
