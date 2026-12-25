/** Colours of the signal-box panel, shared by CSS (see styles.css), WebGL and canvas. */
export const PANEL = "#4d5a50";
export const SEAM = "#3f4b42";
export const TRACK = "#e6ebe0";
export const PLATE = "#cdd5c7";
export const INK = "#1a211c";
export const LAMP_WHITE = "#f5f7ef";
export const LAMP_YELLOW = "#ffc61a";
export const LAMP_RED = "#ff4a32";

/** Minutes from which a lamp turns yellow and red. */
export const YELLOW_FROM = 3;
export const RED_FROM = 15;

export function rgb(hex: string): [number, number, number] {
  const n = Number.parseInt(hex.slice(1), 16);
  return [(n >> 16) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

export function lamp(minutes: number): string {
  return minutes >= RED_FROM ? LAMP_RED : minutes >= YELLOW_FROM ? LAMP_YELLOW : LAMP_WHITE;
}
