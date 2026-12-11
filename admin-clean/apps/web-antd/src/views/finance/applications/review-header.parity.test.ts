import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

/**
 * 目标站审核工作台（/review）证据：
 * D:/Coding/UdoneOMS/.wrangler-tmp-clean/target-pages/review.html:731-753
 *   <div><h5 class="mb-0 fw-600 c-dark"><i class="bi bi-check2-square me-2 c-blue"></i>审核工作台</h5>
 *        <p class="text-muted mb-0 tx-s">处理待审核和待确认的收付款事项，按订单分组展示</p></div>
 *   <div class="card mb-3"><div class="card-body py-2 px-3"><div class="rv-tabs">
 *     <a class="rv-tab rv-tab-todo active">待我处理<span class="badge">2</span></a>
 *     <a class="rv-tab rv-tab-done">已完成<span class="badge">0</span></a>
 *     <a class="rv-tab rv-tab-rejected">已驳回<span class="badge">0</span></a>
 *   </div></div></div>
 *   <form class="card mb-3" id="rvFilterForm">…筛选条…</form>
 * 即：标题是普通 h5（不是图标徽章块）、页签卡与筛选卡分开、页签是 rv-tab 带计数徽章。
 */
function locate(relative: string): string {
  const fromCwd = resolve(process.cwd(), relative);
  if (existsSync(fromCwd)) {
    return fromCwd;
  }
  return resolve(process.cwd(), 'apps/web-antd', relative);
}

const source = readFileSync(
  locate('src/views/finance/applications/index.vue'),
  'utf8',
);

describe('审核工作台 · 顶部区块对齐目标站', () => {
  it('标题用目标站的 h5 + 行内图标，不用图标徽章标题块', () => {
    expect(source).toContain('bi-check2-square');
    expect(source).not.toContain('ov-page-title');
  });

  it('页签用目标站的 rv-tabs / rv-tab 三态 + 计数徽章', () => {
    expect(source).toContain('rv-tabs');
    expect(source).toContain('rv-tab-todo');
    expect(source).toContain('rv-tab-done');
    expect(source).toContain('rv-tab-rejected');
    expect(source).toContain('rv-tab-badge');
  });

  it('页签卡与筛选卡分开渲染', () => {
    expect(source).toContain('rv-filter-bar');
    const tabsCard = source.indexOf('rv-tabs');
    const filterCard = source.indexOf('rv-filter-bar');
    expect(tabsCard).toBeGreaterThan(0);
    expect(filterCard).toBeGreaterThan(tabsCard);
  });

  it('页签文案与目标站一致：待我处理/已完成/已驳回', () => {
    for (const label of ['待我处理', '已完成', '已驳回']) {
      expect(source).toContain(label);
    }
  });
});
