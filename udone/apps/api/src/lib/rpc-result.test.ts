import { describe, expect, it } from 'vitest';
import { firstRpcRow } from './rpc-result';

describe('firstRpcRow', () => {
  it('把 RETURNS TABLE 的数组取第一行', () => {
    expect(firstRpcRow([{ status: 'updated' }])).toEqual({ status: 'updated' });
  });

  it('把 RETURNS jsonb 的对象原样返回（线上事故：当数组取下标会得到 undefined）', () => {
    expect(firstRpcRow({ status: 'updated', registration_status: 'confirmed' })).toEqual({
      status: 'updated',
      registration_status: 'confirmed',
    });
  });

  it('空数组与 null 都收敛成 null', () => {
    expect(firstRpcRow([])).toBeNull();
    expect(firstRpcRow(null)).toBeNull();
    expect(firstRpcRow(undefined)).toBeNull();
  });
});
