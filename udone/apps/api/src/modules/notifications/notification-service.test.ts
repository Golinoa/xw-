import { afterEach, describe, expect, it, vi } from 'vitest';
import { notificationRepository } from './notification-service';

const ORG = 'a0000000-0000-4000-8000-000000000001';
const USER = 'a1000000-0000-4000-8000-000000000001';

const environment = {
  SUPABASE_URL: 'https://fixture.supabase.co',
  SUPABASE_PUBLISHABLE_KEY: 'fixture-publishable-key',
};

function json(body: unknown, status = 200, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  });
}

afterEach(() => vi.unstubAllGlobals());

describe('notification repository', () => {
  /**
   * 线上症状：点「标记已读」弹「服务暂时不可用」。
   *
   * PostgREST 的 PATCH 默认 `Prefer: return=minimal`，回 204 + 空 body；
   * 不显式要 representation 时 `rows` 是 undefined，读 `.length` 抛 TypeError → 500。
   * 这条用例把「必须发 Prefer: return=representation」钉死。
   */
  it('asks PostgREST to return the updated rows when marking notifications read', async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(json([{ id: 'n1' }, { id: 'n2' }]));
    vi.stubGlobal('fetch', fetcher);

    await expect(
      notificationRepository(environment, 'jwt').markRead(['n1', 'n2'], ORG, USER),
    ).resolves.toBe(2);

    const [url, init] = fetcher.mock.calls[0] as [string, RequestInit];
    expect(String(url)).toContain('/rest/v1/notifications?');
    expect(init.method).toBe('PATCH');
    const headers = new Headers(init.headers);
    expect(headers.get('Prefer')).toBe('return=representation');
    expect(headers.get('X-Organization-ID')).toBe(ORG);
    expect(String(url)).toContain(`organization_id=eq.${ORG}`);
    expect(String(url)).toContain(`recipient_id=eq.${USER}`);
    expect(String(url)).toContain('read_at=is.null');
    expect(JSON.parse(String(init.body))).toEqual({ read_at: expect.any(String) });
  });

  it('reports how many rows a no-op mark-read touched', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(json([])));
    await expect(
      notificationRepository(environment, 'jwt').markRead(['n9'], ORG, USER),
    ).resolves.toBe(0);
  });

  it('marks all unread notifications read in one PATCH with return=representation', async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(json([{ id: 'n1' }, { id: 'n2' }, { id: 'n3' }]));
    vi.stubGlobal('fetch', fetcher);

    await expect(notificationRepository(environment, 'jwt').markAllRead(ORG, USER)).resolves.toBe(
      3,
    );

    const [url, init] = fetcher.mock.calls[0] as [string, RequestInit];
    expect(String(url)).toContain('/rest/v1/notifications?');
    expect(init.method).toBe('PATCH');
    const headers = new Headers(init.headers);
    expect(headers.get('Prefer')).toBe('return=representation');
    expect(headers.get('X-Organization-ID')).toBe(ORG);
    const parsed = new URL(String(url));
    expect(parsed.searchParams.get('organization_id')).toBe(`eq.${ORG}`);
    expect(parsed.searchParams.get('recipient_id')).toBe(`eq.${USER}`);
    expect(parsed.searchParams.get('read_at')).toBe('is.null');
    expect(parsed.searchParams.get('id')).toBeNull();
    expect(JSON.parse(String(init.body))).toEqual({ read_at: expect.any(String) });
  });

  it('reports 0 when there is nothing unread to mark', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(json([])));
    await expect(notificationRepository(environment, 'jwt').markAllRead(ORG, USER)).resolves.toBe(
      0,
    );
  });

  it('lists only the caller rows with the requested paging and ordering', async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(
      json(
        [
          {
            id: 'n1',
            notification_type: 'application_approved',
            title: '申请已通过',
            body: '收款申请 ¥3000 已审批通过',
            entity_type: 'finance_application',
            entity_id: 'app-1',
            read_at: '2026-11-20T00:00:00Z',
            created_at: '2026-11-19T00:00:00Z',
          },
        ],
        200,
        { 'Content-Range': '0-0/1' },
      ),
    );
    vi.stubGlobal('fetch', fetcher);

    const page = await notificationRepository(environment, 'jwt').list(
      { page: 2, pageSize: 15, sort: 'createdAt', order: 'desc', unreadOnly: true },
      ORG,
      USER,
    );

    expect(page.total).toBe(1);
    expect(page.items[0]).toMatchObject({
      id: 'n1',
      type: 'application_approved',
      read: true,
      entityType: 'finance_application',
    });
    const url = String(fetcher.mock.calls[0]?.[0]);
    expect(url).toContain('limit=15');
    expect(url).toContain('offset=15');
    expect(url).toContain('order=created_at.desc');
    expect(url).toContain('read_at=is.null');
  });

  it('reads the unread total from Content-Range instead of counting rows', async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(json([{ id: 'n1' }], 200, { 'Content-Range': '0-0/7' }));
    vi.stubGlobal('fetch', fetcher);

    await expect(notificationRepository(environment, 'jwt').unreadCount(ORG, USER)).resolves.toBe(
      7,
    );
    expect(String(fetcher.mock.calls[0]?.[0])).toContain('read_at=is.null');
  });
});
