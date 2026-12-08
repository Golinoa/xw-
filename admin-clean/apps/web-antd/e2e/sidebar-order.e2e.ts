import { expect, test, type Page } from '@playwright/test';

import { installAuthStub, signIn } from './support/session';

/**
 * 侧边栏 1:1 回归：按真实渲染的 DOM 树断言顺序、分组与嵌套关系，
 * 而不是只比对路由源码。目标树来自实测证据 target-probe-2026-12-07.md §1。
 *
 * Vben 菜单结构：根 ul.vben-menu.is-vertical 的直接子元素
 *  - a.vben-menu-item          → 叶子项（文案即 textContent）
 *  - li.vben-sub-menu          → 分组项（文案来自 .vben-sub-menu-content__title）
 * 分组的子菜单是第一后代 ul.vben-menu；系统设置下还有一层同名"系统设置"子分组。
 */

interface MenuNode {
  label: string;
  children: MenuNode[];
}

const leaf = (label: string): MenuNode => ({ label, children: [] });

const TARGET_TREE: MenuNode[] = [
  leaf('仪表盘'),
  leaf('CRM管理'),
  leaf('审核工作台'),
  {
    label: '散拼业务',
    children: [leaf('新建订单'), leaf('散拼订单')],
  },
  {
    label: '地接业务',
    children: [
      leaf('新建团期'),
      leaf('地接订单'),
      leaf('报名管理'),
      leaf('出团资源'),
      leaf('导游排期'),
      leaf('导游报账'),
    ],
  },
  {
    label: '财务管理',
    children: [leaf('收款管理'), leaf('付款管理'), leaf('批量结算'), leaf('账户余额')],
  },
  {
    label: '数据分析',
    children: [leaf('经营分析'), leaf('业绩统计')],
  },
  {
    label: '基础数据',
    children: [leaf('地区管理'), leaf('供应商管理'), leaf('线路管理'), leaf('客户管理')],
  },
  {
    label: '系统设置',
    children: [
      leaf('操作日志'),
      {
        label: '系统设置',
        children: [
          leaf('公司设置'),
          leaf('附件管理'),
          leaf('操作安全'),
          leaf('付款方式'),
          leaf('线路类型'),
          leaf('供应商类型'),
          leaf('审批流程'),
          leaf('出发城市'),
          leaf('客户来源渠道'),
          leaf('订单管理'),
          leaf('地接设置'),
        ],
      },
      leaf('用户管理'),
      leaf('角色权限'),
    ],
  },
];

async function readSidebar(page: Page): Promise<MenuNode[] | null> {
  return page.evaluate(() => {
    const root = document.querySelector('ul.vben-menu.is-vertical');
    if (!root) return null;
    const read = (ul: Element): MenuNode[] =>
      Array.from(ul.children).map((el) => {
        const isSub = el.classList.contains('vben-sub-menu');
        const title = isSub ? el.querySelector('.vben-sub-menu-content__title') : null;
        const label = ((title ?? el).textContent ?? '').trim();
        // querySelector 返回文档序第一个后代 ul：对分组就是它的直接子菜单，
        // 嵌套"系统设置"会在递归里再取到自己的子 ul。
        const childUl = el.querySelector('ul.vben-menu');
        return { label, children: childUl ? read(childUl) : [] };
      });
    return read(root);
  });
}

async function login(page: Page) {
  await installAuthStub(page);
  await page.goto('/auth/login');
  await signIn(page);
  await expect(page).toHaveURL('/');
}

test('侧边栏 1:1 对齐目标站：顺序、分类、嵌套关系', async ({ page }) => {
  await login(page);
  const root = page.locator('ul.vben-menu.is-vertical');
  await expect(root).toBeVisible();
  await expect(root.locator('.vben-menu-item').first()).toBeVisible();

  const tree = await readSidebar(page);
  expect(tree).toEqual(TARGET_TREE);
});

test('系统设置二级导航文案与顺序对齐目标站', async ({ page }) => {
  await login(page);
  const tree = await readSidebar(page);
  const system = tree?.find((n) => n.label === '系统设置');
  expect(system).toBeDefined();
  const nested = system?.children.find((n) => n.label === '系统设置');
  expect(nested?.children.map((n) => n.label)).toEqual([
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
  ]);
});
