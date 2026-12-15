import { describe, expect, it } from 'vitest';
import {
  CustomerSourceCycleError,
  CustomerSourceParentInvalidError,
  validateSourceMove,
} from './customer-service';

const links = [
  { id: 'root-a', parent_id: null },
  { id: 'root-b', parent_id: null },
  { id: 'child-a1', parent_id: 'root-a' },
];

describe('customer source move', () => {
  it('把子来源搬到另一个根下是合法的', () => {
    expect(() => validateSourceMove(links, 'child-a1', 'root-b')).not.toThrow();
  });

  it('自引用按环处理', () => {
    expect(() => validateSourceMove(links, 'root-a', 'root-a')).toThrow(CustomerSourceCycleError);
  });

  it('父级不存在 → parent_not_found', () => {
    try {
      validateSourceMove(links, 'child-a1', 'root-missing');
      throw new Error('should have thrown');
    } catch (cause) {
      expect(cause).toBeInstanceOf(CustomerSourceParentInvalidError);
      expect((cause as CustomerSourceParentInvalidError).reason).toBe('parent_not_found');
    }
  });

  it('父级不是根 → parent_not_root（来源只有两级）', () => {
    try {
      validateSourceMove(links, 'root-b', 'child-a1');
      throw new Error('should have thrown');
    } catch (cause) {
      expect((cause as CustomerSourceParentInvalidError).reason).toBe('parent_not_root');
    }
  });

  it('自己还有子来源时不能搬家 → has_children', () => {
    try {
      validateSourceMove(links, 'root-a', 'root-b');
      throw new Error('should have thrown');
    } catch (cause) {
      expect((cause as CustomerSourceParentInvalidError).reason).toBe('has_children');
    }
  });

  it('父级链上溯回到自己 → 环（放开多级以后仍然成立）', () => {
    const deep = [
      { id: 'a', parent_id: null },
      { id: 'b', parent_id: 'a' },
      { id: 'c', parent_id: 'b' },
    ];
    // 直接构造一个已被破坏的数据：c 的父级是 b，b 的父级是 c。
    const broken = [
      { id: 'b', parent_id: 'c' },
      { id: 'c', parent_id: 'b' },
    ];
    expect(() => validateSourceMove(deep, 'c', 'b')).toThrow(CustomerSourceParentInvalidError);
    expect(() => validateSourceMove(broken, 'c', 'b')).toThrow(CustomerSourceCycleError);
  });
});
