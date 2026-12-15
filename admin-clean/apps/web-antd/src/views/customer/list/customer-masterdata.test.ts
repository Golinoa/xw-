import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

function locate(relative: string): string {
  const candidates = [
    resolve(process.cwd(), relative),
    resolve(process.cwd(), 'apps/web-antd', relative),
  ];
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

const listSource = readFileSync(locate('src/views/customer/list/index.vue'), 'utf8');
const drawerSource = readFileSync(locate('src/views/customer/list/customer-detail-drawer.vue'), 'utf8');
const formSource = readFileSync(locate('src/views/customer/list/customer-form-modal.vue'), 'utf8');

describe('客户列表主数据列（性别 / 添加人 / 订单数 / 总消费 / 附件）', () => {
  it('性别列按契约 gender 渲染文案，不再写死 -', () => {
    expect(listSource).toContain('customerGenderLabel(record.gender, $t)');
  });

  it('添加人 / 订单数 / 总消费读契约字段', () => {
    expect(listSource).toContain('rowDetailCell(record.createdByName)');
    expect(listSource).toContain('{{ record.orderCount }}');
    expect(listSource).toContain('formatMoney(record.totalSpent)');
  });

  it('附件列打开详情抽屉（附件在抽屉里真上传）', () => {
    expect(listSource).toContain('business-resources.customers.attachmentsManage');
  });

  it('详情抽屉挂了客户附件面板', () => {
    expect(drawerSource).toContain("entity-type=\"customer\"");
    expect(drawerSource).toContain("from '#/views/finance/attachment-panel.vue'");
    expect(drawerSource).toContain('business-resources.customers.attachmentsTitle');
  });

  it('表单能编辑性别并提交 gender', () => {
    expect(formSource).toContain('business-resources.customers.formGender');
    expect(formSource).toContain('form.gender');
    expect(formSource).toContain('{ gender: form.gender }');
  });

  it('列表页不再有 gap 文案', () => {
    expect(listSource).not.toContain('gapFields');
  });
});
