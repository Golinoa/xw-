import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { extname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export function findRawColorValues(source) {
  const withoutComments = source.replace(/\/\*[\s\S]*?\*\//g, (comment) =>
    comment.replace(/[^\n]/g, ' '),
  );
  const pattern = /#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})(?![0-9a-f])|\b(?:rgba?|hsla?)\s*\(/gi;
  return [...withoutComments.matchAll(pattern)].map((match) => ({
    line: withoutComments.slice(0, match.index).split('\n').length,
    value: match[0],
  }));
}

function sourceStyles(file, source) {
  if (extname(file) !== '.vue') return [source];
  return [...source.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)].map((match) => match[1]);
}

function sourceFiles(directory) {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return ['.vue', '.css'].includes(extname(entry.name)) ? [path] : [];
  });
}

if (process.argv[2] === '--self-test') {
  assert.equal(findRawColorValues('/* #000 ignored */\n.card { color: #abc; }').length, 1);
  assert.equal(findRawColorValues('.card { color: var(--color-text); }').length, 0);
  console.log('CSS token check rejects a synthetic raw color and allows a design token.');
} else {
  const repositoryRoot = fileURLToPath(new URL('../', import.meta.url));
  // 旧前端 udone/apps/web 已删除，租户端是独立工程 admin-clean/apps/web-antd
  // （它自带 Vben 的样式规范与 lint）。这里只检查本仓内残留的 .vue/.css。
  const sourceRoot = resolve(repositoryRoot, 'apps/web/src');
  if (!existsSync(sourceRoot)) {
    console.log('CSS token check passed: no .vue/.css sources remain under udone/apps.');
    process.exit(0);
  }
  const violations = [];
  for (const file of sourceFiles(sourceRoot)) {
    const relativePath = relative(repositoryRoot, file).replace(/\\/g, '/');
    const source = readFileSync(file, 'utf8');
    for (const style of sourceStyles(file, source)) {
      for (const match of findRawColorValues(style)) {
        violations.push(`${relativePath}:${match.line} (${match.value})`);
      }
    }
  }
  if (violations.length) {
    console.error(
      `Use design-token variables instead of raw CSS color values:\n${violations.join('\n')}`,
    );
    process.exitCode = 1;
  } else {
    console.log(`CSS token check passed for ${relative(repositoryRoot, sourceRoot)}.`);
  }
}
