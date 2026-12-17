import { describe, expect, it } from 'vitest';

import { opsAuditEventListQuerySchema } from './accounts';

/**
 * 时间范围筛选只校验「能被 Date 解析」。
 *
 * 校验写在 schema 里的原因是审计页会把 from/to 原样转进 PostgREST 的过滤表达式：
 * 一个 Date.parse 不认的字符串在 Postgres 侧是 400，运营看到的却是「加载失败」。
 */
describe('审计事件列表的时间范围参数', () => {
  it('接受 ISO 8601 时间戳', () => {
    const parsed = opsAuditEventListQuerySchema.parse({
      from: '2026-12-01T00:00:00.000Z',
      to: '2026-12-31T23:59:59Z',
    });
    expect(parsed.from).toBe('2026-12-01T00:00:00.000Z');
    expect(parsed.to).toBe('2026-12-31T23:59:59Z');
  });

  it('拒绝 Date.parse 不认的字符串', () => {
    const result = opsAuditEventListQuerySchema.safeParse({ from: 'yesterday' });
    expect(result.success).toBe(false);
    const issues = result.success ? [] : result.error.issues;
    expect(issues[0]?.message).toBe('must be an ISO 8601 timestamp');
    expect(issues[0]?.path).toEqual(['from']);
  });

  it('拒绝只有空白的 from，而不是当成「不筛选」', () => {
    // 空白的 from 如果被放过，审计页会把 created_at=gte. 直接发给 PostgREST，
    // 结果是一条记录都不显示——用户以为那段时间没有操作。
    const result = opsAuditEventListQuerySchema.safeParse({ from: '   ' });
    expect(result.success).toBe(false);
  });
});
