import { defineConfig } from "@playwright/test";

const port = process.env.PLAYWRIGHT_PORT ?? "4173";
const baseURL = `http://127.0.0.1:${port}`;

export default defineConfig({
  testDir: "./e2e",
  fullyParallel: true,
  workers: 2,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 2 : 0,
  reporter: process.env.CI ? "github" : "list",
  use: {
    baseURL,
    browserName: "chromium",
    trace: process.env.PLAYWRIGHT_TRACE === "on" ? "on" : "retain-on-failure",
  },
  webServer: {
    command: `pnpm exec tsc -b && pnpm exec vite build --mode e2e --outDir .tmp/e2e/dist && pnpm exec vite preview --outDir .tmp/e2e/dist --host 127.0.0.1 --port ${port} --strictPort`,
    url: baseURL,
    reuseExistingServer: false,
    timeout: 180_000,
  },
});
