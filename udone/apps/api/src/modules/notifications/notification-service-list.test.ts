import { afterEach, describe, expect, it, vi } from 'vitest';
import { notificationRepository } from './notification-service';

const ORG = 'a0000000-0000-4000-8000-000000000001';
const USER = 'a1000000-0000-4000-8000-000000000001';

const environment = {
  SUPABASE_URL: 'https://fixture.supabase.co',
  SUPABASE_PUBLISHABLE_KEY: 'fixture-publishable-key',
};

afterEach(() => vi.unstubAllGlobals());

describe('notification list filter', () => {
  /**
   * 「只看未读」关掉时不能带 read_at 过滤。
   *
   * 带上去等于永远只看未读：用户点了开关页面却没有任何变化，
   * 而请求看起来完全成功。
   */
  it('omits the read_at filter when unreadOnly is off', async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(
      new Response(JSON.stringify([]), {
        status: 200,
        headers: { 'Content-Type': 'application/json', 'Content-Range': '*/0' },
      }),
    );
    vi.stubGlobal('fetch', fetcher);

    const page = await notificationRepository(environment, 'jwt').list(
      { page: 2, pageSize: 15, sort: 'createdAt', order: 'desc', unreadOnly: false },
      ORG,
      USER,
    );

    expect(page).toEqual({ items: [], total: 0, page: 2, pageSize: 15 });

    const url = new URL(String((fetcher.mock.calls[0] as unknown as [string])[0]));
    expect(url.pathname).toBe('/rest/v1/notifications');
    expect(url.searchParams.get('read_at')).toBeNull();
    expect(url.searchParams.get('order')).toBe('created_at.desc');
    // 第 2 页要从 15 开始，不能永远 offset=0。
    expect(url.searchParams.get('offset')).toBe('15');
    expect(url.searchParams.get('limit')).toBe('15');
  });
});
