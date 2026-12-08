import { defineConfig } from '@playwright/test';

// Runs against a server you start yourself: npm run build && npx next start -p 3100
export default defineConfig({
  testDir: './e2e',
  workers: 1,
  timeout: 60_000,
  use: {
    baseURL: process.env.E2E_BASE_URL ?? 'http://localhost:3100',
    channel: process.env.E2E_CHANNEL ?? 'msedge', // installed browser; no download needed
    screenshot: 'only-on-failure',
  },
  outputDir: './e2e/.results',
});
