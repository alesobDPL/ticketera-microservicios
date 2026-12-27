import { defineConfig } from '@playwright/test';

const visualUrl = 'http://127.0.0.1:3100';
const visualSelected = process.argv.some(
  (arg, index, args) => arg === '--project=visual' || (arg === '--project' && args[index + 1] === 'visual'),
);

export default defineConfig({
  testDir: './e2e',
  outputDir: './.next/playwright',
  snapshotPathTemplate: '{testDir}/visual/__screenshots__/{arg}{ext}',
  projects: [
    {
      name: 'visual',
      testMatch: '**/*.visual.ts',
      use: { browserName: 'chromium', baseURL: visualUrl },
    },
    {
      name: 'e2e',
      testMatch: '**/*.e2e.ts',
      use: { browserName: 'chromium', baseURL: 'http://localhost:3000' },
    },
    {
      name: 'video',
      testMatch: '**/*.video.ts',
      use: { browserName: 'chromium', baseURL: 'http://localhost:3000', viewport: { width: 1280, height: 800 } },
    },
  ],
  webServer: visualSelected
    ? {
        command: 'node node_modules/next/dist/bin/next start --hostname 127.0.0.1 --port 3100',
        url: visualUrl,
        reuseExistingServer: false,
      }
    : undefined,
});
