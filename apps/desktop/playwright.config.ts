import { defineConfig } from '@playwright/test';

// CHB-050: the Mac app end to end (Playwright's Electron support). Run from the repository root with
// `pnpm test:desktop` (builds the studio and the app shell first). The app runs hidden (CHROMOBENCH_HIDDEN=1): no
// window takes the focus of whoever sits at the Mac. No web servers: the app serves the built studio itself.
export default defineConfig({
  testDir: './test/electron',
  testMatch: ['**/*.spec.ts'],
  timeout: 120_000,
  workers: 1,
  reporter: [['list']],
});
