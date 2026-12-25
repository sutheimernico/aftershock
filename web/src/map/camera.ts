/** Map camera: centre in map metres, scale in CSS pixels per metre. */

export interface Insets {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

export interface Box {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

const MAX_SCALE = 0.08;
const FLIGHT_MS = 520;

export class Camera {
  x = 0;
  y = 0;
  scale = 0.001;
  minScale = 0.0004;
  width = 1;
  height = 1;
  insets: Insets = { left: 0, right: 0, top: 0, bottom: 0 };
  private flight: { from: [number, number, number]; to: [number, number, number]; start: number } | null = null;

  /** Middle of the part of the screen no panel covers. */
  private get focusX(): number {
    return (this.insets.left + this.width - this.insets.right) / 2;
  }
  private get focusY(): number {
    return (this.insets.top + this.height - this.insets.bottom) / 2;
  }

  toScreen(x: number, y: number): [number, number] {
    return [this.focusX + (x - this.x) * this.scale, this.focusY - (y - this.y) * this.scale];
  }

  toMap(px: number, py: number): [number, number] {
    return [this.x + (px - this.focusX) / this.scale, this.y - (py - this.focusY) / this.scale];
  }

  frame(box: Box): [number, number, number] {
    const w = Math.max(80, this.width - this.insets.left - this.insets.right);
    const h = Math.max(80, this.height - this.insets.top - this.insets.bottom);
    const scale = Math.min(w / (box.x1 - box.x0), h / (box.y1 - box.y0));
    return [(box.x0 + box.x1) / 2, (box.y0 + box.y1) / 2, Math.min(MAX_SCALE, scale)];
  }

  jump([x, y, scale]: [number, number, number]): void {
    this.flight = null;
    [this.x, this.y, this.scale] = [x, y, scale];
  }

  fly(to: [number, number, number], now: number, animate: boolean): void {
    if (!animate) return this.jump(to);
    this.flight = { from: [this.x, this.y, this.scale], to, start: now };
  }

  pan(dx: number, dy: number): void {
    this.flight = null;
    this.x -= dx / this.scale;
    this.y += dy / this.scale;
  }

  zoom(factor: number, px: number, py: number): void {
    this.flight = null;
    const [mx, my] = this.toMap(px, py);
    this.scale = Math.min(MAX_SCALE, Math.max(this.minScale, this.scale * factor));
    this.x = mx - (px - this.focusX) / this.scale;
    this.y = my + (py - this.focusY) / this.scale;
  }

  /** Advance a running flight. Returns whether the view moved. */
  step(now: number): boolean {
    if (!this.flight) return false;
    const { from, to, start } = this.flight;
    const t = Math.min(1, (now - start) / FLIGHT_MS);
    const e = 1 - (1 - t) ** 3;
    this.scale = from[2] * (to[2] / from[2]) ** e;
    // Move the centre so that the target glides straight across the screen while zooming.
    // Almost equal scales would divide zero by zero.
    const w = Math.abs(to[2] / from[2] - 1) < 1e-6 ? e : (1 / from[2] - 1 / this.scale) / (1 / from[2] - 1 / to[2]);
    this.x = from[0] + (to[0] - from[0]) * w;
    this.y = from[1] + (to[1] - from[1]) * w;
    if (t === 1) this.flight = null;
    return true;
  }
}
