#!/usr/bin/env node
/**
 * 阶段 5 假数据层退场门禁：VITE_OPS_MOCK=true 时直接失败（不是只弹黄条）。
 *
 * 规则：
 * 1. 进程环境 VITE_OPS_MOCK === 'true' → 失败（CI / 本地门禁不允许打开桩）；
 * 2. apps/web-antd 下任何 .env* 文件（.env.e2e 除外，它是契约桩 e2e 专用）设置
 *    VITE_OPS_MOCK=true → 失败；
 * 3. 任何 .env* 文件出现 VITE_OPS_MOCK=true 且文件名不在白名单 → 失败。
 *
 * 用法：node scripts/quality/check-ops-mock.mjs [--self-test]
 */
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const envDir = fileURLToPath(new URL('../../apps/web-antd/', import.meta.url));

/** 允许打开桩的 env 文件（契约桩 e2e 专用，且 Playwright 的 chromium-stub 项目单独注入）。 */
const ALLOWED_MOCK_ENV_FILES = new Set(['.env.e2e']);

/** 判断 env 文件内容是否开启 VITE_OPS_MOCK（忽略注释与空行）。 */
export function envFileEnablesMock(fileName, content) {
  if (ALLOWED_MOCK_ENV_FILES.has(fileName)) return false;
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const match = line.match(/^VITE_OPS_MOCK\s*=\s*(.*)$/);
    if (!match) continue;
    const value = match[1]
      .trim()
      .replace(/^['"]|['"]$/g, '')
      .toLowerCase();
    if (value === 'true' || value === '1') return true;
  }
  return false;
}

/** 核心判定：返回失败原因列表（空数组 = 通过）。 */
export function checkOpsMock({ envVars = {}, envFiles = {} } = {}) {
  const errors = [];
  if (String(envVars.VITE_OPS_MOCK ?? '').toLowerCase() === 'true') {
    errors.push('进程环境变量 VITE_OPS_MOCK=true：门禁不允许开启开发态契约桩');
  }
  for (const [fileName, content] of Object.entries(envFiles)) {
    if (envFileEnablesMock(fileName, content)) {
      errors.push(
        `${fileName} 设置了 VITE_OPS_MOCK=true：除 .env.e2e（契约桩 e2e 专用）外禁止开启开发态契约桩`,
      );
    }
  }
  return errors;
}

function loadEnvFiles(dir) {
  const envFiles = {};
  if (!existsSync(dir)) return envFiles;
  for (const fileName of readdirSync(dir)) {
    if (!fileName.startsWith('.env')) continue;
    envFiles[fileName] = readFileSync(`${dir}${fileName}`, 'utf8');
  }
  return envFiles;
}

function selfTest() {
  // 1) 进程环境开启 → 失败
  assert.equal(checkOpsMock({ envVars: { VITE_OPS_MOCK: 'true' } }).length, 1);
  // 2) .env.production 开启 → 失败
  assert.equal(
    checkOpsMock({ envFiles: { '.env.production': 'VITE_OPS_MOCK=true\n' } })
      .length,
    1,
  );
  // 3) .env.development 开启 → 失败
  assert.equal(
    checkOpsMock({
      envFiles: { '.env.development': 'VITE_OPS_MOCK = "TRUE"\n' },
    }).length,
    1,
  );
  // 4) .env.e2e 开启 → 允许（契约桩 e2e 专用）
  assert.equal(
    checkOpsMock({ envFiles: { '.env.e2e': 'VITE_OPS_MOCK=true\n' } }).length,
    0,
  );
  // 5) 注释里的 true 不算
  assert.equal(
    checkOpsMock({
      envFiles: {
        '.env.production': '# VITE_OPS_MOCK=true\nVITE_OPS_MOCK=false\n',
      },
    }).length,
    0,
  );
  console.log('VITE_OPS_MOCK 门禁自检通过（5 组合成用例）。');
}

const invokedDirectly =
  process.argv[1] &&
  fileURLToPath(import.meta.url) ===
    (await import('node:path')).resolve(process.argv[1]);

if (invokedDirectly) {
  if (process.argv.includes('--self-test')) {
    selfTest();
  } else {
    const errors = checkOpsMock({
      envVars: process.env,
      envFiles: loadEnvFiles(envDir),
    });
    if (errors.length > 0) {
      for (const error of errors) console.error(`[ops-mock] ${error}`);
      process.exit(1);
    }
    console.log('VITE_OPS_MOCK 门禁通过：生产/开发环境未开启开发态契约桩。');
  }
}
