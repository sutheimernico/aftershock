/** Reader for the DOM1 container of named little-endian arrays (see engine/src/pack.rs). */

export type PackArray = Uint8Array | Int16Array | Int32Array | Float32Array | Uint16Array;
export type Pack = Record<string, PackArray>;

const TYPES = [Uint8Array, Int16Array, Int32Array, Float32Array, Uint16Array] as const;

export function parsePack(bytes: Uint8Array): Pack {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.byteLength < 8 || view.getUint32(0, true) !== 0x314d4f44) throw new Error("Keine Aftershock-Datei");
  const count = view.getUint32(4, true);
  const out: Pack = {};
  let at = 8 + count * 24;
  for (let i = 0; i < count; i++) {
    const entry = 8 + i * 24;
    const name = new TextDecoder().decode(bytes.subarray(entry, entry + 16)).replace(/\0+$/, "");
    const Type = TYPES[view.getUint32(entry + 16, true)];
    const length = view.getUint32(entry + 20, true);
    if (!Type) throw new Error(`Unbekannter Typ in ${name}`);
    const size = length * Type.BYTES_PER_ELEMENT;
    if (at + size > bytes.byteLength) throw new Error("Datei ist unvollständig");
    // Copy: the source offset need not be aligned for the element type.
    out[name] = new Type(bytes.slice(at, at + size).buffer);
    at += Math.ceil(size / 4) * 4;
  }
  return out;
}

export async function fetchUnpacked(url: string, onBytes?: (received: number) => void): Promise<Uint8Array> {
  const response = await fetch(url);
  if (!response.ok || !response.body) throw new Error(`${url}: ${response.status}`);
  const counter = new TransformStream<Uint8Array<ArrayBuffer>, Uint8Array<ArrayBuffer>>({
    transform(chunk, controller) {
      onBytes?.(chunk.byteLength);
      controller.enqueue(chunk);
    },
  });
  // Some servers label .gz files as content-encoding: gzip and the browser unpacks them already.
  const raw = new Uint8Array(await new Response(response.body.pipeThrough(counter)).arrayBuffer());
  if (raw[0] !== 0x1f || raw[1] !== 0x8b) return raw;
  const stream = new Blob([raw]).stream().pipeThrough(new DecompressionStream("gzip"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}
