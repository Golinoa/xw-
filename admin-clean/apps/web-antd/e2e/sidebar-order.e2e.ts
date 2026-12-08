import { expect, test, type Page } from '@playwright/test';

import { installAuthStub, signIn } from './support/session';

/**
 * 侧边栏 1:1 回归：目标页 DOM 是 .sidebar-nav-wrap 下交错的
 * .nav-section 分组标题与 .nav-link 叶子项；断言分组、顺序、文案全部一致，
 * 不引入目标页没有的 Vben 嵌套设置项。
 */

interface SidebarNode {
  label: string;
  links: string[];
}

const TARGET_TREE: SidebarNode[] = [
  { label: '工作台', links: ['仪表盘', 'CRM管理', '审核工作台'] },
  { label: '散拼业务', links: ['新建订单', '散拼订单'] },
  {
    label: '地接业务',
    links: ['新建团期', '地接订单', '报名管理', '出团资源', '导游排期', '导游报账'],
  },
  { label: '财务管理', links: ['收款管理', '付款管理', '批量结算', '账户余额'] },
  { label: '数据分析', links: ['经营分析', '业绩统计'] },
  { label: '基础数据', links: ['地区管理', '供应商管理', '线路管理', '客户管理'] },
  { label: '系统设置', links: ['操作日志', '系统设置', '用户管理', '角色权限'] },
];

async function readSidebar(page: Page): Promise<SidebarNode[] | null> {
  return page.evaluate(() => {
    const root = document.querySelector('.sidebar-nav-wrap');
    if (!root) return null;
    const sections: SidebarNode[] = [];
    for (const el of Array.from(root.children)) {
      if (el.classList.contains('nav-section')) {
        sections.push({ label: (el.textContent ?? '').trim(), links: [] });
      } else if (el.classList.contains('nav-link') && sections.length > 0) {
        sections[sections.length - 1]!.links.push((el.textContent ?? '').trim());
      }
    }
    return sections;
  });
}

async function login(page: Page) {
  await installAuthStub(page);
  await page.goto('/auth/login');
  await signIn(page);
  await expect(page).toHaveURL('/');
}

test('侧边栏 1:1 对齐目标站：分组顺序、菜单文案与父子关系', async ({ page }) => {
  await login(page);
  const root = page.locator('.sidebar-nav-wrap');
  await expect(root).toBeVisible();
  await expect(root.locator('a.nav-link').first()).toHaveText('仪表盘');

  const tree = await readSidebar(page);
  expect(tree).toEqual(TARGET_TREE);
});

test('系统设置不出现目标站没有的嵌套子菜单', async ({ page }) => {
  await login(page);
  const tree = await readSidebar(page);
  const system = tree?.find((n) => n.label === '系统设置');
  expect(system?.links).toEqual(['操作日志', '系统设置', '用户管理', '角色权限']);
  await expect(page.locator('.sidebar-nav-wrap .nav-link')).toHaveCount(25);
});
