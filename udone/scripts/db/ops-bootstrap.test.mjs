import { describe, expect, it } from 'vitest';

import {
  SUPER_ADMIN_ROLE_CODE,
  buildSeedSql,
  buildVerifySql,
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

describe('buildSeedSql', () => {
  it('引用预置角色，不自己建角色也不建权限目录', () => {
    const sql = buildSeedSql('a@b.com', '系统超管');
    expect(sql).toContain(`'${SUPER_ADMIN_ROLE_CODE}'`);
    expect(sql).not.toMatch(/insert into ops\.roles/u);
    expect(sql).not.toMatch(/insert into ops\.permissions/u);
  });

  it('角色不存在时直接报错，而不是静默建一个权限不全的角色', () => {
    expect(buildSeedSql('a@b.com', 'x')).toContain('预置角色');
  });

  it('两处插入都是幂等的', () => {
    const sql = buildSeedSql('a@b.com', '系统超管');
    expect(sql.match(/on conflict/gu)?.length).toBe(2);
  });

  it('邮箱大小写不敏感匹配，格式不合法就拒绝拼 SQL', () => {
    expect(buildSeedSql('Admin@Udone.app', 'x')).toContain("lower('Admin@Udone.app')");
    expect(() => buildSeedSql("x'; drop table ops.operators; --", 'x')).toThrow(/邮箱格式/);
    expect(() => buildVerifySql('not-an-email')).toThrow(/邮箱格式/);
  });

  it('显示名里的单引号被转义，不会截断语句', () => {
    expect(buildSeedSql('a@b.com', "O'Brien")).toContain("'O''Brien'");
  });
});

describe('buildVerifySql', () => {
  it('体检项覆盖账号、目录、角色授权、绑定四类', () => {
    const sql = buildVerifySql('a@b.com');
    for (const key of [
      'auth_accounts',
      'permissions',
      'super_admin_permissions',
      'active_operator_rows',
      'super_admin_bindings',
    ]) {
      expect(sql).toContain(key);
    }
  });
});
