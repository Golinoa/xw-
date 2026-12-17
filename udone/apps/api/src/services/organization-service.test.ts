import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ApiEnvironment } from '../middleware/auth';
import {
  createSupabaseOrganizationRepository,
  organizationRepository,
  type OrganizationRepository,
} from './organization-service';

const environment = {
  SUPABASE_URL: 'https://fixture.supabase.co',
  SUPABASE_PUBLISHABLE_KEY: 'fixture-publishable-key',
};

/** 只有这两个绑定参与 URL/apikey 拼装，其余字段与调用无关。 */
const bindings = environment as unknown as ApiEnvironment['Bindings'];

afterEach(() => vi.unstubAllGlobals());

describe('Supabase organization repository request context', () => {
  it('sends the verified organization and caller token when listing its members', async () => {
    // 成员列表现在是两次请求：先取成员行，再取显示名。每次都要新的 Response body。
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify([{ user_id: 'user-one', role: 'admin', status: 'active' }]), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify([{ user_id: 'user-one', display_name: '张三' }]), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      );
    vi.stubGlobal('fetch', fetcher);

    const repository = createSupabaseOrganizationRepository(environment, 'caller-token');
    await expect(repository.listMembers('org-one')).resolves.toEqual([
      { userId: 'user-one', role: 'admin', status: 'active', displayName: '张三' },
    ]);

    const headers = new Headers(fetcher.mock.calls[0][1]?.headers);
    expect(headers.get('Authorization')).toBe('Bearer caller-token');
    expect(headers.get('X-Organization-ID')).toBe('org-one');
  });

  it('omits selected organization context during membership discovery', async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(new Response('[]', { status: 200 }));
    vi.stubGlobal('fetch', fetcher);

    const repository = createSupabaseOrganizationRepository(environment, 'caller-token');
    await repository.getMemberships('user-one');

    expect(new Headers(fetcher.mock.calls[0][1]?.headers).has('X-Organization-ID')).toBe(false);
  });

  it('refuses a membership row whose organization join came back empty', async () => {
    // PostgREST 在左连接无匹配时给 organizations: null。旧写法直接读 .name 会抛
    // TypeError，整条 /api/me 变成 500；这里是显式错误，调用方能一眼看出是数据问题。
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify([{ organization_id: 'org-one', role: 'admin', organizations: null }]),
          {
            status: 200,
          },
        ),
      ),
    );

    const repository = createSupabaseOrganizationRepository(environment, 'caller-token');
    await expect(repository.getMemberships('user-one')).rejects.toThrow(
      'Organization membership has no organization',
    );
  });

  it('resolves findMembership with limit=1 and a null for a non-member', async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify([
            { organization_id: 'org-one', role: 'operator', organizations: { name: 'Org One' } },
          ]),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(new Response('[]', { status: 200 }));
    vi.stubGlobal('fetch', fetcher);
    const repository = createSupabaseOrganizationRepository(environment, 'caller-token');

    await expect(repository.findMembership('user-one', 'org-one')).resolves.toEqual({
      organizationId: 'org-one',
      organizationName: 'Org One',
      role: 'operator',
    });
    const first = String(fetcher.mock.calls[0][0]);
    expect(first).toContain('user_id=eq.user-one');
    expect(first).toContain('organization_id=eq.org-one');
    expect(first).toContain('status=eq.active');
    expect(first).toContain('limit=1');

    await expect(repository.findMembership('user-one', 'org-two')).resolves.toBeNull();
  });

  it('omits displayName for members whose display name is null', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValueOnce(
          new Response(
            JSON.stringify([
              { user_id: 'user-one', role: 'admin', status: 'active' },
              { user_id: 'user-two', role: 'finance', status: 'disabled' },
            ]),
            { status: 200 },
          ),
        )
        .mockResolvedValueOnce(
          new Response(
            JSON.stringify([
              { user_id: 'user-one', display_name: '张三' },
              { user_id: 'user-two', display_name: null },
            ]),
            { status: 200 },
          ),
        ),
    );
    const repository = createSupabaseOrganizationRepository(environment, 'caller-token');

    await expect(repository.listMembers('org-one')).resolves.toEqual([
      { userId: 'user-one', role: 'admin', status: 'active', displayName: '张三' },
      { userId: 'user-two', role: 'finance', status: 'disabled' },
    ]);
  });

  it('prefers the injected repository and only builds the Supabase one when absent', async () => {
    const stub: OrganizationRepository = {
      getMemberships: vi.fn(),
      findMembership: vi.fn(),
      listMembers: vi.fn(),
    };
    expect(
      organizationRepository({ ...bindings, ORGANIZATION_REPOSITORY: stub }, 'caller-token'),
    ).toBe(stub);

    const fetcher = vi.fn().mockResolvedValue(new Response('[]', { status: 200 }));
    vi.stubGlobal('fetch', fetcher);
    const built = organizationRepository(bindings, 'caller-token');
    await expect(built.getMemberships('user-one')).resolves.toEqual([]);
    expect(String(fetcher.mock.calls[0][0])).toContain(
      '/rest/v1/organization_members?user_id=eq.user-one',
    );
  });
});
