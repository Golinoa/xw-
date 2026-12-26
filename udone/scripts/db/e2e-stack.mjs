// 真链路 E2E 栈：Postgres → 迁移重放 → 夹具 → PostgREST + Storage + Auth 替身（网关）→ 本地 API（Hono）
// → Vite（admin-clean dev）→ Playwright（admin-clean 真链路配置）。
// 与 http() 一样，网关活在父进程事件循环里，所以子进程必须异步 spawn，不能 spawnSync。
//
// Vite 由本脚本自己拉起和回收（E2E_REAL_EXTERNAL_SERVER=1 让 playwright.real.config.ts 不注册 webServer）：
// Windows 上 Playwright 用 taskkill 停 webServer 后等不到 close 事件，会卡在 teardown 不退出。
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  ensureServer,
  replay,
  seedFixture,
  startPostgrest,
  stopPostgrest,
  stopStorage,
  stopGateway,
  stop,
  JWT_SECRET,
  REST_PORT,
} from './local-db.mjs';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const API_PORT = process.env.UDONE_LOCAL_API_PORT ?? '55435';
const WEB_PORT = process.env.E2E_PORT ?? '5331';
const WEB_ROOT =
  process.env.UDONE_E2E_WEB_ROOT ?? join(ROOT, '..', 'admin-clean', 'apps', 'web-antd');
const extra = process.argv.slice(2);

async function waitForUrl(url, label, attempts = 120) {
  for (let index = 0; index < attempts; index += 1) {
    try {
      const response = await fetch(url);
      if (response.ok) return;
    } catch {
      // 还没起来，继续等
    }
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 500));
  }
  throw new Error(`${label} 未就绪：${url}`);
}

// Windows 上 taskkill /T /F 经 shell 调用会卡住（spawnSync 不返回），改用 child.kill()：
// 对 node 子进程（Vite / tsx）SIGTERM 在 Windows 上等价于 TerminateProcess，实测 100ms 内退出。
function killTree(child) {
  if (!child || child.exitCode !== null) return;
  if (process.platform === 'win32') {
    child.kill();
    return;
  }
  try {
    process.kill(-child.pid, 'SIGKILL');
  } catch {
    child.kill('SIGKILL');
  }
}

/**
 * 杀掉子进程并等它真的退出（最多 3 秒）。
 *
 * 为什么不能只 kill：子进程以 `stdio: 'inherit'` 启动，它拿着父进程的 stdout。
 * Node 的 `process.exit` 会立刻终止主进程，子进程还没死时管道仍开着，上游 `tee`
 * 等不到 EOF —— CI 上表现为「1 passed」「PostgreSQL 已停止」之后挂到 30 分钟超时。
 * 所以 kill 之后要 await 子进程的 exit 事件（或超时，防止永远等下去）。
 */
function killTreeAndWait(child, timeoutMs = 3000) {
  if (!child || child.exitCode !== null) return Promise.resolve();
  return new Promise((resolvePromise) => {
    const timer = setTimeout(resolvePromise, timeoutMs);
    child.once('exit', () => {
      clearTimeout(timer);
      resolvePromise();
    });
    killTree(child);
  });
}

