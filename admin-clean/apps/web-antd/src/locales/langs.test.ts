import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

/**
 * 语言包结构对齐。
 *
 * 语言包按【文件名】成命名空间（见 src/locales/index.ts 的 loadLocalesMapFromDir），
 * 所以 zh-CN/shell.json 与 en-US/shell.json 必须是同一棵键树：少一个键，
 * 英文界面就会显示成键名或空白，而这种缺陷不会有任何报错——只能靠测试钉住。
 *
 * 断言四件事：
 * 1. 两边的 json 文件名集合一致（新增命名空间必须两份都有）；
 * 2. 每份文件的键路径集合完全一致；
 * 3. 没有空字符串值（空串会渲染成空白，比显示键名更难查）；
 * 4. 占位符集合一致（中文写了 {total} 而英文漏了，格式化时就会少一段）。
 */
const HERE = dirname(fileURLToPath(import.meta.url));
const ZHS = join(HERE, 'langs', 'zh-CN');
const ENS = join(HERE, 'langs', 'en-US');

type Tree = Record<string, unknown>;

function readJson(dir: string, file: string): Tree {
  return JSON.parse(readFileSync(join(dir, file), 'utf8')) as Tree;
}

/** 把嵌套对象摊成 a.b.c 形式的键路径。 */
function flatten(tree: Tree, prefix = ''): Map<string, string> {
  const out = new Map<string, string>();
  for (const [key, value] of Object.entries(tree)) {
    const path = prefix ? prefix + '.' + key : key;
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      for (const [childPath, childValue] of flatten(value as Tree, path)) {
        out.set(childPath, childValue);
      }
    } else {
      out.set(path, String(value));
    }
  }
  return out;
}

function placeholders(text: string): string[] {
  return [...text.matchAll(/\{(\w+)\}/g)].map((match) => match[1]!).toSorted();
}

const zhFiles = readdirSync(ZHS).filter((file) => file.endsWith('.json')).toSorted();
const enFiles = readdirSync(ENS).filter((file) => file.endsWith('.json')).toSorted();

describe('语言包中英对齐', () => {
  it('两边的命名空间文件一一对应', () => {
    expect(enFiles).toStrictEqual(zhFiles);
  });

  for (const file of zhFiles) {
    describe(file, () => {
      const zh = flatten(readJson(ZHS, file));
      const en = flatten(readJson(ENS, file));

      it('键路径完全一致', () => {
        const onlyZh = [...zh.keys()].filter((key) => !en.has(key)).toSorted();
        const onlyEn = [...en.keys()].filter((key) => !zh.has(key)).toSorted();
        expect({ onlyEn, onlyZh }).toStrictEqual({ onlyEn: [], onlyZh: [] });
      });

      it('没有空白值', () => {
        for (const [key, value] of [...zh, ...en]) {
          // 有些文案本就该是短标记（如 "—"），只要求非空。
          expect(value.trim(), key).not.toBe('');
        }
      });

      it('占位符两边一致', () => {
        for (const [key, zhValue] of zh) {
          const enValue = en.get(key);
          if (enValue === undefined) continue;
          expect(placeholders(enValue), key).toStrictEqual(placeholders(zhValue));
        }
      });
    });
  }
});

/* --------------------------------------------------------------- 引用可达性 */

/**
 * 键存在不等于页面上能找到它：语言包按**文件名**成命名空间，
 * 曾把 audit/leads/reports 几段写进 crm-dashboard.json，页面却写 $t('audit.colTime')，
 * 结果整页渲染成原始键名——没有任何报错，只有 e2e 截图能看出来。
 *
 * 这条用例把「源码里出现的每个 $t('x.y')」拿去解析，解析不到就失败，
 * 相当于给命名空间规则上了一把锁。
 */
const CORE_LANGS = join(HERE, '../../../..', 'packages', 'locales', 'src', 'langs', 'zh-CN');
const APP_SRC = join(HERE, '..');

function walkSources(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) walkSources(full, out);
    else if (/\.(vue|ts)$/.test(entry.name) && !entry.name.endsWith('.test.ts')) out.push(full);
  }
  return out;
}

/** 运行时是「先装核心包语言，再用 app 语言包深合并覆盖」，这里照同一顺序还原。 */
function loadMerged(): Tree {
  const merged: Tree = {};
  for (const dir of [CORE_LANGS, ZHS]) {
    for (const file of readdirSync(dir).filter((name) => name.endsWith('.json'))) {
      const ns = file.replace(/\.json$/, '');
      merged[ns] = deepMerge(
        (merged[ns] as Tree | undefined) ?? {},
        readJson(dir, file),
      );
    }
  }
  return merged;
}

function deepMerge(base: Tree, extra: Tree): Tree {
  const out: Tree = { ...base };
  for (const [key, value] of Object.entries(extra)) {
    const previous = base[key];
    out[key] =
      value && typeof value === 'object' && !Array.isArray(value) && previous && typeof previous === 'object'
        ? deepMerge(previous as Tree, value as Tree)
        : value;
  }
  return out;
}

function resolvePath(tree: Tree, key: string): string | undefined {
  let cursor: unknown = tree;
  for (const part of key.split('.')) {
    if (!cursor || typeof cursor !== 'object' || !(part in (cursor as Tree))) return undefined;
    cursor = (cursor as Tree)[part];
  }
  return typeof cursor === 'string' ? cursor : undefined;
}

describe('页面引用的文案键都能解析', () => {
  it('源码里每个 $t(...) 的键都能在语言包里查到，不会渲染成键名', () => {
    const tree = loadMerged();
    const used = new Map<string, string>();
    for (const file of walkSources(APP_SRC)) {
      const text = readFileSync(file, 'utf8');
      for (const match of text.matchAll(/\$t\(\s*['"`]([A-Za-z0-9_.-]+)['"`]/g)) {
        const key = match[1]!;
        if (!used.has(key)) used.set(key, file.slice(APP_SRC.length + 1).replaceAll('\\', '/'));
      }
    }
    // 引用数为 0 说明正则或目录扫错了，这条用例就变成永远通过的空壳。
    expect(used.size).toBeGreaterThan(1000);
    const missing = [...used.entries()]
      .filter(([key]) => resolvePath(tree, key) === undefined)
      .map(([key, from]) => key + '  (引用于 ' + from + ')')
      .toSorted();
    expect(missing).toStrictEqual([]);
  });
});
