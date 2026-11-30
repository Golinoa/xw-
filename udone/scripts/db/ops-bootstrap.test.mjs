import { describe, expect, it } from 'vitest';

import {
  OPS_PERMISSIONS,
  SUPER_ADMIN_ROLE,
  buildSeedSql,
  withOpsSchema,
} from './ops-bootstrap.mjs';

describe('withOpsSchema', () => {
  it('在已有列表末尾补 ops，保持原顺序', () => {
    expect(withOpsSchema('public, graphql_public')).toBe('public,graphql_public,ops');
  });

  it('已有 ops 时原样返回，不重复追加', () => {
    expect(withOpsSchema('public,ops')).toBe('public,ops');
  });

  it('空值退化为默认三件套', () => {
    expect(withOpsSchema('')).toBe('public,graphql_public,ops');
    expect(withOpsSchema(undefined)).toBe('public,graphql_public,ops');
  });
});

describe('权限目录', () => {
  it('码唯一', () => {
    const codes = OPS_PERMISSIONS.map((permission) => permission.code);
    expect(new Set(codes).size).toBe(codes.length);
  });

  it('domain 就是码的前缀（脚本按这个写 ops.permissions.domain）', () => {
    for (const permission of OPS_PERMISSIONS) {
      expect(permission.code.split('.')[0]).toMatch(/^[a-z]+$/);
      expect(permission.description.length).toBeGreaterThan(0);
    }
  });

  it('覆盖后端真正校验的每个码', () => {
    // 这几个是踩过的：一开始只抄了 requireOpsPermission 的码，漏掉走动作映射表的那几个，
    // 结果超管点审批/退款会 403。
    for (const code of [
      'contract.approve',
      'entitlement.approve',
      'entitlement.execute',
      'tenant.suspend',
      'tenant.restore',
      'receipt.refund',
      'receipt.reverse',
    ]) {
      expect(OPS_PERMISSIONS.map((permission) => permission.code)).toContain(code);
    }
  });
});

describe('buildSeedSql', () => {
  it('全部是幂等插入（on conflict do nothing）', () => {
    const sql = buildSeedSql('a@b.com', '系统超管');
    expect(sql.match(/on conflict/gu)?.length).toBe(5);
  });

  it('邮箱大小写不敏感地匹配 auth.users，并做了格式校验', () => {
    expect(buildSeedSql('Admin@Udone.app', 'x')).toContain("lower('Admin@Udone.app')");
    expect(() => buildSeedSql("x'; drop table ops.operators; --", 'x')).toThrow(/邮箱格式/);
  });

  it('显示名里的单引号被转义，不会截断语句', () => {
    expect(buildSeedSql('a@b.com', "O'Brien")).toContain("'O''Brien'");
  });

  it('超管角色码与目录一起写入', () => {
    const sql = buildSeedSql('a@b.com', 'x');
    expect(sql).toContain(`'${SUPER_ADMIN_ROLE.code}'`);
    expect(sql).toContain('cross join ops.permissions');
  });
});
