import type { OrderAiDraft, OrderAiFieldName, OrderAiFieldStatus } from '@erp/contracts';

import { ORDER_AI_NOTICES } from '@erp/contracts';
import { describe, expect, it } from 'vitest';

import {
  AI_FORM_FIELDS,
  AI_NOTICE_LABEL_KEYS,
  customerMatchOptions,
  deductedSummary,
  draftToPatch,
  engineLabelKey,
  hasEnoughAiCredits,
  isWarningNotice,
  missingRequiredFields,
  overwrittenFields,
  parseInsufficientDetail,
  receivableFromDraft,
  recognizedFieldCount,
  resolveAiPanelState,
  routeMatchOptions,
} from './ai-suggest';

const EMPTY: OrderAiDraft = {
  adultCount: null,
  childCount: null,
  customerName: null,
  customerPhone: null,
  departureCity: null,
  departureDate: null,
  returnDate: null,
  routeName: null,
  totalAmount: null,
  remark: null,
};

const FULL: OrderAiDraft = {
  adultCount: 2,
  childCount: 1,
  customerName: '王强',
  customerPhone: '13912345678',
  departureCity: '杭州',
  departureDate: '2026-12-20',
  returnDate: '2026-12-25',
  routeName: '云南六日游',
  totalAmount: 7500,
  remark: '客户：王强 13912345678',
};

function statuses(overrides: Partial<Record<OrderAiFieldName, OrderAiFieldStatus>> = {}) {
  const base: Record<OrderAiFieldName, OrderAiFieldStatus> = {
    adultCount: 'ok',
    childCount: 'ok',
    customerName: 'ok',
    customerPhone: 'ok',
    departureCity: 'ok',
    departureDate: 'ok',
    returnDate: 'ok',
    routeName: 'ok',
    totalAmount: 'ok',
  };
  return { ...base, ...overrides };
}

describe('draftToPatch', () => {
  it('carries only the fields the text actually contained', () => {
    expect(draftToPatch(FULL)).toEqual({
      adultCount: 2,
      childCount: 1,
      departureDate: '2026-12-20',
      returnDate: '2026-12-25',
      routeName: '云南六日游',
      remark: '客户：王强 13912345678',
    });
  });

  it('leaves null fields out instead of writing undefined', () => {
    const patch = draftToPatch(EMPTY);
    expect(patch).toEqual({});
    expect(Object.keys(patch)).toHaveLength(0);
  });

  it('never patches customer name, phone, city or total: those are not form inputs', () => {
    const patch = draftToPatch(FULL) as Record<string, unknown>;
    expect(patch.customerName).toBeUndefined();
    expect(patch.customerPhone).toBeUndefined();
    expect(patch.departureCity).toBeUndefined();
    expect(patch.totalAmount).toBeUndefined();
  });

  it('keeps a zero adult count, which is different from "not recognised"', () => {
    const patch = draftToPatch({ ...EMPTY, adultCount: 0 });
    expect(patch.adultCount).toBe(0);
  });
});

describe('overwrittenFields', () => {
  it('lists only the fields that already had a different value', () => {
    expect(
      overwrittenFields(
        { routeName: '云南六日游', remark: '新的备注', adultCount: 2 },
        { routeName: '桂林四日游', remark: '原来的备注' },
      ),
    ).toEqual(['routeName', 'remark']);
  });

  it('does not count a field that would be filled for the first time', () => {
    expect(overwrittenFields({ routeName: '云南六日游' }, {})).toEqual([]);
  });

  it('does not count an identical value', () => {
    expect(overwrittenFields({ routeName: '云南六日游' }, { routeName: '云南六日游' })).toEqual([]);
  });

  it('ignores fields the patch does not touch', () => {
    expect(overwrittenFields({}, { routeName: '桂林四日游' })).toEqual([]);
  });

  it('reports in the stable AI_FORM_FIELDS order', () => {
    const patch = { adultCount: 3, remark: 'x', routeName: 'y' };
    const current = { adultCount: 2, remark: 'z', routeName: 'w' };
    expect(overwrittenFields(patch, current)).toEqual(['adultCount', 'routeName', 'remark']);
    expect(AI_FORM_FIELDS.indexOf('adultCount')).toBeLessThan(AI_FORM_FIELDS.indexOf('remark'));
  });
});

describe('missingRequiredFields', () => {
  it('returns the fields the server would reject', () => {
    expect(missingRequiredFields(statuses({ customerName: 'required', adultCount: 'required' }))).toEqual([
      'adultCount',
      'customerName',
    ]);
  });

  it('ignores suggested fields', () => {
    expect(missingRequiredFields(statuses({ totalAmount: 'suggested', returnDate: 'suggested' }))).toEqual([]);
  });
});

describe('recognizedFieldCount', () => {
  it('counts ok fields only', () => {
    expect(recognizedFieldCount(statuses({ routeName: 'suggested', totalAmount: 'required' }))).toBe(7);
  });

  it('is zero when nothing was recognised', () => {
    const none = statuses({
      adultCount: 'required',
      childCount: 'suggested',
      customerName: 'required',
      customerPhone: 'suggested',
      departureCity: 'suggested',
      departureDate: 'suggested',
      returnDate: 'suggested',
      routeName: 'suggested',
      totalAmount: 'suggested',
    });
    expect(recognizedFieldCount(none)).toBe(0);
  });
});

