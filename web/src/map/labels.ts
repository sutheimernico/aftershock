/** Station names on a 2D canvas above the map, most important first, never overlapping. */
import { context2d } from "../canvas";
import type { Closure } from "../engine/session";
import { INK, LAMP_RED, PANEL, TRACK } from "../theme";
import type { Atlas } from "../world";
import type { Camera } from "./camera";

export interface Marks {
  closures: Closure[];
  minute: number;
  selectedPlace: number | null;
  /** Route of the selected train, as places. */
  route: number[] | null;
  /** Labels to draw next to trains: screen position is computed from map metres. */
  tags: { x: number; y: number; text: string; color: string }[];
}

const FONT = '"Barlow Condensed", sans-serif';

export class Labels {
  private readonly context: CanvasRenderingContext2D;
  private readonly widths = new Map<string, number>();

  constructor(
    readonly canvas: HTMLCanvasElement,
    private readonly atlas: Atlas,
    /** Places, the ones people know first. */
    private readonly order: ArrayLike<number>,
  ) {
    this.context = context2d(canvas);
  }

  draw(camera: Camera, ratio: number, marks: Marks): void {
    const c = this.context;
    c.setTransform(ratio, 0, 0, ratio, 0, 0);
    c.clearRect(0, 0, camera.width, camera.height);
    if (marks.route) this.route(camera, marks.route);
    const taken: [number, number, number, number][] = [];
    const forced = new Set<number>(marks.closures.filter((x) => x.kind === "place").map((x) => x.id));
    if (marks.selectedPlace !== null) forced.add(marks.selectedPlace);
    for (const x of marks.closures) this.closure(camera, x, marks.minute, taken);
    for (const tag of marks.tags) this.tag(camera, tag, taken);
    if (marks.route) for (const p of [marks.route[0]!, marks.route.at(-1)!]) forced.add(p);
    for (const p of forced) this.name(camera, p, taken, true);
    // Fewer names when zoomed out.
    const budget = Math.min(this.atlas.names.length, Math.round(34 * (camera.scale / 0.0009) ** 2.1));
    let drawn = 0;
    for (let i = 0; i < budget && drawn < 160; i++) {
      const p = this.order[i]!;
      if (!forced.has(p) && this.name(camera, p, taken, false)) drawn++;
    }
  }

  private name(camera: Camera, p: number, taken: [number, number, number, number][], strong: boolean): boolean {
    const [x, y] = camera.toScreen(this.atlas.x[p]!, this.atlas.y[p]!);
    if (x < -60 || y < -20 || x > camera.width + 60 || y > camera.height + 20) return false;
    const c = this.context;
    const text = this.atlas.names[p]!;
    c.font = strong ? `600 15px ${FONT}` : `500 13px ${FONT}`;
    const key = `${strong}${text}`;
    let width = this.widths.get(key);
    if (width === undefined) this.widths.set(key, (width = c.measureText(text).width));
    const spots = strong ? this.around(width, 16, 20) : this.around(width, 8, 9);
    for (const [i, [dx, dy]] of spots.entries()) {
      const box: [number, number, number, number] = [x + dx - 3, y + dy - 12, x + dx + width + 3, y + dy + 4];
      const free = !taken.some((t) => t[0] < box[2] && t[2] > box[0] && t[1] < box[3] && t[3] > box[1]);
      // A strong name is always drawn, if need be over something else in the last spot.
      if (!free && !(strong && i === spots.length - 1)) continue;
      taken.push(box);
      if (strong) {
        c.fillStyle = TRACK;
        c.fillRect(box[0] - 2, box[1] - 2, width + 10, 20);
        c.fillStyle = INK;
      } else {
        c.lineJoin = "round";
        c.lineWidth = 3.5;
        c.strokeStyle = PANEL;
        c.strokeText(text, x + dx, y + dy);
        c.fillStyle = TRACK;
      }
      c.fillText(text, x + dx, y + dy);
      return true;
    }
    return false;
  }

  /** Right, left, above and below a dot; `side` and `above` are the distances from it. */
  private around(width: number, side: number, above: number): [number, number][] {
    return [
      [side, 4],
      [-side - width, 4],
      [-width / 2, -above],
      [-width / 2, above + 9],
    ];
  }

  private closure(camera: Camera, x: Closure, minute: number, taken: [number, number, number, number][]): void {
    const c = this.context;
    const active = minute >= x.from && minute < x.until;
    c.lineWidth = 3;
    c.strokeStyle = LAMP_RED;
    c.globalAlpha = active ? 1 : 0.55;
    if (x.kind === "place") {
      const [px, py] = camera.toScreen(this.atlas.x[x.id]!, this.atlas.y[x.id]!);
      const r = 11;
      c.beginPath();
      c.arc(px, py, r, 0, Math.PI * 2);
      if (active) {
        c.moveTo(px - r * 0.7, py + r * 0.7);
        c.lineTo(px + r * 0.7, py - r * 0.7);
      }
      c.stroke();
      taken.push([px - r, py - r, px + r, py + r]);
    } else {
      c.beginPath();
      const { shapeFirst, shapeX, shapeY } = this.atlas;
      for (let i = shapeFirst[x.id]!; i < shapeFirst[x.id + 1]!; i++) {
        const [px, py] = camera.toScreen(shapeX[i]!, shapeY[i]!);
        if (i === shapeFirst[x.id]) c.moveTo(px, py);
        else c.lineTo(px, py);
      }
      c.lineWidth = 6;
      c.setLineDash([8, 5]);
      c.stroke();
      c.setLineDash([]);
    }
    c.globalAlpha = 1;
  }

  private route(camera: Camera, places: number[]): void {
    const c = this.context;
    const { shapeFirst, shapeX, shapeY } = this.atlas;
    c.beginPath();
    for (let k = 1; k < places.length; k++) {
      const s = this.atlas.sectionBetween(places[k - 1]!, places[k]!);
      if (s === undefined) {
        c.moveTo(...camera.toScreen(this.atlas.x[places[k - 1]!]!, this.atlas.y[places[k - 1]!]!));
        c.lineTo(...camera.toScreen(this.atlas.x[places[k]!]!, this.atlas.y[places[k]!]!));
        continue;
      }
      for (let i = shapeFirst[s]!; i < shapeFirst[s + 1]!; i++) {
        const at = camera.toScreen(shapeX[i]!, shapeY[i]!);
        if (i === shapeFirst[s]) c.moveTo(...at);
        else c.lineTo(...at);
      }
    }
    c.lineCap = "round";
    c.lineJoin = "round";
    c.globalAlpha = 0.5;
    c.lineWidth = 7;
    c.strokeStyle = TRACK;
    c.stroke();
    c.globalAlpha = 1;
  }

  private tag(camera: Camera, tag: Marks["tags"][number], taken: [number, number, number, number][]): void {
    const c = this.context;
    const [x, y] = camera.toScreen(tag.x, tag.y);
    c.font = `600 14px ${FONT}`;
    const width = c.measureText(tag.text).width;
    const box: [number, number, number, number] = [x + 11, y - 25, x + 25 + width, y - 5];
    c.fillStyle = INK;
    c.fillRect(box[0], box[1], width + 14, 20);
    c.fillStyle = tag.color;
    c.fillText(tag.text, x + 18, y - 10);
    taken.push(box);
  }
}
