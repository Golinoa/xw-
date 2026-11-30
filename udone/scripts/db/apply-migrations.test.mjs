import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import {
  applyMigrations,
  computePlan,
  parseMigrationFile,
  readLocalMigrations,
} from './apply-migrations.mjs';

const dirs = [];

function makeMigrations(files) {
  const dir = mkdtempSync(join(tmpdir(), 'udone-migrations-'));
  dirs.push(dir);
  for (const [file, sql] of Object.entries(files)) {
    writeFileSync(join(dir, file), sql);
  }
  return dir;
}

afterEach(() => {
  while (dirs.length > 0) rmSync(dirs.pop(), { force: true, recursive: true });
});

/** 记录请求的假 fetch：按调用顺序返回预设响应。 */
function fakeFetch(responses) {
  const calls = [];
  const impl = async (url, init = {}) => {
    calls.push({ url, method: init.method ?? 'GET', headers: init.headers ?? {}, body: init.body });
    const next = responses.shift();
    if (!next) throw new Error(`意外的请求：${init.method ?? 'GET'} ${url}`);
    return {
      ok: next.status < 300,
      status: next.status,
      text: async () => (typeof next.body === 'string' ? next.body : JSON.stringify(next.body)),
    };
  };
  return { impl, calls };
}

describe('parseMigrationFile', () => {
  it('拆出版本号与名称', () => {
    expect(parseMigrationFile('20261003000000_identity.sql')).toEqual({
      version: '20261003000000',
      name: 'identity',
      file: '20261003000000_identity.sql',
    });
  });

  it('版本号不足 14 位或名称大写都算不合规', () => {
    expect(parseMigrationFile('202610030000_identity.sql')).toBeNull();
    expect(parseMigrationFile('20261003000000_Identity.sql')).toBeNull();
    expect(parseMigrationFile('20261003000000_identity.SQL')).toBeNull();
  });
});

describe('readLocalMigrations', () => {
  it('按版本号升序，不按文件名字典序', () => {
    const dir = makeMigrations({
      '20260102000000_b.sql': 'select 2;',
      '20260101000000_a.sql': 'select 1;',
      'readme.md': 'ignored',
    });
    expect(readLocalMigrations(dir).map((m) => m.name)).toEqual(['a', 'b']);
  });

  it('命名不合规的 .sql 直接报错，不静默跳过', () => {
    const dir = makeMigrations({ 'oops.sql': 'select 1;' });
    expect(() => readLocalMigrations(dir)).toThrow(/oops\.sql/);
  });

  it('版本号重复时报错', () => {
    const dir = makeMigrations({
      '20260101000000_a.sql': 'select 1;',
      '20260101000000_b.sql': 'select 2;',
    });
    expect(() => readLocalMigrations(dir)).toThrow(/重复/);
  });
});

describe('computePlan', () => {
  it('只挑本地有线上没有的，线上多出来的单独报', () => {
    const local = [
      { version: '001', name: 'a', file: '001_a.sql' },
      { version: '002', name: 'b', file: '002_b.sql' },
    ];
    expect(computePlan(local, ['001', '999'])).toEqual({
      pending: [local[1]],
      orphaned: ['999'],
    });
  });
});

