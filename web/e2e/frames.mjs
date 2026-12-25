/* global process, document, window, URL, console */
// Frame times of the built app on the real graphics card -> results/frames.json
// Usage: npm run build && npx vite preview --port 5321 & node e2e/frames.mjs
import { execSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { chromium } from "@playwright/test";

const browser = await chromium.launch({
  headless: false, // WSL gives a page the graphics card only in a visible window
  args: ["--use-angle=gl", "--ignore-gpu-blocklist"],
  env: { ...process.env, GALLIUM_DRIVER: "d3d12", MESA_D3D12_DEFAULT_ADAPTER_NAME: "Intel" },
});
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
await page.goto("http://127.0.0.1:5321/?probe", { timeout: 120_000 });
await page.waitForFunction(() => document.querySelector(".numbers")?.dataset.draws === "200", null, { timeout: 120_000 });

const renderer = await page.evaluate(() => {
  const gl = document.createElement("canvas").getContext("webgl2");
  return gl.getParameter(gl.getExtension("WEBGL_debug_renderer_info").UNMASKED_RENDERER_WEBGL);
});
async function measure(name, prepare) {
  await prepare();
  await page.waitForTimeout(1000);
  await page.evaluate(() => {
    const { view, clock } = window.aftershock;
    view.frameTimes.length = view.workTimes.length = 0;
    clock.play(true);
  });
  await page.waitForTimeout(8000);
  return page.evaluate((name) => {
    const { view, clock } = window.aftershock;
    clock.play(false);
    const at = (list, q) => Number([...list].sort((a, b) => a - b)[Math.floor(q * (list.length - 1))].toFixed(1));
    return {
      name, trains: view.traffic.count, frames: view.frameTimes.length,
      frame_ms: { median: at(view.frameTimes, 0.5), p95: at(view.frameTimes, 0.95) },
      script_ms: { median: at(view.workTimes, 0.5), p95: at(view.workTimes, 0.95) },
    };
  }, name);
}
const seek = (minute) => page.evaluate((m) => window.aftershock.clock.seek(m), minute);
const runs = [
  await measure("Germany, real day, evening peak", async () => {
    await page.getByRole("button", { name: "Echter Tag" }).click();
    await seek(17 * 60);
  }),
  await measure("Germany, closure of Hannover Hbf", async () => {
    await page.getByRole("button", { name: "Mit Sperrung" }).click();
    await seek(8 * 60 + 20);
  }),
  await measure("one train and its line", async () => {
    await page.locator(".rows li button").first().click();
    await seek(8 * 60 + 20);
  }),
];
await browser.close();
const out = {
  measured: new Date().toISOString().slice(0, 16), viewport: "1440x900", renderer,
  load_average: Number(readFileSync("/proc/loadavg", "utf8").split(" ")[0]),
  threads: Number(execSync("nproc")),
  runs,
};
writeFileSync(new URL("../../results/frames.json", import.meta.url), `${JSON.stringify(out, null, 1)}\n`);
console.log(JSON.stringify(out, null, 1));
