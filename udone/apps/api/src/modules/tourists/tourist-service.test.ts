import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ApiEnvironment } from '../../middleware/auth';
import { RestRequestError } from '../../lib/rest-client';
import {
  TouristDocumentConflictError,
  createSupabaseTouristRepository,
  touristRepository,
} from './tourist-service';

const ORG = 'd0000000-0000-4000-8000-000000000001';
const ORDER = 'd0000000-0000-4000-8000-0000000000a1';
const TOURIST = 'd0000000-0000-4000-8000-0000000000b1';

const env = {
  SUPABASE_PUBLISHABLE_KEY: 'publishable-key',
  SUPABASE_URL: 'https://example.supabase.co',
} as ApiEnvironment['Bindings'];

interface StubResponse {
  body: unknown;
  status?: number;
  headers?: Record<string, string>;
}
interface FetchCall {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: Record<string, unknown> | undefined;
}

function stubFetch(responses: StubResponse[]): { calls: FetchCall[] } {
  const queue = [...responses];
  const calls: FetchCall[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({
        url: String(input),
        method: (init?.method ?? 'GET').toUpperCase(),
        headers: { ...((init?.headers ?? {}) as Record<string, string>) },
        body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
      });
      const next = queue.shift();
      if (!next) throw new Error('unexpected fetch: ' + String(input));
      return new Response(JSON.stringify(next.body), {
        headers: { 'Content-Type': 'application/json', ...(next.headers ?? {}) },
        status: next.status ?? 200,
      });
    }),
  );
  return { calls };
}

const row = {
  id: TOURIST,
  name: '张一',
  phone: '13800000101',
  document_type: 'id_card',
  document_number: '110101199001011234',
  person_type: 'adult',
  age: 36,
  gender: 'male',
  remark: '素食',
  created_at: '2026-11-16T00:00:00Z',
  updated_at: '2026-11-16T00:00:00Z',
};

