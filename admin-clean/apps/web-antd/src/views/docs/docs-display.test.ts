import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

import { FINANCE_APPLICATION_STATUSES, ORDER_ACTIONS, ORDER_STATUSES } from '@erp/contracts';

import {
  DOC_NAV,
  dataScopeKey,
  financeStatusRows,
  orderActionRows,
  orderStatusRows,
  permissionCell,
} from './docs-display';

/**
 * 测试在 happy-dom 里跑，import.meta.url 不是 file: 协议，不能用 fileURLToPath。
 * vitest 的根目录就是本包目录（无论从仓库根还是包内启动），因此统一按 cwd 定位；
 * 万一 cwd 不是包目录，再退回相对 src 的层级，保证断言不会因为环境而静默跳过。
 */
function locate(relative: string): string {
  const fromCwd = resolve(process.cwd(), relative);
  if (existsSync(fromCwd)) {
    return fromCwd;
  }
  return resolve(process.cwd(), 'apps/web-antd', relative);
}

const modulesDir = locate('src/router/routes/modules') + '/';
const localeFile = locate('src/locales/langs/zh-CN/shell.json');

/**
 * 路由模块源文件里「带 component 的记录」的 path，即真正的页面。
 * 只写 path 的记录是分组容器（/basic、/system 等），不是页面；legacy.ts 全是重定向。
 */
function menuPaths(): Set<string> {
  const files = ['basic.ts', 'business.ts', 'crm.ts', 'dashboard.ts', 'system.ts'];
  const paths = new Set<string>();
  for (const file of files) {
    const source = readFileSync(modulesDir + file, 'utf8');
    for (const match of source.matchAll(
      /component:\s*\(\)\s*=>\s*import\('#\/views\/[^']+'\)[\s\S]*?path:\s*'([^']*)'/g,
    )) {
      // 仪表盘的路由写在根路径上：源码是空串（相对继承父路径），地址仍是 '/'。
      const path = match[1] === '' ? '/' : (match[1] as string);
      paths.add(path);
    }
  }
  return paths;
}

function shellMenuKeys(): Set<string> {
  const json = JSON.parse(readFileSync(localeFile, 'utf8')) as { menu?: Record<string, string> };
  return new Set(Object.keys(json.menu ?? {}));
}

describe('DOC_NAV', () => {
  it('每一条导航路径都真的注册在某个路由模块里', () => {
    const registered = menuPaths();
    const missing = DOC_NAV.map((item) => item.path).filter((path) => !registered.has(path));
    expect(missing).toEqual([]);
  });

  it('每个菜单文案键都在 shell.json 的 menu 里存在', () => {
    const keys = shellMenuKeys();
    const missing = DOC_NAV.map((item) => item.menuKey.replace('shell.menu.', '')).filter(
      (key) => !keys.has(key),
    );
    expect(missing).toEqual([]);
  });

  it('路径唯一，没有重复行', () => {
    const paths = DOC_NAV.map((item) => item.path);
    expect(new Set(paths).size).toBe(paths.length);
  });

  it('全部菜单入口都在导航表里（页面数与路由数一致）', () => {
    const registered = menuPaths();
    const documented = new Set(DOC_NAV.map((item) => item.path));
    const undocumented = [...registered].filter((path) => !documented.has(path));
    expect(undocumented).toEqual([]);
  });

  it('写入权限只出现在同时声明了读取权限的页面上', () => {
    for (const item of DOC_NAV) {
      if (item.writePermission) {
        expect(item.readPermission).toBeDefined();
      }
    }
  });

  it('权限码都是契约里登记的域.动作形式', () => {
    for (const item of DOC_NAV) {
      for (const permission of [item.readPermission, item.writePermission]) {
        if (permission) {
          expect(permission).toMatch(/^[a-z]+\.[a-z_]+$/);
        }
      }
    }
  });
});

describe('订单与财务枚举行', () => {
  it('订单状态行与契约枚举顺序一致', () => {
    expect(orderStatusRows().map((row) => row.value)).toEqual([...ORDER_STATUSES]);
  });

  it('订单动作行与契约枚举顺序一致', () => {
    expect(orderActionRows().map((row) => row.value)).toEqual([...ORDER_ACTIONS]);
  });

  it('收付款状态行与契约枚举顺序一致', () => {
    expect(financeStatusRows().map((row) => row.value)).toEqual([
      ...FINANCE_APPLICATION_STATUSES,
    ]);
  });

  it('每一行都有一条不为空的文案键', () => {
    for (const row of [
      ...orderStatusRows(),
      ...orderActionRows(),
      ...financeStatusRows(),
    ]) {
      expect(row.labelKey.startsWith('basic-system.docs.')).toBe(true);
    }
  });

  it('没有落到兜底键的枚举值（说明映射齐全）', () => {
    expect(
      orderStatusRows().filter((row) => row.labelKey === 'basic-system.docs.colStatusLabel'),
    ).toEqual([]);
    expect(
      orderActionRows().filter((row) => row.labelKey === 'basic-system.docs.colActionLabel'),
    ).toEqual([]);
    expect(
      financeStatusRows().filter((row) => row.labelKey === 'basic-system.docs.colLabel'),
    ).toEqual([]);
  });
});

describe('dataScopeKey 与 permissionCell', () => {
  it('两种数据范围文案键不同', () => {
    expect(dataScopeKey('all')).not.toBe(dataScopeKey('own'));
  });

  it('没有权限时返回 null，不猜一个默认权限', () => {
    expect(permissionCell()).toBeNull();
    expect(permissionCell('order.read')).toBe('order.read');
  });
});
