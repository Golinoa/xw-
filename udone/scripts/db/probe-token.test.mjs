import { describe, expect, it } from 'vitest';

import { probeTargets, probeToken, summarize } from './probe-token.mjs';

/** 按端点返回预设状态与响应体，并记录请求，便于断言「探针不该带写操作」。 */
function fakeFetch(byId) {
  const calls = [];
  const impl = async (url, init = {}) => {
    calls.push({ url, method: init.method ?? 'GET', body: init.body });
    const matched = Object.entries(byId).find(([key]) => url.endsWith(key));
    if (!matched) throw new Error(`意外请求：${url}`);
    const next = matched[1];
    return {
      ok: next.status < 300,
      status: next.status,
      text: async () => (typeof next.body === 'string' ? next.body : JSON.stringify(next.body)),
    };
  };
  return { impl, calls };
}

const PROJECT = 'abcdefghijklmnop';

describe('probeTargets', () => {
  it('三条探针都指向本项目，且唯一的数据请求是只读 select', () => {
    const targets = probeTargets(PROJECT);
    expect(targets.map((target) => target.id)).toEqual(['project', 'migrations-read', 'query']);
    for (const target of targets) expect(target.path).toContain(PROJECT);

    const query = targets.find((target) => target.id === 'query');
    expect(query.method).toBe('POST');
    expect(query.body.query).toBe('select 1 as ok');
    // 除 query 外不许有其它写动词，避免探针本身改数据。
    expect(targets.filter((target) => target.method !== 'GET').map((t) => t.id)).toEqual(['query']);
  });
});

describe('summarize', () => {
  it('能列迁移历史时优先走 migrations 接口', () => {
    const results = [
      { id: 'project', ok: true },
      { id: 'migrations-read', ok: true },
      { id: 'query', ok: true },
    ];
    expect(summarize(results)).toBe('migrations-api');
  });

  it('只有 query 通时退到 query 传输', () => {
    const results = [
      { id: 'migrations-read', ok: false },
      { id: 'query', ok: true },
    ];
    expect(summarize(results)).toBe('query-api');
  });

  it('两条都不通时判定为 blocked（要换 token）', () => {
    const results = [
      { id: 'migrations-read', ok: false },
      { id: 'query', ok: false },
    ];
    expect(summarize(results)).toBe('blocked');
  });
});

describe('probeToken', () => {
  it('403 时把 missing_permissions 提出来，且不抛错', async () => {
    const { impl } = fakeFetch({
      [PROJECT]: { status: 200, body: { id: PROJECT } },
      '/database/migrations': {
        status: 403,
        body: { error: { missing_permissions: ['database_migrations_read'] } },
      },
      '/database/query': { status: 200, body: [{ ok: 1 }] },
    });

    const results = await probeToken({ token: 'sbp_test', projectRef: PROJECT, fetchImpl: impl });

    expect(results).toHaveLength(3);
    expect(results[0]).toMatchObject({ id: 'project', ok: true, missing: [] });
    expect(results[1]).toMatchObject({
      id: 'migrations-read',
      ok: false,
      status: 403,
      missing: ['database_migrations_read'],
    });
    expect(results[2]).toMatchObject({ id: 'query', ok: true });
    expect(summarize(results)).toBe('query-api');
  });

  it('非 JSON 响应（网关错误页）也不会让探针崩掉', async () => {
    const { impl } = fakeFetch({
      [PROJECT]: { status: 502, body: 'Bad Gateway' },
      '/database/migrations': { status: 502, body: 'Bad Gateway' },
      '/database/query': { status: 502, body: 'Bad Gateway' },
    });

    const results = await probeToken({ token: 'sbp_test', projectRef: PROJECT, fetchImpl: impl });

    expect(results).toHaveLength(3);
    expect(results[0].detail).toContain('Bad Gateway');
    expect(summarize(results)).toBe('blocked');
  });
});
