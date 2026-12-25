import { defineConfig } from "@playwright/test";

// Software rendering by default, so the tests run anywhere. E2E_GPU=1 uses the graphics card (WSL needs a visible window for
// that), E2E_PATIENCE=3 triples the timeouts on a busy or throttled machine.
const gpu = Boolean(process.env.E2E_GPU);
const patience = Number(process.env.E2E_PATIENCE ?? 1);

export default defineConfig({
  testDir: "e2e",
  // One browser at a time: the software renderer needs the whole machine.
  workers: 1,
  timeout: 90_000 * patience,
  expect: { timeout: 5_000 * patience },
  use: {
    baseURL: "http://127.0.0.1:5321",
    viewport: { width: 1440, height: 900 },
    launchOptions: gpu
      ? { headless: false, args: ["--use-angle=gl", "--ignore-gpu-blocklist"], env: { ...process.env, GALLIUM_DRIVER: "d3d12" } as Record<string, string> }
      : { args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] },
  },
  webServer: {
    command: "npx vite preview --port 5321 --strictPort --host 127.0.0.1",
    url: "http://127.0.0.1:5321",
  },
});
