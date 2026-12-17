import { describe, expect, it, vi } from 'vitest';
import type { RestClient } from './rest-client';
import { loadMemberDisplayNames, toNumber } from './member-names';

const ORG = 'a0000000-0000-4000-8000-000000000001';

interface RestCall {
  path: string;
  init: unknown;
}

/** 只用到 rest()；其余两个方法这些函数不碰。 */
function stubClient(result: unknown): { calls: RestCall[]; client: RestClient } {
  const calls: RestCall[] = [];
  const rest = vi.fn(async (path: string, init?: unknown) => {
    calls.push({ path, init });
    return result;
  });
  return { calls, client: { rest } as unknown as RestClient };
}

function failingClient(): { calls: RestCall[]; client: RestClient } {
  const calls: RestCall[] = [];
  const rest = vi.fn(async (path: string, init?: unknown) => {
    calls.push({ path, init });
    throw new Error('Supabase request failed (500)');
  });
  return { calls, client: { rest } as unknown as RestClient };
}

describe('loadMemberDisplayNames', () => {
  it('asks the RPC once and keeps only the requested member ids', async () => {
    const { calls, client } = stubClient([
      { user_id: 'aaaaaaaa-1111-4111-8111-111111111111', display_name: 'Ana' },
      { user_id: 'bbbbbbbb-2222-4222-8222-222222222222', display_name: 'Bo' },
      { user_id: 'cccccccc-3333-4333-8333-333333333333', display_name: 'Unrelated' },
    ]);
    const names = await loadMemberDisplayNames(client, ORG, [
      'aaaaaaaa-1111-4111-8111-111111111111',
      null,
      undefined,
      'bbbbbbbb-2222-4222-8222-222222222222',
    ]);
    expect(calls).toEqual([
      { path: 'rpc/list_member_display_names', init: { organizationId: ORG } },
    ]);
    expect(Array.from(names.entries())).toEqual([
      ['aaaaaaaa-1111-4111-8111-111111111111', 'Ana'],
      ['bbbbbbbb-2222-4222-8222-222222222222', 'Bo'],
    ]);
    expect(names.has('cccccccc-3333-4333-8333-333333333333')).toBe(false);
  });

  it('collapses duplicate ids so repeated created_by values do not multiply the map', async () => {
    const { calls, client } = stubClient([
      { user_id: 'aaaaaaaa-1111-4111-8111-111111111111', display_name: 'Ana' },
    ]);
    const names = await loadMemberDisplayNames(client, ORG, [
      'aaaaaaaa-1111-4111-8111-111111111111',
      'aaaaaaaa-1111-4111-8111-111111111111',
      'aaaaaaaa-1111-4111-8111-111111111111',
    ]);
    expect(calls).toHaveLength(1);
    expect(names.size).toBe(1);
    expect(names.get('aaaaaaaa-1111-4111-8111-111111111111')).toBe('Ana');
  });

  it('falls back to the first eight id characters when the profile has no display name', async () => {
    const { client } = stubClient([
      { user_id: 'dddddddd-4444-4444-8444-444444444444', display_name: null },
    ]);
    const names = await loadMemberDisplayNames(client, ORG, [
      'dddddddd-4444-4444-8444-444444444444',
    ]);
    expect(names.get('dddddddd-4444-4444-8444-444444444444')).toBe('dddddddd');
  });

  it('skips the RPC entirely when no row carries a creator id', async () => {
    const { calls, client } = stubClient([]);
    const names = await loadMemberDisplayNames(client, ORG, [null, undefined]);
    expect(calls).toEqual([]);
    expect(names.size).toBe(0);
  });

  it('returns an empty map instead of throwing when the RPC fails', async () => {
    const { calls, client } = failingClient();
    const names = await loadMemberDisplayNames(client, ORG, [
      'eeeeeeee-5555-4555-8555-555555555555',
    ]);
    expect(calls).toHaveLength(1);
    expect(names.size).toBe(0);
  });

  it('tolerates a null RPC body', async () => {
    const { client } = stubClient(null);
    const names = await loadMemberDisplayNames(client, ORG, [
      'ffffffff-6666-4666-8666-666666666666',
    ]);
    expect(names.size).toBe(0);
  });
});

describe('toNumber', () => {
  it('maps null and undefined aggregates to zero', () => {
    expect(toNumber(null)).toBe(0);
    expect(toNumber(undefined)).toBe(0);
  });

  it('passes numbers through and parses numeric strings from PostgREST', () => {
    expect(toNumber(12.5)).toBe(12.5);
    expect(toNumber(7)).toBe(7);
    expect(toNumber('42')).toBe(42);
    expect(toNumber('0.5')).toBe(0.5);
  });

  it('returns zero for values that do not parse to a finite number', () => {
    expect(toNumber('not-a-number')).toBe(0);
    expect(toNumber('')).toBe(0);
  });
});
