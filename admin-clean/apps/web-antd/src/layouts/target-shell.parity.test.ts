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
