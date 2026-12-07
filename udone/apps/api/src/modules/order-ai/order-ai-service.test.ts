import { describe, expect, it } from 'vitest';
import { ORDER_AI_FIELDS } from '@erp/contracts';
import { fieldStatuses, parseOrderText, ruleBasedSuggester } from './order-ai-service';

/**
 * 解析器的期望值全部写死。
 *
 * 这些用例是「换实现就会红」的规格：接模型也好、改正则也好，只要同一段话术还能
 * 得到同样的建议，用户看到的表单就没有变化。
 */

describe('parseOrderText', () => {
  it('recognises the §4 sample sentence end to end', () => {
    const { draft, notices } = parseOrderText(
      '客户：王强 13912345678 云南六日游 从杭州出发 出发 2026-12-20 返程 2026-12-25 2 成人 1 儿童 总价 7500',
    );

    expect(draft).toEqual({
      adultCount: 2,
      childCount: 1,
      customerName: '王强',
      customerPhone: '13912345678',
      departureCity: '杭州',
      departureDate: '2026-12-20',
      returnDate: '2026-12-25',
      routeName: '云南六日游',
      totalAmount: 7500,
      remark:
        '客户：王强 13912345678 云南六日游 从杭州出发 出发 2026-12-20 返程 2026-12-25 2 成人 1 儿童 总价 7500',
    });
    expect(notices).toEqual([]);
  });

  it('reads the 2大1小 shorthand', () => {
    const { draft } = parseOrderText('张女士 13800001111 三亚五日游 2大1小 报价 4,800.00');
    expect(draft.adultCount).toBe(2);
    expect(draft.childCount).toBe(1);
    expect(draft.customerName).toBe('张女士');
    expect(draft.totalAmount).toBe(4800);
  });

  it('reads labelled counts written after the noun', () => {
    const { draft } = parseOrderText('成人：3 人 小孩人数 2 人 桂林阳朔四日游');
    expect(draft.adultCount).toBe(3);
    expect(draft.childCount).toBe(2);
    expect(draft.routeName).toBe('桂林阳朔四日游');
  });

  it('accepts Chinese date separators', () => {
    const { draft } = parseOrderText('出发 2026年12月20日 回程 2026年12月24日');
    expect(draft.departureDate).toBe('2026-12-20');
    expect(draft.returnDate).toBe('2026-12-24');
  });

  it('falls back to first and last date when neither a departure nor a return label is present', () => {
    const { draft } = parseOrderText('厦门自由行 2026/12/01 到 2026/12/04');
    expect(draft.departureDate).toBe('2026-12-01');
    expect(draft.returnDate).toBe('2026-12-04');
  });

  it('drops a return date earlier than the departure and says so', () => {
    const { draft, notices } = parseOrderText('出发 2026-12-25 返程 2026-12-20');
    expect(draft.departureDate).toBe('2026-12-25');
    expect(draft.returnDate).toBeNull();
    expect(notices).toContain('date_order_reversed');
  });

  it('truncates an over-long remark and says so', () => {
    const long = '行程'.repeat(1200);
    const { draft, notices } = parseOrderText(long);
    expect(draft.remark).toHaveLength(2000);
    expect(notices).toContain('raw_text_truncated');
  });

  it('leaves every field null on text with nothing recognisable', () => {
    const { draft, notices } = parseOrderText('好的，回头联系');
    expect(draft).toEqual({
      adultCount: null,
      childCount: null,
      customerName: null,
      customerPhone: null,
      departureCity: null,
      departureDate: null,
      returnDate: null,
      routeName: null,
      totalAmount: null,
      remark: '好的，回头联系',
    });
    expect(notices).toEqual([]);
  });

  it('keeps the first phone number when several appear', () => {
    const { draft } = parseOrderText('联系人 13900001111，同行 13900002222');
    expect(draft.customerPhone).toBe('13900001111');
  });

  it('ignores a number that is too long to be a mobile number', () => {
    const { draft } = parseOrderText('订单号 1390000111123');
    expect(draft.customerPhone).toBeNull();
  });

  it('refuses a total amount with more than two decimals', () => {
    const { draft } = parseOrderText('总价 7500.123');
    expect(draft.totalAmount).toBeNull();
  });

  it('is a pure function: same text twice gives the same result', () => {
    const text = '出发 2026-12-20 返程 2026-12-21 2 成人';
    expect(parseOrderText(text)).toEqual(parseOrderText(text));
  });
});

describe('fieldStatuses', () => {
  it('marks a recognised field ok, a missing required one required, the rest suggested', () => {
    const statuses = fieldStatuses(parseOrderText('2 成人 云南六日游').draft);
    expect(statuses.adultCount).toBe('ok');
    expect(statuses.routeName).toBe('ok');
    expect(statuses.customerName).toBe('required');
    expect(statuses.customerPhone).toBe('suggested');
    expect(statuses.totalAmount).toBe('suggested');
  });

  it('covers exactly the contract field list', () => {
    const statuses = fieldStatuses(parseOrderText('').draft);
    expect(Object.keys(statuses).sort()).toEqual([...ORDER_AI_FIELDS].sort());
  });
});

describe('ruleBasedSuggester', () => {
  it('wraps the pure parser and ignores the organization id', async () => {
    const first = await ruleBasedSuggester.suggest({
      rawText: '2 成人',
      organizationId: 'org-alpha',
    });
    const second = await ruleBasedSuggester.suggest({
      rawText: '2 成人',
      organizationId: 'org-beta',
    });
    expect(first).toEqual(second);
    expect(first.draft.adultCount).toBe(2);
  });
});
