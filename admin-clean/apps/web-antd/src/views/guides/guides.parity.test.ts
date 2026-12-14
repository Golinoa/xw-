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

const drawer = readFileSync(locate('src/views/guides/guides-drawer.vue'), 'utf8');
const form = readFileSync(locate('src/views/guides/guide-form-modal.vue'), 'utf8');
const orderForm = readFileSync(locate('src/views/trade/order/order-form-modal.vue'), 'utf8');
const orderDetail = readFileSync(locate('src/views/trade/order/order-detail-drawer.vue'), 'utf8');

describe('导游主数据：真实 CRUD 接口', () => {
  it('抽屉走 listGuides / updateGuide / deleteGuide', () => {
    expect(drawer).toContain("api.call('listGuides'");
    expect(drawer).toContain("api.call('updateGuide'");
    expect(drawer).toContain("api.call('deleteGuide'");
    expect(drawer).toContain('GUIDE_READ');
    expect(drawer).toContain('GUIDE_WRITE');
  });

  it('表单走 createGuide / updateGuide 并区分名称冲突', () => {
    expect(form).toContain("api.call('createGuide'");
    expect(form).toContain("api.call('updateGuide'");
    expect(form).toContain('GUIDE_NAME_CONFLICT');
    expect(form).toContain('business-resources.guides.nameConflict');
  });
});

describe('订单侧派导游', () => {
  it('新建/编辑订单可选导游，并提交 guideId', () => {
    expect(orderForm).toContain("api.call('listGuides'");
    expect(orderForm).toContain('guideId: form.guideId ?? null');
    expect(orderForm).toContain('order-guide');
  });

  it('详情显示导游姓名，未指派时给明确文案', () => {
    expect(orderDetail).toContain('detail.guideName');
    expect(orderDetail).toContain('business-resources.guideSchedule.guideUnassigned');
  });
});