/** 只填了必填项的行：可选列在库里是 null，接口上必须消失而不是变成 null。 */
const sparseRow = {
  ...row,
  id: 'd0000000-0000-4000-8000-0000000000b2',
  name: '张二',
  phone: null,
  document_type: null,
  document_number: '',
  age: null,
  remark: null,
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('tourist repository readRoster', () => {
  it('returns null when the order is not visible', async () => {
    const { calls } = stubFetch([{ body: [] }]);
    const roster = await createSupabaseTouristRepository(env, 'token-abc').readRoster(ORG, ORDER);
    expect(roster).toBeNull();
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe(
      'https://example.supabase.co/rest/v1/orders?organization_id=eq.' +
        ORG +
        '&id=eq.' +
        ORDER +
        '&select=adult_count,child_count',
    );
  });

  it('reads the roster and the declared counts in one pass', async () => {
    const { calls } = stubFetch([
      { body: [{ adult_count: 2, child_count: 1 }] },
      { body: [row, sparseRow] },
    ]);
    const roster = await createSupabaseTouristRepository(env, 'token-abc').readRoster(ORG, ORDER);
    expect(calls[1].url).toBe(
      'https://example.supabase.co/rest/v1/tourists?organization_id=eq.' +
        ORG +
        '&order_id=eq.' +
        ORDER +
        '&select=id,name,phone,document_type,document_number,person_type,age,gender,remark,created_at,updated_at&order=created_at.asc',
    );
    expect(roster?.declared).toEqual({ adultCount: 2, childCount: 1 });
    expect(roster?.items[0]).toEqual({
      id: TOURIST,
      name: '张一',
      phone: '13800000101',
      documentType: 'id_card',
      documentNumber: '110101199001011234',
      personType: 'adult',
      age: 36,
      gender: 'male',
      remark: '素食',
      createdAt: '2026-11-16T00:00:00Z',
      updatedAt: '2026-11-16T00:00:00Z',
    });
    // null 与空串都从返回体里消失；年龄段缺失时不留 age: undefined 之外的痕迹。
    expect(roster?.items[1]).toEqual({
      id: 'd0000000-0000-4000-8000-0000000000b2',
      name: '张二',
      personType: 'adult',
      gender: 'male',
      createdAt: '2026-11-16T00:00:00Z',
      updatedAt: '2026-11-16T00:00:00Z',
    });
  });
});

describe('tourist repository create', () => {
  it('posts every column including the defaults', async () => {
    const { calls } = stubFetch([{ body: [row] }]);
    const created = await createSupabaseTouristRepository(env, 'token-abc').create(ORG, ORDER, {
      name: '张一',
      phone: '13800000101',
      documentType: 'id_card',
      documentNumber: '110101199001011234',
      personType: 'adult',
      age: 36,
      gender: 'male',
      remark: '素食',
    });
    expect(calls[0].url).toBe('https://example.supabase.co/rest/v1/tourists');
    expect(calls[0].method).toBe('POST');
    expect(calls[0].headers.prefer).toBe('return=representation');
    expect(calls[0].body).toEqual({
      organization_id: ORG,
      order_id: ORDER,
      name: '张一',
      phone: '13800000101',
      document_type: 'id_card',
      document_number: '110101199001011234',
      person_type: 'adult',
      age: 36,
      gender: 'male',
      remark: '素食',
    });
    expect(created).toMatchObject({ id: TOURIST, personType: 'adult', gender: 'male' });
  });

  it('nulls the optional columns and defaults the gender when only the two required fields are given', async () => {
    const { calls } = stubFetch([{ body: [row] }]);
    await createSupabaseTouristRepository(env, 'token-abc').create(ORG, ORDER, {
      name: '张一',
      personType: 'child',
    });
    expect(calls[0].body).toEqual({
      organization_id: ORG,
      order_id: ORDER,
      name: '张一',
      phone: null,
      document_type: null,
      document_number: null,
      person_type: 'child',
      age: null,
      gender: 'unknown',
      remark: null,
    });
  });

  it('maps a document clash to TouristDocumentConflictError', async () => {
    stubFetch([{ body: { code: '23505', message: 'duplicate key value' }, status: 409 }]);
    await expect(
      createSupabaseTouristRepository(env, 'token-abc').create(ORG, ORDER, {
        name: '张一',
        personType: 'adult',
      }),
    ).rejects.toBeInstanceOf(TouristDocumentConflictError);
  });

  it('rethrows upstream failures that are not conflicts', async () => {
    stubFetch([{ body: { code: '42501', message: 'permission denied' }, status: 403 }]);
    const error = await createSupabaseTouristRepository(env, 'token-abc')
      .create(ORG, ORDER, { name: '张一', personType: 'adult' })
      .catch((cause: unknown) => cause);
    expect(error).toBeInstanceOf(RestRequestError);
    expect((error as RestRequestError).status).toBe(403);
  });

  it('rejects when PostgREST returns no row', async () => {
    stubFetch([{ body: [] }]);
    await expect(
      createSupabaseTouristRepository(env, 'token-abc').create(ORG, ORDER, {
        name: '张一',
        personType: 'adult',
      }),
    ).rejects.toThrow('Tourist creation returned no row');
  });
});

describe('tourist repository update', () => {
  it('patches only the provided columns plus updated_at', async () => {
    const { calls } = stubFetch([{ body: [row] }]);
    const updated = await createSupabaseTouristRepository(env, 'token-abc').update(
      ORG,
      ORDER,
      TOURIST,
      { age: 37, remark: null },
    );
    expect(calls[0].url).toBe(
      'https://example.supabase.co/rest/v1/tourists?organization_id=eq.' +
        ORG +
        '&order_id=eq.' +
        ORDER +
        '&id=eq.' +
        TOURIST,
    );
    expect(calls[0].method).toBe('PATCH');
    expect(calls[0].body).toMatchObject({ age: 37, remark: null });
    expect(Object.keys(calls[0].body ?? {}).sort()).toEqual(['age', 'remark', 'updated_at']);
    expect(updated).toMatchObject({ id: TOURIST });
  });

  it('sends every column when the patch is complete', async () => {
    const { calls } = stubFetch([{ body: [row] }]);
    await createSupabaseTouristRepository(env, 'token-abc').update(ORG, ORDER, TOURIST, {
      name: '张一',
      phone: '13800000101',
      documentType: 'passport',
      documentNumber: 'E12345678',
      personType: 'child',
      age: 8,
      gender: 'female',
      remark: '需要儿童餐',
    });
    expect(calls[0].body).toMatchObject({
      name: '张一',
      phone: '13800000101',
      document_type: 'passport',
      document_number: 'E12345678',
      person_type: 'child',
      age: 8,
      gender: 'female',
      remark: '需要儿童餐',
    });
  });

  it('returns null when the tourist is gone', async () => {
    stubFetch([{ body: [] }]);
    expect(
      await createSupabaseTouristRepository(env, 'token-abc').update(ORG, ORDER, TOURIST, {}),
    ).toBeNull();
  });

  it('maps a document clash to TouristDocumentConflictError', async () => {
    stubFetch([{ body: { code: '23505', message: 'duplicate key value' }, status: 409 }]);
    await expect(
      createSupabaseTouristRepository(env, 'token-abc').update(ORG, ORDER, TOURIST, {
        documentNumber: '110101199001011234',
      }),
    ).rejects.toBeInstanceOf(TouristDocumentConflictError);
  });

  it('rethrows upstream failures that are not conflicts', async () => {
    stubFetch([{ body: { code: '42501', message: 'permission denied' }, status: 500 }]);
    const error = await createSupabaseTouristRepository(env, 'token-abc')
      .update(ORG, ORDER, TOURIST, { name: '张一' })
      .catch((cause: unknown) => cause);
    expect(error).toBeInstanceOf(RestRequestError);
    expect((error as RestRequestError).status).toBe(500);
  });
});

describe('tourist repository remove', () => {
  it('answers true when the delete returns the row', async () => {
    const { calls } = stubFetch([{ body: [{ id: TOURIST }] }]);
    expect(
      await createSupabaseTouristRepository(env, 'token-abc').remove(ORG, ORDER, TOURIST),
    ).toBe(true);
    expect(calls[0].method).toBe('DELETE');
    expect(calls[0].url).toBe(
      'https://example.supabase.co/rest/v1/tourists?organization_id=eq.' +
        ORG +
        '&order_id=eq.' +
        ORDER +
        '&id=eq.' +
        TOURIST,
    );
    expect(calls[0].headers.prefer).toBe('return=representation');
  });

  it('answers false when nothing was deleted', async () => {
    stubFetch([{ body: [] }]);
    expect(
      await createSupabaseTouristRepository(env, 'token-abc').remove(ORG, ORDER, TOURIST),
    ).toBe(false);
  });
});

describe('tourist repository listDocuments', () => {
  it('lists only rows that carry a normalized document number', async () => {
    const { calls } = stubFetch([
      {
        body: [
          {
            name: '张一',
            document_type: 'id_card',
            normalized_document_number: '110101199001011234',
          },
        ],
      },
    ]);
    const documents = await createSupabaseTouristRepository(env, 'token-abc').listDocuments(
      ORG,
      ORDER,
    );
    expect(calls[0].url).toBe(
      'https://example.supabase.co/rest/v1/tourists?organization_id=eq.' +
        ORG +
        '&order_id=eq.' +
        ORDER +
        '&select=name,document_type,normalized_document_number&normalized_document_number=not.is.null',
    );
    expect(documents).toEqual([
      {
        name: '张一',
        documentType: 'id_card',
        normalizedDocumentNumber: '110101199001011234',
      },
    ]);
  });
});

describe('tourist repository importRows', () => {
  it('sends the parsed rows to the transactional RPC', async () => {
    const { calls } = stubFetch([{ body: [{ inserted_count: 2, deleted_count: 5 }] }]);
    const written = await createSupabaseTouristRepository(env, 'token-abc').importRows(
      ORG,
      ORDER,
      // overwrite 是旧版导入口径，契约只声明 append/replace，此处刻意越界验证原样透传
      'overwrite' as never,
      [
        { line: 2, name: '张一', phone: '13800000101', personType: 'adult', gender: 'male' },
        {
          line: 3,
          name: '张二',
          documentType: 'passport',
          documentNumber: 'E12345678',
          personType: 'child',
          age: 8,
          gender: 'female',
          remark: '儿童餐',
        },
      ],
    );
    expect(calls[0].url).toBe('https://example.supabase.co/rest/v1/rpc/import_tourists');
    expect(calls[0].method).toBe('POST');
    expect(calls[0].body).toEqual({
      requested_order_id: ORDER,
      requested_mode: 'overwrite',
      requested_rows: [
        {
          name: '张一',
          phone: '13800000101',
          document_type: null,
          document_number: null,
          person_type: 'adult',
          age: null,
          gender: 'male',
          remark: null,
        },
        {
          name: '张二',
          phone: null,
          document_type: 'passport',
          document_number: 'E12345678',
          person_type: 'child',
          age: 8,
          gender: 'female',
          remark: '儿童餐',
        },
      ],
    });
    expect(written).toEqual({ inserted: 2, deleted: 5 });
  });

  it('falls back to zeros when the RPC returns no row', async () => {
    stubFetch([{ body: [] }]);
    const written = await createSupabaseTouristRepository(env, 'token-abc').importRows(
      ORG,
      ORDER,
      'append',
      [],
    );
    expect(written).toEqual({ inserted: 0, deleted: 0 });
  });
});

describe('touristRepository binding', () => {
  it('uses the injected repository when the environment provides one', () => {
    const injected = { readRoster: vi.fn() } as never;
    expect(touristRepository({ TOURIST_REPOSITORY: injected } as never, 'token-abc')).toBe(
      injected,
    );
  });

  it('falls back to the Supabase implementation when nothing is injected', () => {
    const repository = touristRepository(env, 'token-abc');
    expect(typeof repository.importRows).toBe('function');
    expect(typeof repository.listDocuments).toBe('function');
  });
});
