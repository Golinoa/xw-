import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

/**
 * 目标站 IA 的路由表断言。
 *
 * 这里故意不 import 路由模块：模块顶层会调 $t()（依赖语言包）并写
 * () => import('#/views/...')（依赖视图文件），两者任一没就绪整个测试就红，
 * 而这条用例要钉的是「地址与路由名齐不齐」，不是「页面写好没写」。
 * 所以直接读源码文本，把 path 与 name 抠出来比对。
 *
 * 目标清单来自 REPLICATION_SPEC §2.1「目标站 IA」与 §10「目标路由」。
 */
const MODULE_DIR = dirname(fileURLToPath(import.meta.url));

/** 目标站导航的全部地址（不含旧地址重定向）。 */
const TARGET_PATHS = [
  // 业务
  '/', '/orders', '/orders/create', '/local-tours', '/local-tours/registrations',
  '/travel-resources', '/guide-schedule', '/guide-fund-records',
  '/customer-payments', '/supplier-payments', '/supplier-payments/batch-settle',
  '/account-balances', '/review', '/reports', '/statistics',
  // 基础资料
  '/regions', '/suppliers', '/routes', '/customers', '/customers/recycle',
  '/customers/sources', '/audit-logs',
  // 系统
  '/settings/company', '/users', '/roles', '/settings/password', '/docs', '/docs/changelog',
  // CRM
  '/leads', '/leads/pool', '/leads/trash', '/leads/settings',
];

interface RouteFact {
  module: string;
  name: string;
  path: string;
}

/** 把一份路由源码按子路由对象块切开（子路由缩进 6 空格，分组父路由 4 空格）。 */
function routeBlocks(source: string): string[] {
  return source.split('\n      {\n').slice(1);
}

function loadRouteFacts(): RouteFact[] {
  // legacy.ts 是生成式重定向表（不含 name/path 字面量），由 legacy.test.ts 单独覆盖。
  const files = readdirSync(MODULE_DIR).filter(
    (file) =>
      file.endsWith('.ts') &&
      !file.endsWith('.test.ts') &&
      file !== 'index.ts' &&
      file !== 'legacy.ts',
  );

  const facts: RouteFact[] = [];
  for (const file of files) {
    const source = readFileSync(join(MODULE_DIR, file), 'utf8');
    // 每个路由对象里 name 都写在 path 之前（分组父路由与子路由都一样），
    // 所以按出现顺序两两配对即可，不必真的解析对象边界。
    const names = [...source.matchAll(/name: '([^']+)'/g)].map((match) => match[1]!);
    // 仪表盘写在根路径上，源码里是空串（vue-router 的相对继承写法，见 dashboard.ts 注释），
    // 这里折算成 '/' 再参与比对，否则它的 address 会被当成「没注册」。
    const paths = [...source.matchAll(/path: '([^']*)'/g)].map((match) =>
      match[1] === '' ? '/' : match[1]!,
    );
    expect(names.length, file).toBe(paths.length);
    for (let index = 0; index < names.length; index += 1) {
      facts.push({ module: file, name: names[index]!, path: paths[index]! });
    }
  }
  return facts;
}

function blockFor(source: string, targetPath: string): string | undefined {
  const needle = "path: '" + targetPath + "'";
  return routeBlocks(source).find((block) => block.includes(needle));
}

const facts = loadRouteFacts();
const byPath = new Map(facts.map((fact) => [fact.path, fact]));
const byName = new Map(facts.map((fact) => [fact.name, fact]));
const businessSource = readFileSync(join(MODULE_DIR, 'business.ts'), 'utf8');
const systemSource = readFileSync(join(MODULE_DIR, 'system.ts'), 'utf8');

describe('目标站 IA 路由表', () => {
  it('全部目标地址都已注册', () => {
    expect(TARGET_PATHS.filter((target) => !byPath.has(target))).toStrictEqual([]);
  });

  it('路径与路由名都不重复', () => {
    expect(byPath.size).toBe(facts.length);
    expect(byName.size).toBe(facts.length);
  });

  it('分组父路径齐全', () => {
    const groups = facts
      .filter((fact) => ['/business', '/basic', '/system', '/crm'].includes(fact.path))
      .map((fact) => fact.path)
      .sort();
    expect(groups).toStrictEqual(['/basic', '/business', '/crm', '/system']);
  });

  it('收付款两页共用同一视图，靠 props.kind 区分', () => {
    expect(businessSource.match(/views\/finance\/receipts\/index\.vue/g)).toHaveLength(2);
    expect(businessSource).toContain("props: { kind: 'receivable' }");
    expect(businessSource).toContain("props: { kind: 'payable' }");
  });

  it('会把筛选写进查询串的页面关掉 fullPathKey，避免每翻一页开一个页签', () => {
    for (const targetPath of ['/orders', '/customer-payments', '/supplier-payments']) {
      const block = blockFor(businessSource, targetPath);
      expect(block, targetPath).toBeDefined();
      expect(block).toContain('fullPathKey: false');
    }
  });

  it('新建订单与修改密码不进页签栏', () => {
    const cases: Array<[string, string]> = [
      [businessSource, '/orders/create'],
      [systemSource, '/settings/password'],
    ];
    for (const [source, targetPath] of cases) {
      const block = blockFor(source, targetPath);
      expect(block, targetPath).toBeDefined();
      expect(block).toContain('hideInTab: true');
    }
  });

  it('菜单标题全部走 shell 语言包，不写死中文', () => {
    for (const file of ['business.ts', 'basic.ts', 'system.ts', 'crm.ts', 'dashboard.ts']) {
      const source = readFileSync(join(MODULE_DIR, file), 'utf8');
      const titles = [...source.matchAll(/title: (.+),/g)].map((match) => match[1]!.trim());
      expect(titles.length, file).toBeGreaterThan(0);
      for (const title of titles) {
        expect(title, file + ' 的 ' + title).toContain("$t('shell.");
      }
    }
  });
});
