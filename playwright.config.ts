import { defineConfig, devices } from '@playwright/test';

const launchOptions = process.env.CHROME ? { executablePath: process.env.CHROME } : {};
const chrome = { ...devices['Desktop Chrome'], launchOptions };

/** "server" is the full app. "static" is the build GitHub Pages would serve with no server configured. */
export default defineConfig({
  testDir: 'e2e',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  workers: 2,
  reporter: process.env.CI ? [['github'], ['html', { open: 'never' }]] : 'list',
  use: { trace: 'retain-on-failure' },
  projects: [
    { name: 'server', grepInvert: /@static/, use: { ...chrome, baseURL: 'http://localhost:8092' } },
    { name: 'phone', grep: /@phone/, use: { ...devices['Pixel 7'], launchOptions, baseURL: 'http://localhost:8092' } },
    { name: 'static', grep: /@static/, use: { ...chrome, baseURL: 'http://localhost:4174' } },
  ],
  webServer: [
    { command: 'node server/dist/main.js', url: 'http://localhost:8092/healthz', env: { PORT: '8092', STATIC_DIR: 'web/dist' } },
    {
      command: 'npx vite build --outDir dist-static && npx vite preview --outDir dist-static --port 4174 --strictPort',
      cwd: 'web',
      url: 'http://localhost:4174',
      env: { VITE_SERVER_URL: 'none' },
    },
  ],
});
