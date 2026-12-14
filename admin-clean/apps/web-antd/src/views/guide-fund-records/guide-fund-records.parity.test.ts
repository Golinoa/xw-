import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

function locate(relative: string): string {
  const candidates = [resolve(process.cwd(), relative), resolve(process.cwd(), 'apps/web-antd', relative)];
  for (const candidate of candidates) {
    try {
      readFileSync(candidate, 'utf8');
      return candidate;
    } catch {
      continue;
    }
  }
  throw new Error('missing source: ' + relative);
}

const page = readFileSync(locate('src/views/guide-fund-records/index.vue'), 'utf8');
const form = readFileSync(locate('src/views/guide-fund-records/expense-form-modal.vue'), 'utf8');
const decide = readFileSync(locate('src/views/guide-fund-records/expense-decide-modal.vue'), 'utf8');

describe('导游报账页：单据带 guide_id，不再从付款申请反推', () => {
  it('按导游读单据，不再调 listFinanceApplications', () => {
    expect(page).toContain("api.call('listGuideExpenses'");
    expect(page).toContain('params: { guideId: state.guideId }');
    expect(page).not.toContain('listFinanceApplications');
    expect(page).not.toContain('getOrder');
  });

  it('审批走 decide 接口，且只有待审批单据可操作', () => {
    expect(decide).toContain("api.call('decideGuideExpense'");
    expect(decide).toContain('toDecideBody');
    expect(page).toContain('isDecidable');
    expect(page).toContain('business-resources.guideFundRecords.approve');
    expect(page).toContain('business-resources.guideFundRecords.reject');
  });

  it('新建单据挂到选中的导游上', () => {
    expect(form).toContain("api.call('createGuideExpense'");
    expect(form).toContain('params: { guideId: guideId.value }');
    expect(page).toContain('ExpenseFormModal');
  });

  it('没有「推断/需要后端补」的缺口文案', () => {
    expect(page).not.toContain('gapNotice');
    expect(page).not.toContain('pageLevelNotice');
    expect(page).not.toContain('guideColumnFailed');
    expect(page).not.toContain('guideUnassigned');
  });

  it('合计只统计已加载页，并在页面上说明范围', () => {
    expect(page).toContain('summarizeExpenses');
    expect(page).toContain('business-resources.guideFundRecords.summaryScope');
  });
});
