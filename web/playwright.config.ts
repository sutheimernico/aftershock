import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "e2e",
  // One browser at a time: the software renderer needs the whole machine.
  workers: 1,
  timeout: 90_000,
  use: {
    baseURL: "http://127.0.0.1:5321",
    viewport: { width: 1440, height: 900 },
    launchOptions: { args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] },
  },
  webServer: {
    command: "npx vite preview --port 5321 --strictPort --host 127.0.0.1",
    url: "http://127.0.0.1:5321",
  },
});
