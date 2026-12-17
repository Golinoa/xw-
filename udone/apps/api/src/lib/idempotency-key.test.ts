import { describe, expect, it } from 'vitest';
import { idempotencyScope, requestFingerprint, resolveCaller, sha256Hex } from './idempotency-key';
import { signAccessToken } from './jwt';

const SECRET = 'fixture-jwt-secret';

describe('sha256Hex', () => {
  it('returns the lowercase hex digest of the exact bytes', async () => {
    await expect(sha256Hex('abc')).resolves.toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    );
  });

  it('distinguishes two bodies that differ only in key order', async () => {
    // 指纹只对原始文本哈希，不解析 JSON。顺序不同就是不同的请求——
    // 这是刻意的：宁可让客户端换 key，也不要在服务端猜「这两个 body 算同一个」。
    await expect(requestFingerprint('{"a":1,"b":2}')).resolves.toBe(
      await sha256Hex('{"a":1,"b":2}'),
    );
    expect(await requestFingerprint('{"a":1,"b":2}')).not.toBe(
      await requestFingerprint('{"b":2,"a":1}'),
    );
  });
});

describe('resolveCaller', () => {
  it('uses the anonymous namespace when no Authorization header is present', async () => {
    await expect(resolveCaller(undefined, SECRET)).resolves.toEqual({
      storageKey: 'anonymous',
      subject: undefined,
    });
  });

  it('derives the namespace from the verified sub, not from the token bytes', async () => {
    const before = await signAccessToken({ subject: 'user-1', secret: SECRET });
    const after = await signAccessToken({ subject: 'user-1', secret: SECRET, sessionId: 's-2' });
    expect(before).not.toBe(after);

    await expect(resolveCaller(`Bearer ${before}`, SECRET)).resolves.toEqual({
      storageKey: 'user:user-1',
      subject: 'user-1',
    });
    // 令牌刷新后仍落在同一格：这才是「重试不重复执行」该成立的那一段。
    await expect(resolveCaller(`Bearer ${after}`, SECRET)).resolves.toEqual({
      storageKey: 'user:user-1',
      subject: 'user-1',
    });
  });

  it('falls back to hashing the whole header when the scheme is not Bearer', async () => {
    // 有令牌但不是 Bearer：认不出调用者，只能退化成令牌哈希。命名空间仍在
    // 调用者之间隔离，只是同一个人的下一次刷新会换一格。
    const header = 'Basic dXNlcjpwYXNz';
    await expect(resolveCaller(header, SECRET)).resolves.toEqual({
      storageKey: `token:${await sha256Hex(header)}`,
      subject: undefined,
    });
  });

  it('falls back to hashing the token when no JWT secret is configured', async () => {
    const token = await signAccessToken({ subject: 'user-1', secret: SECRET });
    const header = `Bearer ${token}`;

    await expect(resolveCaller(header, undefined)).resolves.toEqual({
      storageKey: `token:${await sha256Hex(header)}`,
      subject: undefined,
    });
  });

  it('falls back to hashing when the signature does not verify', async () => {
    const forged = await signAccessToken({ subject: 'user-1', secret: 'not-the-secret' });
    const header = `Bearer ${forged}`;

    // 伪造者只能污染自己那一格，不会命中 user:user-1。
    await expect(resolveCaller(header, SECRET)).resolves.toEqual({
      storageKey: `token:${await sha256Hex(header)}`,
      subject: undefined,
    });
  });
});

describe('idempotencyScope', () => {
  it('joins caller, organization, method and path with colons', () => {
    expect(
      idempotencyScope({
        caller: 'user:user-1',
        organizationId: 'org-1',
        method: 'post',
        path: '/api/v1/ops/customers',
      }),
    ).toBe('user:user-1:org-1:POST:/api/v1/ops/customers');
  });

  it('records a missing organization as a dash instead of dropping the column', () => {
    expect(
      idempotencyScope({
        caller: 'anonymous',
        organizationId: undefined,
        method: 'PATCH',
        path: '/api/orders/o-1',
      }),
    ).toBe('anonymous:-:PATCH:/api/orders/o-1');
  });
});
