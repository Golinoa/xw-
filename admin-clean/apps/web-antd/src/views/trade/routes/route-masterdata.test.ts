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

const source = readFileSync(locate('src/views/trade/routes/index.vue'), 'utf8');

describe('线路列表与自组团字段（createdByName / orderCount / orderAmount / 成团三字段）', () => {
  it('三列读契约字段', () => {
    expect(source).toContain('routeCellText(route.createdByName)');
    expect(source).toContain('{{ route.orderCount }}');
    expect(source).toContain('formatMoney(route.orderAmount)');
  });

  it('表单能编辑 成团人数下限 / 成团截止 / 成团状态', () => {
    expect(source).toContain('business-resources.routes.formMinParticipants');
    expect(source).toContain('business-resources.routes.formGroupDeadline');
    expect(source).toContain('business-resources.routes.formGroupStatus');
    expect(source).toContain('minParticipants');
    expect(source).toContain('groupDeadline');
    expect(source).toContain('groupStatus');
  });

  it('三个字段真的进了请求体（不是只渲染输入框）', () => {
    expect(source).toContain('groupDeadline: form.groupDeadline.trim() || null');
    expect(source).toContain('groupStatus: form.groupStatus');
    expect(source).toContain('minParticipants:');
  });

  it('编辑时用现有值回填三个字段', () => {
    expect(source).toContain('groupDeadline: route.groupDeadline ??');
    expect(source).toContain('groupStatus: route.groupStatus ?? ');
    expect(source).toContain('minParticipants: route.minParticipants ?? null');
  });

  it('列表用成团状态徽标，且不再有 gap 文案', () => {
    expect(source).toContain('routeGroupStatusLabel(route.groupStatus');
    expect(source).not.toContain('gapFields');
  });
});
