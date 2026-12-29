import { defineConfig, devices } from '@playwright/test';
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { availableParallelism, homedir, tmpdir } from 'node:os';
import { mine, portsOf } from './tests/browser/ports.ts';

// One server per worker, so set the number here and not with --workers.
const workers = Number(process.env.SN_BROWSER_WORKERS) || Math.min(8, availableParallelism());

/** A Chromium without a window finishes about a fifth sooner than Edge. To have it: npx playwright install --only-shell chromium */
const browsers = process.env.PLAYWRIGHT_BROWSERS_PATH ?? join(process.env.LOCALAPPDATA ?? join(homedir(), process.platform === 'darwin' ? 'Library/Caches' : '.cache'), 'ms-playwright');
const installed = (browser: string) => existsSync(browsers) && readdirSync(browsers).some((name) => name.startsWith(browser));
const windowless = installed('chromium_headless_shell-');

/** Runs in Safari's engine, and only where it is installed: npx playwright install webkit */
const safari = /safari\.pw\.ts$/;

/** These wait for real timers, such as the automatic sync. Started first, nothing is left waiting for them at the end. */
const slow = /(vault-sync|vault-media|playthroughs|openrouter-providers)\.pw\.ts$/;

export default defineConfig({
  testDir: join('tests', 'browser'),
  projects: [
    { name: 'first', testMatch: slow },
    { name: 'then', testMatch: '**/*.pw.ts', testIgnore: [slow, safari] },
    ...(installed('webkit-') ? [{ name: 'safari', testMatch: safari, use: { ...devices['iPhone 15'], channel: undefined } }] : []),
  ],
  fullyParallel: true,
  workers,
  retries: 0,
  reporter: 'list',
  timeout: 60_000,
  outputDir: process.env.SILLYNEXUS_TEST_OUTPUT ?? join(tmpdir(), `sillynexus-browser-results-${process.pid}`),
  use: {
    baseURL: `http://127.0.0.1:${mine.SN_TEST_PORT}`,
    // SN_BROWSER_CHANNEL picks another one, such as chrome where Microsoft Edge is not installed.
    channel: process.env.SN_BROWSER_CHANNEL ?? (windowless ? 'chromium-headless-shell' : 'msedge'),
    screenshot: 'only-on-failure',
    // Recording every test slows them all down. To look into a failure: npx playwright test --last-failed --trace on
    trace: 'off',
  },
  webServer: Array.from({ length: workers }, (_, i) => ({
    command: `node "${join('tests', 'browser', 'server.ts')}"`,
    env: portsOf(i),
    url: `http://127.0.0.1:${portsOf(i).SN_TEST_PORT}/api/health`,
    reuseExistingServer: false,
    timeout: 30_000,
  })),
});
