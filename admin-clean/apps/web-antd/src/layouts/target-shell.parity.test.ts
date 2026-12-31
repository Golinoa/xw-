import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

/**
 * 目标站（trip.lipseo.com）顶栏右上角的「标签」按钮 = 标签页模式开关：
 * 点击后出现标签栏（#tabBar / .oms-tab-list），再点收起来。
 * 抓取证据：D:/Coding/feituOMS/replica/screens/trip-lipseo-authed-01/page.html:148-182
 *   <button id="tabModeToggle" onclick="toggleTabMode()">标签</button>
 *   <div id="tabBar" class="oms-tab-bar hidden"><div id="tabList" class="oms-tab-list"></div></div>
 * 本地壳此前只画了按钮、没接 @click，等于死按钮，这里把「必须可切换」钉死。
 */
function locate(relative: string): string {
  const fromCwd = resolve(process.cwd(), relative);
  if (existsSync(fromCwd)) {
    return fromCwd;
  }
  return resolve(process.cwd(), 'apps/web-antd', relative);
}

const shellSource = readFileSync(
  locate('src/layouts/target-shell.vue'),
  'utf8',
);

describe('目标壳 · 标签页模式开关', () => {
  it('标签按钮必须绑定点击处理，而不是空按钮', () => {
    const button = shellSource.slice(
      shellSource.indexOf('oms-tab-toggle'),
      shellSource.indexOf('oms-tab-toggle') + 400,
    );
    expect(button).toContain('@click');
  });

  it('标签按钮在开启时带 active 高亮（目标站 #tabModeToggle.active）', () => {
    expect(shellSource).toContain('{ active: tabMode }');
    expect(shellSource).toContain('tabMode');
  });

  it('渲染标签栏与标签项，结构对齐目标站 #tabBar/.oms-tab-list', () => {
    expect(shellSource).toContain('oms-tab-bar');
    expect(shellSource).toContain('oms-tab-list');
    expect(shellSource).toContain('oms-tab-item');
    expect(shellSource).toContain('data-testid="oms-tab-bar"');
  });

  it('标签模式开关跨刷新保持（localStorage）', () => {
    expect(shellSource).toContain('localStorage');
    expect(shellSource).toContain('oms-tab-mode');
  });
});

/**
 * 侧栏顺序取自目标站真实导航（Docs/research/evidence/pages/dashboard.json 的 nav 数组）：
 * 仪表盘 → 新建订单 → 订单中心 → 收款管理 → 付款管理 → 批量结算 → 账户余额 → 审核工作台
 * → 经营分析 → 业绩统计 → CRM管理 → [基础数据] 地区/供应商/线路/客户 → 操作日志
 * → [系统设置] 系统设置/用户管理/角色权限。
 * 本地曾经自造「散拼业务/财务管理/数据分析」分组，且账号区写死「温 / admin_55」，
 * 这里把顺序与真实账号信息钉死，防止再退回硬编码。
 */
describe('目标壳 · 侧栏顺序与账号区对齐目标站', () => {
  const TARGET_NAV_ORDER = [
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
    '地区管理',
    '供应商管理',
    '线路管理',
    '客户管理',
    '操作日志',
    '系统设置',
    '审批设置',
    '用户管理',
    '角色权限',
  ];

  function navLabels(): string[] {
    const start = shellSource.indexOf('const nav: NavNode[] = [');
    const end = shellSource.indexOf('const navTargets');
    const block = shellSource.slice(start, end);
    return [...block.matchAll(/label: '([^']+)'/g)].map((m) => m[1] as string);
  }

  it('目标站 19 个菜单按目标顺序出现（允许插入本地扩展项）', () => {
    const labels = navLabels();
    let cursor = 0;
    for (const expected of TARGET_NAV_ORDER) {
      const index = labels.indexOf(expected, cursor);
      expect(index, `菜单 ${expected} 缺失或顺序错误，实际：${labels.join('/')}`).toBeGreaterThan(-1);
      cursor = index + 1;
    }
  });

  it('最顶部分组名称为「工作台」，其下依次为仪表盘、CRM管理、审核工作台', () => {
    const labels = navLabels();
    expect(labels.slice(0, 4)).toEqual(['工作台', '仪表盘', 'CRM管理', '审核工作台']);
  });

  it('审核工作台菜单项带待审核数量角标，数量为 0 时不渲染', () => {
    expect(shellSource).toContain('data-testid="nav-review-badge"');
    expect(shellSource).toContain('v-if="item.to === \'/review\' && pendingReviewCount > 0"');
    expect(shellSource).toContain('pendingReviewCount');
  });

  it('不再使用自造的业务分组名与旧菜单名', () => {
    const labels = navLabels();
    for (const legacy of ['散拼业务', '散拼订单', '财务管理', '数据分析']) {
      expect(labels).not.toContain(legacy);
    }
    expect(labels).toContain('订单中心');
  });

  it('账号区显示真实登录用户，不再写死「温 / admin_55」', () => {
    expect(shellSource).not.toContain('>温<');
    expect(shellSource).not.toContain('admin_55');
    expect(shellSource).toContain('userStore.userInfo');
    expect(shellSource).toContain('displayName');
  });

  it('侧栏底部三行对齐目标站：版本、口号、有效期', () => {
    expect(shellSource).not.toContain('成功没有捷径，唯有坚持不懈。');
    expect(shellSource).toContain('今天的努力，是明天成功的基石。');
    const footer = shellSource.slice(shellSource.indexOf('sidebar-footer'));
    // 有效期不再是写死日期：文案走 shell.profile.expiry / notSet 语言包，
    // 日期来自 getProfile 的 serviceEndsOn，所以这里只钉住位置与「不许再写死日期」。
    expect(footer).toContain('sidebar-expiry');
    expect(footer).not.toContain('2026-12-14');
  });
});

/**
 * 目标站顶栏左侧的汉堡按钮是侧栏折叠开关，点了侧栏收起、主区左移，
 * 再点恢复；状态跨刷新记住。本地此前只有一个 `d-xl-none` 的死按钮（无 @click），
 * 点它什么都不发生——正是「按钮点了没反应」那类缺陷，这里钉死行为。
 */
describe('目标壳 · 侧栏折叠开关', () => {
  function hamburgerBlock(): string {
    const start = shellSource.indexOf('navbar-toggle-btn');
    return shellSource.slice(start, start + 400);
  }

  it('汉堡按钮绑定点击处理并暴露展开状态', () => {
    const block = hamburgerBlock();
    expect(block).toContain('@click="toggleSidebar"');
    expect(block).toContain('aria-expanded');
    expect(shellSource).not.toContain('navbar-toggle-btn d-xl-none');
  });

  it('折叠状态写进 localStorage 并在挂载时恢复', () => {
    expect(shellSource).toContain('oms-sidebar-collapsed');
    const mounted = shellSource.slice(shellSource.indexOf('onMounted'));
    expect(mounted).toContain('oms-sidebar-collapsed');
  });

  it('壳根按折叠状态挂类，样式让侧栏移出、主区贴边', () => {
    expect(shellSource).toContain("'sidebar-collapsed': sidebarCollapsed");
    expect(shellSource).toContain('.sidebar-collapsed .sidebar');
    expect(shellSource).toContain('.sidebar-collapsed .main');
  });
});
