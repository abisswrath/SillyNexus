import { defineConfig } from '@playwright/test';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

// Ports are configurable so separate worktrees can run the suite at the same time.
const port = process.env.SN_TEST_PORT ?? '5193';

export default defineConfig({
  testDir: join('tests', 'browser'),
  testMatch: '**/*.pw.ts',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: 'list',
  timeout: 60_000,
  outputDir: process.env.SILLYNEXUS_TEST_OUTPUT ?? join(tmpdir(), `sillynexus-browser-results-${process.pid}`),
  use: {
    baseURL: `http://127.0.0.1:${port}`,
    // SN_BROWSER_CHANNEL=chrome runs the suite where Microsoft Edge is not installed.
    channel: process.env.SN_BROWSER_CHANNEL ?? 'msedge',
    screenshot: 'only-on-failure',
    trace: 'retain-on-failure',
  },
  webServer: {
    command: `node "${join('tests', 'browser', 'server.ts')}"`,
    url: `http://127.0.0.1:${port}/api/health`,
    reuseExistingServer: false,
    timeout: 30_000,
  },
});
