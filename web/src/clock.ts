/** Time of day shown on the map. Lives outside React: it changes every frame. */
export const DAY_START = 3 * 60;
export const DAY_END = 27 * 60;
/** Minutes of the day per second. */
export const SPEEDS = [1, 3, 10] as const;

export class Clock {
  minute: number;
  playing = false;
  speed: number = SPEEDS[1];
  private last = 0;
  private readonly listeners = new Set<() => void>();

  constructor(minute: number) {
    this.minute = minute;
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  private emit(): void {
    for (const listener of this.listeners) listener();
  }

  tick(now: number): number {
    if (this.playing) {
      // A hidden tab pauses frames; do not jump ahead when it returns.
      const passed = this.last > 0 ? Math.min(100, now - this.last) : 0;
      if (passed > 0) {
        this.minute = Math.min(DAY_END, this.minute + (passed / 1000) * this.speed);
        if (this.minute >= DAY_END) this.playing = false;
        this.emit();
      }
      this.last = now;
    }
    return this.minute;
  }

  seek(minute: number): void {
    this.minute = Math.min(DAY_END, Math.max(DAY_START, minute));
    this.emit();
  }

  play(on: boolean): void {
    if (on && this.minute >= DAY_END) this.minute = DAY_START;
    this.playing = on;
    this.last = 0;
    this.emit();
  }

  setSpeed(speed: number): void {
    this.speed = speed;
    this.emit();
  }
}
