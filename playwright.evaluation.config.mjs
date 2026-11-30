import { defineConfig, devices } from "@playwright/test";

const baseURL = process.env.EVALUATION_HTTP_URL;
if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(baseURL ?? "")) {
  throw new Error("Inicia Playwright mediante npm run test:evaluation:e2e.");
}

export default defineConfig({
  testDir: "./tests/e2e",
  testMatch: "evaluation.spec.js",
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  outputDir: "tmp/evaluation-revision-2/artifacts",
  reporter: [
    ["list"],
    ["json", { outputFile: process.env.EVALUATION_E2E_REPORT ?? "tmp/evaluation-revision-2/e2e-results.json" }],
  ],
  use: {
    ...devices["Desktop Chrome"],
    baseURL,
    headless: true,
    serviceWorkers: "block",
    timezoneId: "America/Santiago",
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  projects: [{ name: "evaluacion-chromium" }],
  // El runner administra PostgreSQL y Next.js también en Windows, donde
  // Playwright webServer no admite cierre mediante SIGTERM/SIGINT.
});
