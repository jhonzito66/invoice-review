import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: 'e2e',
  globalSetup: './e2e/database.ts',
  // Each test starts the app again on an empty database, so only one can run at a time.
  workers: 1,
  forbidOnly: !!process.env.CI,
  reporter: process.env.CI ? [['github'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL: `http://127.0.0.1:${process.env.E2E_PORT || 3100}`,
    channel: process.env.E2E_CHANNEL || 'chromium', // The full browser, as people use it. "chrome" is the installed Google Chrome.
    trace: 'retain-on-failure',
  },
})
