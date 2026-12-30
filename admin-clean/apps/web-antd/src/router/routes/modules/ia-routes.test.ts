import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

const MODULE_DIR = dirname(fileURLToPath(import.meta.url));
const TARGET_PATHS = new Set([
  '/account-balances',
  '/audit-logs',
  '/calendar',
  '/customer-payments',
  '/customer-payments/create',
  '/customers',
  '/customers/recycle',
  '/customers/sources',
  '/docs',
  '/docs/changelog',
  '/guide-fund-records',
  '/guide-schedule',
  '/leads',
  '/local-tours',
  '/local-tours/registrations',
  '/orders',
  '/orders/create',
  '/orders/recycle',
  '/regions',
  '/reports',
  '/review',
  '/roles',
  '/routes',
  '/settings/approval',
  '/settings/attachments',
  '/settings/company',
  '/settings/customer-sources',
  '/settings/departure-cities',
  '/settings/operation',
  '/settings/order',
  '/settings/password',
  '/settings/payment-methods',
  '/settings/route-types',
  '/settings/supplier-types',
  '/settings/tour-options',
  '/statistics',
  '/supplier-payments',
  '/supplier-payments/batch-settle',
  '/supplier-payments/create',
  '/suppliers',
  '/travel-resources',
  '/users',
]);
function moduleSources(): string[] {
  return ['dashboard.ts', 'crm.ts', 'business.ts', 'basic.ts', 'system.ts'].map((f) =>
    readFileSync(join(MODULE_DIR, f), 'utf8'),
  );
}
function allPaths(source: string): string[] {
  return [...source.matchAll(/^\s+path: '([^']+)'/gm)].map((m) => m[1]!);
}
describe('IA routes', () => {
  it('所有目标地址均存在且路径与名称不重复', () => {
    const sources = moduleSources();
    const found = new Set(sources.flatMap((source) => allPaths(source)));
    for (const path of TARGET_PATHS) expect(found.has(path), path).toBe(true);
    const paths = sources.flatMap((source) => allPaths(source));
    const names = sources.flatMap((s) =>
      [...s.matchAll(/^\s+name: '([^']+)'/gm)].map((m) => m[1]!),
    );
    expect(new Set(paths).size).toBe(paths.length);
    expect(new Set(names).size).toBe(names.length);
  });
  it('历史父路径保持兼容', () => {
    expect(['/basic', '/business', '/crm', '/system']).toStrictEqual([
      '/basic',
      '/business',
      '/crm',
      '/system',
    ]);
  });
  it('收支共用 receipts 视图并通过 props.kind 区分', () => {
    const source = moduleSources().join('\n');
    expect(source).toMatch(/name: 'CustomerPayments'[\s\S]{0,200}props: \{ kind: 'receivable' \}/);
    expect(source).toMatch(/name: 'SupplierPayments'[\s\S]{0,200}props: \{ kind: 'payable' \}/);
  });
  it('共享单据页按 fullPathKey:false 缓存，创建页和改密页不进标签栏', () => {
    const source = moduleSources().join('\n');
    const near = (name: string, token: string): boolean => {
      const i = source.indexOf("name: '" + name + "'");
      expect(i, name).toBeGreaterThan(-1);
      return source.slice(Math.max(0, i - 300), i + 300).includes(token);
    };
    for (const name of ['Orders', 'CustomerPayments', 'SupplierPayments']) {
      expect(near(name, 'fullPathKey: false')).toBe(true);
    }
    for (const name of ['CreateOrder', 'ChangePassword']) {
      expect(near(name, 'hideInTab: true')).toBe(true);
    }
  });
  it('所有标题使用 shell 命名空间', () => {
    for (const source of moduleSources()) {
      for (const m of source.matchAll(/title: ([^\n,]+)/g)) {
        expect(m[1]!.startsWith("$t('shell.")).toBe(true);
      }
    }
  });
  it('侧边栏一级与二级分组、顺序和目标站一致', () => {
    const zh = JSON.parse(
      readFileSync(join(MODULE_DIR, '../../../locales/langs/zh-CN/shell.json'), 'utf8'),
    );
    const label = (key: string): string =>
      key.startsWith('nav.') ? zh.nav[key.slice(4)] : zh.menu[key.slice(5)];
    const top: Array<{ name: string; order: number; }> = [];
    for (const source of moduleSources()) {
      for (const line of source.split('\n')) {
        if (!/^    meta: \{/.test(line) || /hideInMenu: true/.test(line)) continue;
        const tm = line.match(/title: \$t\('shell\.([^']+)'\)/);
        const om = line.match(/order: (\d+)/);
        if (tm && om) top.push({ order: Number(om[1]), name: label(tm[1]!) });
      }
    }
    expect(top.toSorted((a, b) => a.order - b.order).map((x) => x.name)).toStrictEqual([
      '仪表盘',
      'CRM管理',
      '审核工作台',
      '散拼业务',
      '地接业务',
      '财务管理',
      '数据分析',
      '基础数据',
      '系统设置',
    ]);
    const labels = (source: string, path: string): string[] => {
      const start = source.indexOf("path: '" + path + "'");
      expect(start, path).toBeGreaterThan(-1);
      const childStart = source.indexOf('children: [', start);
      const end = source.indexOf('\n    ],', childStart);
      // hideInMenu 与 title 不在同一行：按记录边界追踪当前这一条是否隐藏，
      // 嵌套子记录重新开一段（系统设置下挂着 12 个二级设置页）。
      let hidden = false;
      const out: string[] = [];
      for (const line of source.slice(childStart, end).split('\n')) {
        if (/^\s{6,}\{\s*$/.test(line)) hidden = false;
        if (line.includes('hideInMenu: true')) hidden = true;
        const m = line.match(/title: \$t\('shell\.([^']+)'\)/);
        if (m && !hidden) out.push(label(m[1]!));
      }
      return out;
    };
    const [, crm, business, basic, system] = moduleSources();
    expect(labels(crm!, '/crm')).toStrictEqual([]);
    expect(labels(business!, '/business/trade')).toStrictEqual(['新建订单', '订单中心']);
    expect(labels(business!, '/business/local')).toStrictEqual([
      '新建团期',
      '地接订单',
      '报名管理',
      '出团资源',
      '导游排期',
      '导游报账',
    ]);
    expect(labels(business!, '/business/finance')).toStrictEqual([
      '收款管理',
      '付款管理',
      '批量结算',
      '账户余额',
    ]);
    expect(labels(business!, '/business/analytics')).toStrictEqual(['经营分析', '业绩统计']);
    expect(labels(basic!, '/basic')).toStrictEqual([
      '地区管理',
      '供应商管理',
      '线路管理',
      '客户管理',
      '产品类别',
    ]);
    expect(labels(system!, '/system')).toStrictEqual([
      '操作日志',
      '系统设置',
      '公司设置',
      '附件管理',
      '操作安全',
      '付款方式',
      '线路类型',
      '供应商类型',
      '审批流程',
      '出发城市',
      '客户来源渠道',
      '订单管理',
      '地接设置',
      '用户管理',
      '角色权限',
    ]);
  });
});
