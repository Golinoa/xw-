import { describe, expect, it } from 'vitest';

import {
  availableOrderActions,
  isEditable,
  ORDER_ACTION_EFFECT_KEYS,
  ORDER_ACTION_LABEL_KEYS,
  ORDER_STATUS_LABEL_KEYS,
  ORDER_STATUS_OPTIONS,
  ORDER_STATUS_TAG_COLORS,
  ORDER_TYPE_OPTIONS,
  requiresReason,
} from './order-display';

describe('订单状态与动作', () => {
  it('四种状态都有文案键与标签色', () => {
    expect(Object.keys(ORDER_STATUS_LABEL_KEYS).sort()).toEqual([
      'active',
      'booking',
      'cancelled',
      'completed',
    ]);
    expect(ORDER_STATUS_TAG_COLORS.active).toBe('blue');
    expect(ORDER_STATUS_OPTIONS.map((o) => o.value)).toEqual([
      'booking',
      'active',
      'completed',
      'cancelled',
    ]);
  });

  it('订单类型只有正式与预付两种，顺序固定', () => {
    expect(ORDER_TYPE_OPTIONS.map((o) => o.value)).toEqual(['active', 'booking']);
  });

  it('状态机只放行契约里的迁移，非法动作拿不到入口', () => {
    expect(availableOrderActions('booking')).toEqual(['confirm']);
    expect(availableOrderActions('active')).toEqual(['revert', 'lock', 'cancel']);
    expect(availableOrderActions('completed')).toEqual(['unlock']);
    expect(availableOrderActions('cancelled')).toEqual(['restore']);
  });

  it('锁团、解锁、取消必须填原因，与契约一致', () => {
    expect(requiresReason('lock')).toBe(true);
    expect(requiresReason('unlock')).toBe(true);
    expect(requiresReason('cancel')).toBe(true);
    expect(requiresReason('confirm')).toBe(false);
    expect(requiresReason('revert')).toBe(false);
    expect(requiresReason('restore')).toBe(false);
  });

  it('只有预订单与进行中可编辑，已锁团与已取消同步禁用入口', () => {
    expect(isEditable('booking')).toBe(true);
    expect(isEditable('active')).toBe(true);
    expect(isEditable('completed')).toBe(false);
    expect(isEditable('cancelled')).toBe(false);
  });

  it('每个动作都有文案键与后果说明', () => {
    for (const action of ['confirm', 'revert', 'lock', 'unlock', 'cancel', 'restore'] as const) {
      expect(ORDER_ACTION_LABEL_KEYS[action]).toMatch(/^shell\.orders\.action/);
      expect(ORDER_ACTION_EFFECT_KEYS[action]).toMatch(/^shell\.orders\.effect/);
    }
  });
});
