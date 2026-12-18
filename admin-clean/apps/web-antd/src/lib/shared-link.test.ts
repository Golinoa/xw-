import { describe, expect, it } from 'vitest';

import { rewriteSharedLink, SHARED_LINK_PATHS } from './shared-link';

describe('SHARED_LINK_PATHS', () => {
  it('只登记真正对外分发的页面', () => {
    expect([...SHARED_LINK_PATHS]).toEqual(['/accept-invitation']);
  });
});

describe('rewriteSharedLink', () => {
  it('hash 路由下把路径形式的邀请链接改写成 hash 形式', () => {
    expect(
      rewriteSharedLink(
        {
          hash: '',
          origin: 'https://oms.example.test',
          pathname: '/accept-invitation',
          search: '?invitationId=abc',
        },
        true,
      ),
    ).toBe('https://oms.example.test/accept-invitation?invitationId=abc#/accept-invitation?invitationId=abc');
  });

  it('带 VITE_BASE 前缀的子目录部署同样能认出来', () => {
    expect(
      rewriteSharedLink(
        {
          hash: '',
          origin: 'https://oms.example.test',
          pathname: '/ops/accept-invitation/',
          search: '?invitationId=abc',
        },
        true,
      ),
    ).toBe('https://oms.example.test/ops/accept-invitation/?invitationId=abc#/accept-invitation?invitationId=abc');
  });

  it('web history 部署（开发环境）不改写', () => {
    expect(
      rewriteSharedLink(
        { hash: '', origin: 'http://localhost:5173', pathname: '/accept-invitation', search: '' },
        false,
      ),
    ).toBeNull();
  });

  it('已经有 hash 时不改写（Supabase 回跳令牌在 hash 里）', () => {
    expect(
      rewriteSharedLink(
        {
          hash: '#access_token=x&type=recovery',
          origin: 'https://oms.example.test',
          pathname: '/accept-invitation',
          search: '',
        },
        true,
      ),
    ).toBeNull();
  });

  it('别的页面一律不动', () => {
    expect(
      rewriteSharedLink(
        { hash: '', origin: 'https://oms.example.test', pathname: '/orders', search: '' },
        true,
      ),
    ).toBeNull();
  });

  it('根路径不会被当成邀请链接', () => {
    expect(
      rewriteSharedLink({ hash: '', origin: 'https://oms.example.test', pathname: '/', search: '' }, true),
    ).toBeNull();
  });
});
