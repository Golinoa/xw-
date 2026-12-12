import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

/**
 * 目标站审核工作台（/review）顶部证据来自用户截图
 * D:/Coding/UdoneOMS/.wrangler-tmp-clean/capture/t1_head_kpi.png / t2_filter.png：
 *   标题 h5 + bi-check2-square + 副标题
 *   三张 KPI 卡：待我处理 / 已完成 / 已驳回（大数字 + 「笔」+ 描述，选中态蓝边淡蓝底）
 *   筛选卡一行：关键词、全部收付款方式、全部供应商、全部类型、全部提交人、查询、重置
 *   分区头在卡外：「待审核 / 待确认」+ 右侧「N 笔事项」
 * 底部还有一张独立白卡「地接导游结算与退款审核」。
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

describe('审核工作台 · 顶部区块对齐目标站截图', () => {
  it('标题用目标站的 h5 + 行内图标，不用图标徽章标题块', () => {
    expect(source).toContain('bi-check2-square');
    expect(source).not.toContain('ov-page-title');
  });

  it('三张 KPI 卡带 role=tab 与选中态', () => {
    expect(source).toContain('rv-kpi-row');
    expect(source).toContain('rv-kpi');
    expect(source).toContain('review-kpi-');
    expect(source).toContain('aria-selected');
    expect(source).toContain('rv-kpi.active');
    expect(source).toContain('TAB_DESC_KEYS');
  });

  it('筛选卡一行含关键词/方式/供应商/类型/提交人/查询/重置', () => {
    expect(source).toContain('rv-filter-card');
    expect(source).toContain('rv-filter-bar');
    expect(source).toContain('rv-btn-query');
    expect(source).toContain('rv-btn-reset');
    expect(source).toContain('onSupplierChange');
    expect(source).toContain('supplierOptions');
    const filterCard = source.indexOf('rv-filter-card');
    const section = source.indexOf('rv-section-hdr');
    expect(filterCard).toBeGreaterThan(0);
    expect(section).toBeGreaterThan(filterCard);
  });

  it('分区头在卡外并带「N 笔事项」计数', () => {
    expect(source).toContain('rv-section-title');
    expect(source).toContain('review-section-count');
    expect(source).toContain('finance-pages.applications.itemCount');
  });

  it('订单卡头含订单编号按钮、状态徽章、客户·线路、金额与收付 chip', () => {
    expect(source).toContain('rv-order-no');
    expect(source).toContain('openOrder(group.items[0]!)');
    expect(source).toContain('rv-order-status');
    expect(source).toContain('rv-order-customer');
    expect(source).toContain('rv-order-amount');
    expect(source).toContain('rv-chip-in');
    expect(source).toContain('rv-chip-out');
  });

  it('审核状态是单级 pill，每行都有「查看」并叠加按状态出现的动作', () => {
    expect(source).toContain('rv-status-pill');
    expect(source).toContain('statusPillLabelKey');
    expect(source).toContain('review-row-view');
    expect(source).toContain('rv-btn-view');
    expect(source).toContain('review-row-review');
    expect(source).toContain('rv-btn-review');
    expect(source).not.toContain('rv-flow-current');
  });

  it('查看打开审核详情抽屉，驳回后可在抽屉里重新提交', () => {
    expect(source).toContain('review-detail-drawer');
    expect(source).toContain('review-detail-resubmit');
    expect(source).toContain('resubmitFinanceApplication');
    expect(source).toContain('detailRejectReason');
    expect(source).toContain('submitterName(row)');
  });

  it('底部有地接导游结算与退款审核空态区块', () => {
    expect(source).toContain('review-guide-section');
    expect(source).toContain('rv-guide-card');
    expect(source).toContain('rv-guide-table');
    expect(source).toContain('guideRows');
    expect(source).toContain('guideEmpty');
    expect(source).toContain('colspan="10"');
  });
});
