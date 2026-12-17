import { describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import type { AuthContext } from '@erp/contracts';
import { app } from '../../index';
import type { ApiEnvironment } from '../../middleware/auth';

const identity: AuthContext = {
  userId: 'user-owner',
  organizationId: 'org-alpha',
  role: 'admin',
  sessionId: 'session-1',
  permissions: ['order.read', 'order.write'],
  dataScope: 'all',
};

const authHeaders = {
  Authorization: 'Bearer valid-token',
  'X-Organization-ID': 'org-alpha',
  'Content-Type': 'application/json',
};

function setup(rows: Array<Record<string, unknown>>) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ url: String(input), init: init ?? {} });
      return new Response(JSON.stringify(rows), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }),
  );
  const testApp = new Hono<ApiEnvironment>();
  testApp.route('/', app);
  const env = {
    SUPABASE_URL: 'https://supabase.test',
    SUPABASE_PUBLISHABLE_KEY: 'publishable-key',
    AUTH_VERIFIER: {
      verify: vi.fn().mockResolvedValue(identity),
      hasPermission: vi.fn(async (context, permission) => context.permissions.includes(permission)),
    },
  } as unknown as ApiEnvironment['Bindings'];
  return { testApp, env, calls };
}

describe('GET order itinerary day columns', () => {
  it('maps every optional column to null when the row leaves it empty', async () => {
    const { testApp, env } = setup([
      {
        id: '7f6d5a4b-3c2d-4e1f-8a9b-0c1d2e3f4a5b',
        day_index: 2,
        travel_date: null,
        description: '自由活动',
        accommodation: null,
        meals: null,
        note: null,
      },
    ]);

    const response = await testApp.request(
      '/api/orders/0b9d8c7a-6f5e-4d3c-9b1a-0f9e8d7c6b5a/itinerary',
      { headers: authHeaders },
      env,
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      days: [
        {
          id: '7f6d5a4b-3c2d-4e1f-8a9b-0c1d2e3f4a5b',
          dayIndex: 2,
          travelDate: null,
          description: '自由活动',
          accommodation: null,
          meals: null,
          note: null,
        },
      ],
    });
  });

  it('keeps every optional column when the row carries a value', async () => {
    const { testApp, env } = setup([
      {
        id: '7f6d5a4b-3c2d-4e1f-8a9b-0c1d2e3f4a5b',
        day_index: 1,
        travel_date: '2026-12-20',
        description: '抵达昆明',
        accommodation: '昆明花之城酒店',
        meals: '晚',
        note: '接机 18:00',
      },
    ]);

    const response = await testApp.request(
      '/api/orders/0b9d8c7a-6f5e-4d3c-9b1a-0f9e8d7c6b5a/itinerary',
      { headers: authHeaders },
      env,
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      days: [
        {
          id: '7f6d5a4b-3c2d-4e1f-8a9b-0c1d2e3f4a5b',
          dayIndex: 1,
          travelDate: '2026-12-20',
          description: '抵达昆明',
          accommodation: '昆明花之城酒店',
          meals: '晚',
          note: '接机 18:00',
        },
      ],
    });
  });
});