describe('customerMatchOptions', () => {
  it('shows the masked phone rather than the real one', () => {
    expect(
      customerMatchOptions([
        { id: 'customer-1', name: '王强', phoneMasked: '139****5678', createdAt: '2026-11-01T00:00:00Z' },
      ]),
    ).toEqual([{ label: '王强（139****5678）', value: 'customer-1' }]);
  });

  it('returns an empty list for no candidates', () => {
    expect(customerMatchOptions([])).toEqual([]);
  });
});

describe('routeMatchOptions', () => {
  it('appends the day count when known', () => {
    expect(routeMatchOptions([{ id: 'route-1', name: '云南六日游', days: 6 }])).toEqual([
      { label: '云南六日游 · 6 天', value: '云南六日游' },
    ]);
  });

  it('falls back to the bare name when the day count is missing', () => {
    expect(routeMatchOptions([{ id: 'route-2', name: '普吉自由行', days: null }])).toEqual([
      { label: '普吉自由行', value: '普吉自由行' },
    ]);
  });

  it('uses the name as the value: orders store a name snapshot, not a route id', () => {
    const [option] = routeMatchOptions([{ id: 'route-1', name: '云南六日游', days: 6 }]);
    expect(option?.value).toBe('云南六日游');
  });
});

describe('receivableFromDraft', () => {
  it('turns the parsed total into one tour-fee line named after the route', () => {
    expect(receivableFromDraft(FULL)).toEqual({ amount: 7500, name: '云南六日游 团款' });
  });

  it('falls back to a generic line name when no route was recognised', () => {
    expect(receivableFromDraft({ ...FULL, routeName: null })).toEqual({ amount: 7500, name: '总团款' });
  });

  it('produces nothing without a positive total', () => {
    expect(receivableFromDraft({ ...FULL, totalAmount: null })).toBeNull();
    expect(receivableFromDraft({ ...FULL, totalAmount: 0 })).toBeNull();
  });
});

describe('isWarningNotice', () => {
  it('treats a dropped return date as a warning the user must act on', () => {
    expect(isWarningNotice('date_order_reversed')).toBe(true);
  });

  it('treats an existing-customer hint and a truncation as informational', () => {
    expect(isWarningNotice('customer_matched')).toBe(false);
    expect(isWarningNotice('raw_text_truncated')).toBe(false);
  });

  it('treats a model fallback as a warning: it means the model was never used', () => {
    expect(isWarningNotice('ai_rule_fallback')).toBe(true);
  });

  it('treats a missing model configuration as a warning with guidance', () => {
    expect(isWarningNotice('ai_not_configured')).toBe(true);
  });
});

describe('AI 积分与面板状态机', () => {
  it('余额足够时放行，余额不足时在提交前拦住', () => {
    expect(hasEnoughAiCredits({ balance: 10, costPerParse: 10 })).toBe(true);
    expect(hasEnoughAiCredits({ balance: 9, costPerParse: 10 })).toBe(false);
    expect(hasEnoughAiCredits(null)).toBe(true);
  });

  it('只从结构正确的 details 里解析 remaining/required', () => {
    expect(parseInsufficientDetail({ remaining: 3, required: 10 })).toEqual({
      remaining: 3,
      required: 10,
    });
    expect(parseInsufficientDetail({ remaining: '3' })).toBeNull();
    expect(parseInsufficientDetail(null)).toBeNull();
  });

  it('五态优先级：解析中 > 余额不足 > 未配置 > 失败 > 成功 > 空闲', () => {
    expect(
      resolveAiPanelState({
        analyzing: true,
        failed: 'boom',
        insufficient: { remaining: 0, required: 10 },
        noticeNotConfigured: true,
        hasResult: true,
      }),
    ).toBe('analyzing');
    expect(
      resolveAiPanelState({
        analyzing: false,
        failed: '',
        insufficient: { remaining: 0, required: 10 },
        noticeNotConfigured: true,
        hasResult: true,
      }),
    ).toBe('insufficient');
    expect(
      resolveAiPanelState({
        analyzing: false,
        failed: '',
        insufficient: null,
        noticeNotConfigured: true,
        hasResult: true,
      }),
    ).toBe('not-configured');
    expect(
      resolveAiPanelState({
        analyzing: false,
        failed: 'err',
        insufficient: null,
        noticeNotConfigured: false,
        hasResult: false,
      }),
    ).toBe('failure');
    expect(
      resolveAiPanelState({
        analyzing: false,
        failed: '',
        insufficient: null,
        noticeNotConfigured: false,
        hasResult: true,
      }),
    ).toBe('success');
    expect(
      resolveAiPanelState({
        analyzing: false,
        failed: '',
        insufficient: null,
        noticeNotConfigured: false,
        hasResult: false,
      }),
    ).toBe('idle');
  });

  it('只有真正扣了分才显示积分回执', () => {
    expect(deductedSummary({ cost: 10, deducted: 10, balanceAfter: 90 })).toEqual({
      deducted: 10,
      balanceAfter: 90,
    });
    expect(deductedSummary({ cost: 10, deducted: 0, balanceAfter: 100 })).toBeNull();
    expect(deductedSummary(null)).toBeNull();
  });
});

describe('引擎回执与提示文案', () => {
  it('llm 走模型文案，heuristic 走本地规则文案', () => {
    expect(engineLabelKey('llm')).toBe('business-orders.createOrder.aiEngineLlm');
    expect(engineLabelKey('heuristic')).toBe('business-orders.createOrder.aiEngineHeuristic');
  });

  it('每一种 notice 都有文案键，不许渲染成裸键', () => {
    for (const notice of ORDER_AI_NOTICES) {
      expect(AI_NOTICE_LABEL_KEYS[notice]).toMatch(/^business-orders\.createOrder\.ai/);
    }
  });
});
