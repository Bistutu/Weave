import { defineConfig } from '@playwright/test'
import type { ReporterDescription } from '@playwright/test'

const reporter: ReporterDescription[] = [['list'], ['html', { open: 'never' }]]
const journal = process.env.PARALLEL_QA_JOURNAL
if (journal) reporter.push(['./tools/qa-playwright-reporter.ts', { directory: journal }])

export default defineConfig({
  testDir: 'tests',
  testMatch: '**/*.spec.ts',
  timeout: 35_000,
  expect: { timeout: 6_000 },
  fullyParallel: false,
  workers: 1,
  reporter,
  outputDir: process.env.PARALLEL_TEST_OUTPUT ?? 'test-results',
  snapshotPathTemplate: '{testDir}/baselines/{platform}/{arg}{ext}',
  use: {
    browserName: 'chromium',
    channel: process.env.PARALLEL_BROWSER === 'msedge' ? 'msedge' : undefined,
    viewport: { width: 1536, height: 942 },
    deviceScaleFactor: 1,
    locale: 'zh-CN',
    timezoneId: 'Asia/Shanghai',
    colorScheme: 'light',
    reducedMotion: 'reduce',
    screenshot: 'only-on-failure',
    trace: 'retain-on-failure',
    headless: true,
  },
})
