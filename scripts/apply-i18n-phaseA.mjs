// 把阶段 A 的 i18n 键表合并进 admin-clean 的 zh/en shell.json。
// 两份语言的键必须完全对齐，否则直接报错不写入。
import { readFileSync, writeFileSync } from 'node:fs';

const LANG_ROOT = 'D:/Coding/ERP/admin-clean/apps/web-antd/src/locales/langs';
const FILES = [
  ['D:/Coding/ERP/scripts/i18n-phaseA.json', 'orders'],
  ['D:/Coding/ERP/scripts/i18n-phaseA-tourists.json', 'tourists'],
  ['D:/Coding/ERP/scripts/i18n-phaseA-tourists.json', 'applications'],
];

const additions = { zh: {}, en: {} };
for (const [path, section] of FILES) {
  const table = JSON.parse(readFileSync(path, 'utf8'));
  // common 段映射到 shell.common，其余按段名。
  const entries = section === 'orders' ? ['common', 'orders'] : [section];
  for (const name of entries) {
    if (!table[name]) continue;
    additions.zh[name] = { ...(additions.zh[name] ?? {}), ...table[name].zh };
    additions.en[name] = { ...(additions.en[name] ?? {}), ...table[name].en };
  }
}

const zhKeys = Object.entries(additions.zh)
  .flatMap(([section, dict]) => Object.keys(dict).map((k) => `${section}.${k}`))
  .sort();
const enKeys = Object.entries(additions.en)
  .flatMap(([section, dict]) => Object.keys(dict).map((k) => `${section}.${k}`))
  .sort();
if (JSON.stringify(zhKeys) !== JSON.stringify(enKeys)) {
  console.error('zh/en 键不对齐：');
  console.error('仅 zh:', zhKeys.filter((k) => !enKeys.includes(k)));
  console.error('仅 en:', enKeys.filter((k) => !zhKeys.includes(k)));
  process.exit(1);
}

for (const [lang, file] of [
  ['zh', `${LANG_ROOT}/zh-CN/shell.json`],
  ['en', `${LANG_ROOT}/en-US/shell.json`],
]) {
  const raw = JSON.parse(readFileSync(file, 'utf8'));
  for (const [section, dict] of Object.entries(additions[lang])) {
    raw[section] = { ...(raw[section] ?? {}), ...dict };
  }
  writeFileSync(file, JSON.stringify(raw, null, 2) + '\n');
  console.log(`${lang}: 合并 ${zhKeys.length} 个键`);
}
