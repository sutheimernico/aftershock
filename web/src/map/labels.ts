/** Station names on a 2D canvas above the map, most important first, never overlapping. */
import { context2d } from "../canvas";
import type { Closure } from "../engine/session";
import { INK, LAMP_RED, PANEL, TRACK } from "../theme";
import type { Atlas } from "../world";
import type { Camera, Insets } from "./camera";

export interface Marks {
  closures: Closure[];
  minute: number;
  selectedPlace: number | null;
  selectedSection: number | null;
  /** Names stay out of these edges, which plates cover. */
  edges: Insets;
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
    const { left, top, bottom } = marks.edges;
    const taken: [number, number, number, number][] = [
      [-999, -999, left, camera.height],
      [-999, -999, camera.width + 999, top + 12],
      [-999, camera.height - bottom - 24, camera.width + 999, camera.height + 999],
    ];
    if (marks.selectedSection !== null) {
      this.section(camera, marks.selectedSection);
      c.globalAlpha = 0.7;
      c.lineWidth = 9;
      c.strokeStyle = TRACK;
      c.stroke();
      c.globalAlpha = 1;
    }
    const forced = new Set<number>(marks.closures.filter((x) => x.kind === "place").map((x) => x.id));
    if (marks.selectedPlace !== null) forced.add(marks.selectedPlace);
    for (const x of marks.closures) this.closure(camera, x, marks.minute, taken);
    for (const tag of marks.tags) this.tag(camera, tag, taken);
    if (marks.route) for (const p of [marks.route[0]!, marks.route.at(-1)!]) forced.add(p);
    const shut = marks.closures.find((x) => x.kind === "place");
    const isShut = shut !== undefined && marks.minute >= shut.from && marks.minute < shut.until;
    for (const p of forced) this.name(camera, p, taken, true, p === shut?.id ? (isShut ? "shut" : "waiting") : null);
    // Fewer names when zoomed out.
    const budget = Math.min(this.atlas.names.length, Math.round(34 * (camera.scale / 0.0009) ** 2.1));
    let drawn = 0;
    for (let i = 0; i < budget && drawn < 160; i++) {
      const p = this.order[i]!;
      if (!forced.has(p) && this.name(camera, p, taken, false)) drawn++;
    }
  }

  private name(camera: Camera, p: number, taken: [number, number, number, number][], strong: boolean, sign: "shut" | "waiting" | null = null): boolean {
    const [x, y] = camera.toScreen(this.atlas.x[p]!, this.atlas.y[p]!);
    if (x < -60 || y < -20 || x > camera.width + 60 || y > camera.height + 20) return false;
    const c = this.context;
    const text = this.atlas.names[p]!;
    c.font = strong ? `600 15px ${FONT}` : `500 13px ${FONT}`;
    const key = `${strong}${text}`;
    let width = this.widths.get(key);
    if (width === undefined) this.widths.set(key, (width = c.measureText(text).width));
    const spots = strong ? this.around(width, 21, 24) : this.around(width, 8, 9);
    for (const [i, [dx, dy]] of spots.entries()) {
      const extra = sign ? 22 : 0;
      const isLeft = dx < -width;
      const box: [number, number, number, number] = [
        x + dx - 3 - (isLeft ? extra : 0), y + dy - 12, x + dx + width + 3 + (isLeft ? 0 : extra), y + dy + 4,
      ];
      const free = !taken.some((t) => t[0] < box[2] && t[2] > box[0] && t[1] < box[3] && t[3] > box[1]);
      // A strong name is always drawn, if need be over something else in the last spot.
      if (!free && !(strong && i === spots.length - 1)) continue;
      taken.push(box);
      if (strong) {
        c.fillStyle = TRACK;
        // The sign goes to the outer end, away from the dot.
        c.fillRect(box[0] - 2, box[1] - 2, box[2] - box[0] + 4, 20);
        if (sign) this.stopSign(isLeft ? x + dx - 15 : x + dx + width + 14, y + dy - 4, sign === "shut");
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
    if (x.kind === "place") {
      const [px, py] = camera.toScreen(this.atlas.x[x.id]!, this.atlas.y[x.id]!);
      // A ring, so the trains waiting inside stay visible; the stop sign sits on the name plate.
      for (const [width, color] of [[7, TRACK], [4, active ? LAMP_RED : INK]] as const) {
        this.polygon(px, py, 12);
        c.lineWidth = width;
        c.strokeStyle = color;
        c.stroke();
      }
      taken.push([px - 15, py - 15, px + 15, py + 15]);
    } else {
      this.section(camera, x.id);
      c.lineWidth = 10;
      c.strokeStyle = TRACK;
      c.stroke();
      c.lineWidth = 6;
      c.strokeStyle = active ? LAMP_RED : INK;
      c.setLineDash([8, 5]);
      c.stroke();
      c.setLineDash([]);
    }
  }

  /** Circle from straight pieces: Mesa on WSL drops `arc` paths of an accelerated canvas. */
  private polygon(x: number, y: number, radius: number): void {
    const c = this.context;
    c.beginPath();
    for (let i = 0; i < 40; i++) c.lineTo(x + radius * Math.cos((i * Math.PI) / 20), y + radius * Math.sin((i * Math.PI) / 20));
    c.closePath();
  }

  private stopSign(x: number, y: number, active: boolean): void {
    const c = this.context;
    this.polygon(x, y, 9);
    c.fillStyle = active ? LAMP_RED : INK;
    c.fill();
    c.fillStyle = active ? TRACK : LAMP_RED;
    c.fillRect(x - 5.5, y - 2, 11, 4);
  }

  private section(camera: Camera, id: number): void {
    const { shapeFirst, shapeX, shapeY } = this.atlas;
    this.context.beginPath();
    for (let i = shapeFirst[id]!; i < shapeFirst[id + 1]!; i++) this.context.lineTo(...camera.toScreen(shapeX[i]!, shapeY[i]!));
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
