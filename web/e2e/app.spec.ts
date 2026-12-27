import { expect, test, type Page } from "@playwright/test";

const patience = Number(process.env.E2E_PATIENCE ?? 1);

/** `?probe` exposes the map for assertions on what is really drawn. */
interface Probe {
  aftershock: {
    view: {
      camera: { x: number; y: number; scale: number; toScreen(x: number, y: number): [number, number] };
      traffic: {
        count: number; instances: Float32Array; drawn: Uint32Array;
        nodes(run: number): [number, number]; isAlive(n: number): boolean; kindOf(n: number): number;
        baseTime(n: number): number; plannedTime(n: number): number;
      };
      scene: { train: number };
    };
    clock: { minute: number; speed: number; seek(m: number): void; playing: boolean };
    world: { atlas: { names: string[]; x: Int32Array; y: Int32Array } };
  };
}

async function open(page: Page) {
  const problems: string[] = [];
  page.on("pageerror", (e) => problems.push(e.message));
  page.on("console", (m) => m.type() === "error" && problems.push(m.text()));
  await page.goto("/?probe");
  await expect(page.locator('.numbers[data-draws="200"]')).toBeVisible({ timeout: 60_000 * patience });
  return problems;
}

const minute = (page: Page) => page.evaluate(() => (window as unknown as Probe).aftershock.clock.minute);
const camera = (page: Page) =>
  page.evaluate(() => {
    const { x, y, scale } = (window as unknown as Probe).aftershock.view.camera;
    return { x, y, scale };
  });
/** Trains drawn with at least three minutes of extra delay. */
const lateLamps = (page: Page) =>
  page.evaluate(() => {
    const { count, instances } = (window as unknown as Probe).aftershock.view.traffic;
    let late = 0;
    for (let i = 0; i < count; i++) if (instances[i * 6 + 3]! >= 3) late++;
    return late;
  });
const seek = (page: Page, to: number) =>
  page.evaluate((m) => (window as unknown as Probe).aftershock.clock.seek(m), to);
const firstNumber = async (page: Page) => (await page.locator(".numbers dd").first().textContent())!;

test("the example shows a wave: no late lamps before the closure, many after", async ({ page }) => {
  const problems = await open(page);
  await seek(page, 470);
  await expect.poll(() => lateLamps(page)).toBe(0);
  // Trains turn yellow while they are held, not only when the station opens again.
  await seek(page, 500);
  await expect.poll(() => lateLamps(page)).toBeGreaterThan(2);
  await seek(page, 515);
  await expect.poll(() => lateLamps(page)).toBeGreaterThan(5);
  expect(problems).toEqual([]);
});

test("play moves the clock and the trains, pause stops both", async ({ page }) => {
  await open(page);
  const before = await minute(page);
  await page.getByRole("button", { name: "Abspielen" }).click();
  await expect.poll(() => minute(page)).toBeGreaterThan(before + 2);
  await page.getByRole("button", { name: "Anhalten" }).click();
  const stopped = await minute(page);
  await page.waitForTimeout(500);
  expect(await minute(page)).toBe(stopped);
});

test("a longer closure hits more trains, another station gives other trains", async ({ page }) => {
  await open(page);
  const hits = () => page.locator(".rows li button b").allTextContents();
  const short = parseInt(await firstNumber(page), 10);
  await page.getByRole("button", { name: "2 h", exact: true }).click();
  await expect(page.locator('.numbers[data-draws="200"]')).toBeVisible({ timeout: 60_000 * patience });
  expect(parseInt(await firstNumber(page), 10)).toBeGreaterThan(short);

  const before = await hits();
  await page.getByRole("combobox", { name: "Hier geht nichts mehr" }).fill("goett");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("combobox", { name: "Hier geht nichts mehr" })).toHaveValue("Göttingen");
  await expect.poll(hits).not.toEqual(before);
});

test("the real day hides the closure and brings it back unchanged", async ({ page }) => {
  await open(page);
  await seek(page, 515);
  await expect.poll(() => lateLamps(page)).toBeGreaterThan(5);
  const wave = await lateLamps(page);
  await page.getByRole("button", { name: "Echter Tag" }).click();
  await expect.poll(() => lateLamps(page)).toBe(0);
  await expect(page.locator(".numbers")).toHaveCount(0);
  await page.getByRole("button", { name: "Mit Sperrung" }).click();
  await expect.poll(() => lateLamps(page)).toBe(wave);
});

/** Regression: without a graphics card the page stopped producing frames a second after this click. */
test("clicking a train flies there, explains it and keeps drawing", async ({ page }) => {
  await open(page);
  const before = await camera(page);
  await page.locator(".rows li button").nth(2).click();
  const card = page.locator(".card.train");
  await expect(card.getByRole("heading", { name: /Backtrack/ })).toBeVisible();
  await expect(card.locator(".chain li").last()).toContainText("Sperrung Hannover Hbf");
  await page.waitForTimeout(2500);
  expect((await camera(page)).scale).not.toBe(before.scale);
  const frames = await page.evaluate(
    () =>
      new Promise<number>((resolve) => {
        let n = 0;
        const count = () => {
          n++;
          requestAnimationFrame(count);
        };
        requestAnimationFrame(count);
        setTimeout(() => resolve(n), 1500);
      }),
  );
  expect(frames).toBeGreaterThan(5);
});

