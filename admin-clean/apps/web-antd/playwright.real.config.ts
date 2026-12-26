/**
 * 真链路 E2E 配置：/api/* 与 /rest/v1/* 打本地栈（Postgres + PostgREST + Storage + Auth 替身 + Hono API），
 * 只有 /auth/v1/* 由本地网关的 Auth 替身应答。与 playwright.config.ts 的契约桩用例分开跑。
 *
 * 用法（先起本地栈）：
 *   cd udone && node scripts/db/e2e-stack.mjs
 * 然后：
 *   cd admin-clean/apps/web-antd && E2E_API_PROXY_TARGET=http://127.0.0.1:55435 pnpm exec playwright test --config playwright.real.config.ts
 */
import process from 'node:process';

import { defineConfig, devices } from '@playwright/test';

process.env.NO_PROXY ??= 'localhost,127.0.0.1,::1';
process.env.no_proxy ??= 'localhost,127.0.0.1,::1';

const CI = Boolean(process.env.CI);
const PORT = Number(process.env.E2E_PORT ?? 5331);
const BASE_URL = `http://127.0.0.1:${PORT}`;
const API_PROXY_TARGET = process.env.E2E_API_PROXY_TARGET ?? 'http://127.0.0.1:55435/api';

export default defineConfig({
  testDir: './e2e-real',
  testMatch: '**/*.e2e.ts',
  fullyParallel: false,
  workers: 1,
  forbidOnly: CI,
  retries: 0,
  // Windows 上 Vite dev 首次冷启动要转换几千个模块（整页首开可能 30s+），
  // 真链路用例的等待时间放宽，避免偶发超时；单条用例的断言不受影响。
  timeout: 240_000,
  expect: { timeout: 30_000 },
  reporter: [['list']],
  use: {
    baseURL: BASE_URL,
    locale: 'zh-CN',
    timezoneId: 'Asia/Shanghai',
    actionTimeout: 60_000,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    video: 'off',
  },
  projects: [
    {
      name: 'chromium',
      use: {
        ...devices['Desktop Chrome'],
        channel: process.env.PLAYWRIGHT_CHANNEL ?? undefined,
      },
    },
  ],
  // e2e-stack.mjs 自己拉起并回收 Vite（E2E_REAL_EXTERNAL_SERVER=1），避免 Windows 上
  // Playwright 用 taskkill 停 webServer 后等不到 close 事件而挂住；手动跑时仍由 Playwright 起 Vite。
  webServer:
    process.env.E2E_REAL_EXTERNAL_SERVER === '1'
      ? undefined
      : [
          {
            command: `node ../../node_modules/vite/bin/vite.js --mode development --port ${PORT} --strictPort`,
            url: BASE_URL,
            reuseExistingServer: !CI,
            timeout: 180_000,
            stdout: 'pipe',
            stderr: 'pipe',
            env: {
              VITE_SUPABASE_URL: 'http://127.0.0.1:55433',
              VITE_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_local',
              VITE_API_BASE_URL: '',
              VITE_API_PROXY_TARGET: API_PROXY_TARGET,
            },
          },
        ],
});
