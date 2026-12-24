// SPDX-License-Identifier: MIT

/**
 * The browser job. CI had seven jobs and none of them opened a browser, so every claim
 * about the Web Worker, the Blob runner and "the file never leaves your tab" rested on
 * a unit test with a fake worker. These specs are the only thing that proves any of it.
 *
 * One static server over the repository serves all three trees the specs need: the built
 * playground, the built engine and the elkjs bundle in `node_modules`. Build both first:
 *
 *   pnpm -r build
 *   node node_modules/vite/bin/vite.js build --config playground/vite.config.ts
 *   pnpm exec playwright test --config playground/playwright.config.ts
 */
import { defineConfig, devices } from '@playwright/test';

const PORT = 4178;
const BASE_URL = `http://127.0.0.1:${String(PORT)}`;

export default defineConfig({
  testDir: './tests',
  fullyParallel: true,
  forbidOnly: process.env['CI'] !== undefined,
  retries: process.env['CI'] !== undefined ? 1 : 0,
  reporter: process.env['CI'] !== undefined ? [['github'], ['list']] : [['list']],
  // elkjs is 1.4 MB of GWT and boots inside a worker; the default 5 s is tight on a cold CI runner.
  timeout: 60_000,
  expect: { timeout: 20_000 },
  use: { baseURL: BASE_URL, trace: 'retain-on-failure' },
  projects: [{ name: 'chromium', use: devices['Desktop Chrome'] }],
  webServer: {
    command: `node ${new URL('./tests/static-server.mjs', import.meta.url).pathname}`,
    url: `${BASE_URL}/playground/dist/index.html`,
    reuseExistingServer: process.env['CI'] === undefined,
    stdout: 'ignore',
    stderr: 'pipe',
  },
});
