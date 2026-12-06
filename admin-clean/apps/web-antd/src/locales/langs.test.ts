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
  return [...text.matchAll(/\{(\w+)\}/g)].map((match) => match[1]!).sort();
}

const zhFiles = readdirSync(ZHS).filter((file) => file.endsWith('.json')).sort();
const enFiles = readdirSync(ENS).filter((file) => file.endsWith('.json')).sort();

describe('语言包中英对齐', () => {
  it('两边的命名空间文件一一对应', () => {
    expect(enFiles).toStrictEqual(zhFiles);
  });

  for (const file of zhFiles) {
    describe(file, () => {
      const zh = flatten(readJson(ZHS, file));
      const en = flatten(readJson(ENS, file));

      it('键路径完全一致', () => {
        const onlyZh = [...zh.keys()].filter((key) => !en.has(key)).sort();
        const onlyEn = [...en.keys()].filter((key) => !zh.has(key)).sort();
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
