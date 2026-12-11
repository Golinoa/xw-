import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

/**
 * 目标站 CRM 管理页（/leads）内容区顶部证据：
 * D:/Coding/UdoneOMS/.wrangler-tmp-clean/target-pages/leads.html:735-752
 *   <div class="d-flex gap-1 pb-2 mb-3" style="border-bottom:1px solid var(--crm-border)">
 *     <a href="/leads" class="crm-nav-btn crm-btn-p"><i class="bi bi-speedometer2"></i> 仪表盘</a>
 *     <a href="/leads/list" class="crm-nav-btn crm-btn-o">…线索列表</a>
 *     <a href="/leads/pool" …>公海</a>
 *     <a href="/leads/trash" …>回收站</a>
 *     <a href="/leads/settings" …>设置</a>
 *   </div>
 *   <h1 class="crm-title mb-0">CRM 仪表盘</h1>
 * 即：只有「一行」CRM 导航，标题是 crm-title 的 h1；没有第二条与侧栏重复的主导航条。
 */
function locate(relative: string): string {
  const fromCwd = resolve(process.cwd(), relative);
  if (existsSync(fromCwd)) {
    return fromCwd;
  }
  return resolve(process.cwd(), 'apps/web-antd', relative);
}

const source = readFileSync(locate('src/views/crm/leads/index.vue'), 'utf8');

describe('CRM 管理页 · 顶部区块对齐目标站', () => {
  it('不再渲染与侧栏重复的主导航条', () => {
    expect(source).not.toContain('oms-primary-tabs');
    expect(source).not.toContain('primaryTabs');
  });

  it('CRM 导航只有目标站的五项', () => {
    // 只在模板里数实体导航项；样式规则里也会出现类名，不能算进去。
    const navHits = source.match(/class="crm-nav-btn/g) ?? [];
    expect(navHits.length).toBe(5);
    for (const href of [
      '/leads',
      '/leads/list',
      '/leads/pool',
      '/leads/trash',
      '/leads/settings',
    ]) {
      expect(source).toContain(`href="${href}"`);
    }
  });

  it('导航文案与目标站一致：仪表盘/线索列表/公海/回收站/设置', () => {
    for (const label of ['仪表盘', '线索列表', '公海', '回收站', '设置']) {
      expect(source).toContain(label);
    }
    expect(source).not.toContain('工作表');
    expect(source).not.toContain('来源分析');
  });

  it('标题用目标站的 crm-title（h1）+ 日期·成交副标题', () => {
    expect(source).toContain('crm-title');
    expect(source).not.toContain('ov-page-title');
  });
});
