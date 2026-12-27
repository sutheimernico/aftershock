import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

export default defineConfig({
  base: process.env.BASE_PATH ?? "/", // GitHub Pages serves the site below /aftershock/
  plugins: [react()],
  worker: { format: "es" },
  build: { target: "es2023" },
  test: { include: ["src/**/*.test.{ts,tsx}"] },
});