describe('applyMigrations', () => {
  const files = {
    '20260101000000_a.sql': 'create table a();',
    '20260102000000_b.sql': 'create table b();',
  };

  it('dry-run 只读，不提交任何迁移', async () => {
    const dir = makeMigrations(files);
    const { impl, calls } = fakeFetch([{ status: 200, body: [{ version: '20260101000000' }] }]);
    const result = await applyMigrations({
      mode: 'dry-run',
      token: 't',
      projectRef: 'p',
      migrationsDir: dir,
      fetchImpl: impl,
      log: () => {},
    });
    expect(calls).toHaveLength(1);
    expect(calls[0].method).toBe('GET');
    expect(result.pending.map((m) => m.version)).toEqual(['20260102000000']);
    expect(result.applied).toEqual([]);
  });

  it('apply 按顺序提交，带 Idempotency-Key，并复核线上历史', async () => {
    const dir = makeMigrations(files);
    const { impl, calls } = fakeFetch([
      { status: 200, body: [] },
      { status: 201, body: { version: '20260101000000' } },
      { status: 201, body: { version: '20260102000000' } },
      {
        status: 200,
        body: [{ version: '20260101000000' }, { version: '20260102000000' }],
      },
    ]);
    const result = await applyMigrations({
      mode: 'apply',
      token: 't',
      projectRef: 'p',
      migrationsDir: dir,
      fetchImpl: impl,
      log: () => {},
    });

    const posts = calls.filter((c) => c.method === 'POST');
    expect(posts.map((c) => c.headers['Idempotency-Key'])).toEqual([
      '20260101000000',
      '20260102000000',
    ]);
    expect(JSON.parse(posts[0].body)).toEqual({
      name: 'a',
      query: 'create table a();',
    });
    expect(posts[0].url).toBe('https://api.supabase.com/v1/projects/p/database/migrations');
    expect(result.applied).toEqual(['20260101000000', '20260102000000']);
  });

  it('某条失败就停下，并报出已成功几条', async () => {
    const dir = makeMigrations(files);
    const { impl, calls } = fakeFetch([
      { status: 200, body: [] },
      { status: 201, body: {} },
      { status: 400, body: { message: 'syntax error' } },
    ]);
    await expect(
      applyMigrations({
        mode: 'apply',
        token: 't',
        projectRef: 'p',
        migrationsDir: dir,
        fetchImpl: impl,
        log: () => {},
      }),
    ).rejects.toThrow(/已成功 1\/2 条/);
    expect(calls.filter((c) => c.method === 'POST')).toHaveLength(2);
  });

  it('接口 2xx 但线上历史没写进去，不能当成功', async () => {
    const dir = makeMigrations({ '20260101000000_a.sql': 'select 1;' });
    const { impl } = fakeFetch([
      { status: 200, body: [] },
      { status: 201, body: {} },
      { status: 200, body: [] },
    ]);
    await expect(
      applyMigrations({
        mode: 'apply',
        token: 't',
        projectRef: 'p',
        migrationsDir: dir,
        fetchImpl: impl,
        log: () => {},
      }),
    ).rejects.toThrow(/迁移历史仍缺/);
  });

  it('缺 token / ref 时尽早失败，不发请求', async () => {
    const { impl, calls } = fakeFetch([]);
    await expect(applyMigrations({ token: '', projectRef: 'p', fetchImpl: impl })).rejects.toThrow(
      /SUPABASE_ACCESS_TOKEN/,
    );
    await expect(applyMigrations({ token: 't', projectRef: '', fetchImpl: impl })).rejects.toThrow(
      /PROJECT_REF/,
    );
    expect(calls).toHaveLength(0);
  });

  it('403 缺权限时给出 API 名 + Dashboard 里的真实标签', async () => {
    const dir = makeMigrations(files);
    const { impl } = fakeFetch([
      {
        status: 403,
        body: {
          message: 'Missing required permission(s): database_migrations_read',
          error: { missing_permissions: ['database_migrations_read'] },
        },
      },
    ]);
    await expect(
      applyMigrations({
        mode: 'dry-run',
        token: 't',
        projectRef: 'p',
        migrationsDir: dir,
        fetchImpl: impl,
        log: () => {},
      }),
      // 只报 API 名没用：Dashboard 里那一行叫 Migrations，不是 database_migrations_read。
    ).rejects.toThrow(/database_migrations_read.*Migrations，选 Read only/);
  });

  it('遇到没登记的权限名时退化成通用提示，不崩', async () => {
    const dir = makeMigrations(files);
    const { impl } = fakeFetch([
      { status: 403, body: { error: { missing_permissions: ['some_new_scope'] } } },
    ]);
    await expect(
      applyMigrations({
        mode: 'dry-run',
        token: 't',
        projectRef: 'p',
        migrationsDir: dir,
        fetchImpl: impl,
        log: () => {},
      }),
    ).rejects.toThrow(/some_new_scope.*Access Tokens/);
  });
});
