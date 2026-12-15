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

const source = readFileSync(locate('src/views/customer/sources/index.vue'), 'utf8');

/**
 * 来源的层级过去只能「删掉重建」，因为契约不收 parentId。现在支持移动，
 * 这组用例锁住「请求体里真的带 parentId」以及「两级结构的约束在界面上有解释」。
 */
describe('客户来源层级移动（updateCustomerSource 接受 parentId）', () => {
  it('编辑提交时把 parentId 一起发出去（null 表示移到顶级）', () => {
    expect(source).toContain('parentId: form.parentId ?? null');
    expect(source).toContain("api.call('updateCustomerSource'");
  });

  it('有子渠道的来源禁止改上级，并给出原因文案', () => {
    expect(source).toContain('parentMoveLocked');
    expect(source).toContain(':disabled="parentMoveLocked"');
    expect(source).toContain('customerSources.parentLockedHint');
  });

  it('上级下拉只列顶级来源，且排除自己', () => {
    expect(source).toContain('.filter((item) => !item.parentId && item.id !== editing.value?.id)');
  });

  it('不再声称「updateCustomerSource 不接受 parentId」', () => {
    expect(source).not.toContain('gapNote');
    expect(source).not.toContain('不接受 parentId');
  });
});