async function main() {
  await ensureServer();
  let api;
  let web;
  let playwrightChild;
  try {
    replay();
    seedFixture();
    await startPostgrest();
    const tsx = join(ROOT, 'node_modules', 'tsx', 'dist', 'cli.mjs');
    api = spawn(process.execPath, [tsx, join(ROOT, 'scripts', 'db', 'local-api.ts')], {
      cwd: ROOT,
      stdio: 'inherit',
      windowsHide: true,
      // detached 让 killTree 的 `process.kill(-pid)` 能杀掉整棵进程树：
      // tsx 会派生子进程，只杀直接子进程时它们仍持有继承来的 stdout 管道，
      // 上游 `tee` 等不到 EOF（CI 上表现为「1 passed」后挂到 30 分钟超时）。
      detached: process.platform !== 'win32',
      env: {
        ...process.env,
        UDONE_LOCAL_API_PORT: API_PORT,
        UDONE_LOCAL_REST_PORT: REST_PORT,
        UDONE_LOCAL_JWT_SECRET: JWT_SECRET,
      },
    });
    await waitForUrl(`http://127.0.0.1:${API_PORT}/api/health`, '本地 API');

    const viteCli = join(WEB_ROOT, '..', '..', 'node_modules', 'vite', 'bin', 'vite.js');
    if (!existsSync(viteCli)) throw new Error(`找不到 Vite：${viteCli}`);
    web = spawn(
      process.execPath,
      [viteCli, '--mode', 'development', '--port', WEB_PORT, '--strictPort'],
      {
        cwd: WEB_ROOT,
        stdio: 'inherit',
        windowsHide: true,
        detached: process.platform !== 'win32',
        env: {
          ...process.env,
          VITE_SUPABASE_URL: `http://127.0.0.1:${REST_PORT}`,
          VITE_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_local',
          VITE_API_BASE_URL: '',
          VITE_API_PROXY_TARGET: `http://127.0.0.1:${API_PORT}/api`,
        },
      },
    );
    await waitForUrl(`http://127.0.0.1:${WEB_PORT}/`, 'Vite');

    const playwrightCli = join(WEB_ROOT, 'node_modules', '@playwright', 'test', 'cli.js');
    if (!existsSync(playwrightCli)) throw new Error(`找不到 Playwright：${playwrightCli}`);
    // 保留 playwright 的 child 引用：它 spawn 的 chromium 继承 stdout 管道
    // （stdio: 'inherit'）。Playwright 自己退出后浏览器进程可能还在，
    // `tee` 等不到 EOF —— CI 上表现为「1 passed」之后进程挂到 30 分钟超时。
    playwrightChild = spawn(
      process.execPath,
      [playwrightCli, 'test', '--config', 'playwright.real.config.ts', ...extra],
      {
        cwd: WEB_ROOT,
        stdio: 'inherit',
        windowsHide: true,
        // detached 同 api：playwright 会派生浏览器进程，它们也继承 stdout。
        detached: process.platform !== 'win32',
        env: {
          ...process.env,
          E2E_REAL_EXTERNAL_SERVER: '1',
          E2E_PORT: WEB_PORT,
          E2E_API_PROXY_TARGET: `http://127.0.0.1:${API_PORT}/api`,
        },
      },
    );
    return await new Promise((resolvePromise) => {
      playwrightChild.on('exit', (code) => resolvePromise(code ?? 1));
      playwrightChild.on('error', (cause) => {
        console.error(cause.message);
        resolvePromise(1);
      });
    });
  } finally {
    // kill 之后要**等子进程真的退出**再返回：`process.exit` 会在信号发出后立刻
    // 终止 Node，子进程还没死时它继承的 stdout 管道仍开着 —— 上游 `tee` 等不到
    // EOF，整个 job 挂到 30 分钟超时（日志停在「PostgreSQL 已停止」）。
    await killTreeAndWait(playwrightChild);
    await killTreeAndWait(web);
    await killTreeAndWait(api);
    stopGateway();
    await stopStorage();
    stopPostgrest();
    stop();
  }
}

main()
  .then((code) => {
    // 显式退出：main() 的 finally 已经停掉了 Postgres / PostgREST / Storage / Vite / API，
    // 但 Node 的事件循环里还挂着手柄（网关与 Storage 的 keep-alive socket、spawn 出来的
    // 子进程的 stdio 管道）——只设 `process.exitCode` 不会让进程自己结束。
    //
    // CI 上表现为：Playwright 已经「1 passed」，PostgreSQL 也停了，然后进程挂到
    // job 的 `timeout-minutes: 30` 被打满记成失败（真链路 E2E 长期红）。
    process.exit(code);
  })
  .catch((cause) => {
    console.error(cause instanceof Error ? cause.message : cause);
    process.exit(1);
  });
