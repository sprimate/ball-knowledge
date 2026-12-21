import { defineConfig } from "@playwright/test";
import { selectDevices } from "./lib/devices";

const devices = selectDevices();

export default defineConfig({
  testDir: "./tests",
  // A full run is 5+ simulated seasons of 82 games plus ~40 audited screenshots.
  timeout: Number(process.env.TEST_TIMEOUT_MIN || 45) * 60_000,
  fullyParallel: true,
  workers: Number(process.env.WORKERS || 3),
  retries: 0,
  reporter: [["list"]],
  outputDir: process.env.PW_RESULTS_DIR || "test-results",
  use: {
    baseURL: process.env.BASE_URL || "http://127.0.0.1:4173/",
    actionTimeout: 20_000,
    navigationTimeout: 120_000,
    trace: "off",
    video: "off",
    screenshot: "off",
  },
  projects: devices.map((d) => ({
    name: d.id,
    use: { ...d.use, browserName: d.browserName },
    metadata: { label: d.label, klass: d.klass, browserName: d.browserName },
  })),
});
