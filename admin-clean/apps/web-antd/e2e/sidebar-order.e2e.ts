import { expect, type Page, test } from '@playwright/test';

import { installAuthStub, signIn } from './support/session';

/**
 * 侧边栏回归：最顶部为「工作台」分组，其下依次为 仪表盘 / CRM管理 / 审核工作台；
 * 其余目标站菜单保持原顺序（新建订单/订单中心/收款管理/付款管理/批量结算/账户余额/
 * 经营分析/业绩统计 → [基础数据] 地区/供应商/线路/客户 → 操作日志 →
 * [系统设置] 系统设置/用户管理/角色权限）。
 * 本地在这套骨架里追加了扩展页（客户回收站、客户来源、地接业务六项），
 * 但目标站已有项不得改名、不得换位，也不引入 Vben 的嵌套设置子菜单。
 */

interface SidebarNode {
  label: string;
  links: string[];
}

const TARGET_LINKS = [
  '仪表盘',
  'CRM管理',
  '审核工作台',
  '新建订单',
  '订单中心',
  '收款管理',
  '付款管理',
  '批量结算',
  '账户余额',
  '经营分析',
  '业绩统计',
];

async function readSidebar(page: Page): Promise<null | SidebarNode[]> {
  return page.evaluate(() => {
    const root = document.querySelector('.sidebar-nav-wrap');
    if (!root) return null;
    const sections: SidebarNode[] = [{ label: '', links: [] }];
    for (const el of root.children) {
      if (el.classList.contains('nav-section')) {
        sections.push({ label: (el.textContent ?? '').trim(), links: [] });
      } else if (el.classList.contains('nav-link')) {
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

test('侧边栏 1:1 对齐目标站：目标项顺序与文案一致', async ({ page }) => {
  await login(page);
  const root = page.locator('.sidebar-nav-wrap');
  await expect(root).toBeVisible();
  await expect(root.locator('a.nav-link').first()).toHaveText('仪表盘');

  const tree = await readSidebar(page);
  expect(tree).not.toBeNull();
  // 最顶部分组名称为「工作台」，其下前三个菜单依次为 仪表盘 / CRM管理 / 审核工作台。
  expect(tree?.[1]?.label).toBe('工作台');
  expect(tree?.[1]?.links.slice(0, 3)).toEqual(['仪表盘', 'CRM管理', '审核工作台']);

  const allLinks = (tree ?? []).flatMap((node) => node.links);
  // 目标站 11 个主菜单必须以同样顺序出现在侧栏里（本地扩展项只能追加在后面）。
  const positions = TARGET_LINKS.map((label) => allLinks.indexOf(label));
  expect(positions.every((index) => index >= 0)).toBe(true);
  expect([...positions].toSorted((left, right) => left - right)).toEqual(positions);

  // 基础数据分组与目标站一致；本地扩展的客户回收站/客户来源排在四个目标项之后。
  const basic = (tree ?? []).find((node) => node.label === '基础数据');
  expect(basic?.links.slice(0, 4)).toEqual(['地区管理', '供应商管理', '线路管理', '客户管理']);

  // 系统设置分组：目标站三项 + 本地补的「审批设置」（owner 2026-12-31），不含 Vben 的嵌套设置子菜单。
  const system = (tree ?? []).find((node) => node.label === '系统设置');
  expect(system?.links).toEqual(['系统设置', '审批设置', '用户管理', '角色权限']);
});

test('系统设置不出现目标站没有的嵌套子菜单', async ({ page }) => {
  await login(page);
  const tree = await readSidebar(page);
  const system = tree?.find((node) => node.label === '系统设置');
  expect(system?.links).toEqual(['系统设置', '审批设置', '用户管理', '角色权限']);
  const nested = (tree ?? []).flatMap((node) => node.links).filter((link) => link.startsWith('- '));
  expect(nested).toEqual([]);
  // 目标站 19 项 + 本地扩展（审批设置 + 客户回收站/客户来源 + 地接业务 6 项）= 28。
  await expect(page.locator('.sidebar-nav-wrap .nav-link')).toHaveCount(28);
});