/** Regression: after the switch the card mixed the delay with the closure and the reasons of the real day. */
test("the train card follows the switch to the real day", async ({ page }) => {
  await open(page);
  await page.locator(".rows li button").first().click();
  await page.getByRole("button", { name: "Echter Tag" }).click();
  const worst = await page.evaluate(() => {
    const { traffic, scene } = (window as unknown as Probe).aftershock.view;
    const [first, end] = traffic.nodes(scene.train);
    let most = 0;
    for (let n = first; n < end; n++) {
      if (traffic.isAlive(n) && traffic.kindOf(n) !== 2) most = Math.max(most, traffic.baseTime(n) - traffic.plannedTime(n));
    }
    return Math.round(most);
  });
  const late = page.locator(".card.train .late");
  if (worst < 1) await expect(late).toContainText(/pünktlich/i);
  else await expect(late).toContainText(`+${worst} min zu spät`);
});

test("the chain leads back to another train, step by step", async ({ page }) => {
  await open(page);
  await page.getByRole("tab", { name: "Wo es überspringt" }).click();
  await page.locator(".jumps li button").first().click();
  const card = page.locator(".card.train");
  // By number, not by name: an S2 often turns into the next S2.
  const chosen = () => page.evaluate(() => (window as unknown as Probe).aftershock.view.scene.train);
  await expect(card).toBeVisible();
  const before = await chosen();
  await card.locator(".chain .link").first().click();
  await expect.poll(chosen).not.toBe(before);
});

test("tapping a station opens its card, and the line can be shown and moved", async ({ page }) => {
  await open(page);
  const at = await page.evaluate(() => {
    const { world, view } = (window as unknown as Probe).aftershock;
    const p = world.atlas.names.indexOf("Nürnberg Hbf");
    return view.camera.toScreen(world.atlas.x[p]!, world.atlas.y[p]!);
  });
  await page.mouse.click(at[0], at[1]);
  const card = page.locator(".card.pick");
  await expect(card).toBeVisible();
  await card.getByRole("button", { name: "Bildfahrplan" }).click();
  const chart = page.locator(".diagram canvas");
  await expect(chart).toBeVisible();
  const label = await chart.getAttribute("aria-label");
  expect(parseInt(label!, 10)).toBeGreaterThan(20);
  await chart.press("ArrowRight");
  await expect(chart).not.toHaveAttribute("aria-label", label!);
  await page.keyboard.press("Escape");
  await expect(chart).toHaveCount(0);
});

test("Track Record shows measured errors, also where a simple method wins", async ({ page }) => {
  await open(page);
  await page.getByRole("button", { name: "Wie gut stimmt das?" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.locator("tbody tr").first()).toBeVisible();
  await expect(dialog).toContainText("Testtage");
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
});

test("a station search without a match says so", async ({ page }) => {
  await open(page);
  await page.getByRole("combobox", { name: "Hier geht nichts mehr" }).fill("xyzxyz");
  await expect(page.getByText("Kein Bahnhof mit diesem Namen")).toBeVisible();
});

test("broken data gives a readable error", async ({ page }) => {
  await page.route("**/data/map.bin.gz", (route) => route.fulfill({ status: 500 }));
  await page.goto("/");
  await expect(page.getByRole("alert")).toContainText("konnten nicht geladen werden");
  await expect(page.getByRole("button", { name: "Nochmal versuchen" })).toBeVisible();
});

test("on a phone nothing overflows and the sheet opens", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await open(page);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  const desk = page.locator(".desk");
  const closed = (await desk.boundingBox())!.height;
  await page.getByRole("button", { name: "Mehr zeigen" }).click();
  await expect.poll(async () => (await desk.boundingBox())!.height).toBeGreaterThan(closed + 100);
});

test("another day brings other trains", async ({ page }) => {
  await open(page);
  const size = () => page.evaluate(() => (window as unknown as Probe).aftershock.view.traffic.drawn.length);
  const before = await size();
  await page.getByRole("combobox", { name: "Tag", exact: true }).selectOption("2026-09-20");
  await expect.poll(size, { timeout: 30_000 * patience }).not.toBe(before);
  await expect(page.locator('.numbers[data-draws="200"]')).toBeVisible({ timeout: 60_000 * patience });
});

test("with reduced motion the map jumps instead of flying", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await open(page);
  const before = await camera(page);
  await page.locator(".rows li button").first().click();
  await expect(page.locator(".card.train")).toBeVisible();
  const first = await camera(page);
  expect(first.scale).not.toBe(before.scale);
  await page.waitForTimeout(700);
  expect(await camera(page)).toEqual(first);
});

test("on a phone all three results show without scrolling, and the speed can be changed", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await open(page);
  const bar = (await page.locator(".timeline").boundingBox())!;
  for (const value of await page.locator(".numbers dd").all()) {
    const box = (await value.boundingBox())!;
    expect(box.y + box.height).toBeLessThanOrEqual(bar.y);
    expect(box.x + box.width).toBeLessThanOrEqual(390);
  }
  const speed = () => page.evaluate(() => (window as unknown as Probe).aftershock.clock.speed);
  const before = await speed();
  await page.getByRole("button", { name: /^Tempo Normal/ }).click();
  expect(await speed()).toBeGreaterThan(before);
  await expect(page.getByRole("button", { name: /^Tempo Schnell/ })).toBeVisible();
});
