import { describe, expect, it } from 'vitest';
import type { ApiEnvironment } from '../../middleware/auth';
import { orderAiSuggester, parseOrderText, ruleBasedSuggester } from './order-ai-service';

describe('parseOrderText date handling', () => {
  it('drops a date whose month or day is out of range', () => {
    const parsed = parseOrderText('出发 2026-13-05 返程 2026-12-32');

    expect(parsed.draft.departureDate).toBeNull();
    expect(parsed.draft.returnDate).toBeNull();
  });

  it('leaves both dates empty when the labels carry no date', () => {
    const parsed = parseOrderText('客户 王先生 出发 待定 返程 待定');

    expect(parsed.draft.departureDate).toBeNull();
    expect(parsed.draft.returnDate).toBeNull();
    expect(parsed.draft.customerName).toBe('王先生');
  });

  it('uses the first and last unlabelled date as the travel window', () => {
    const parsed = parseOrderText('订单 2026-12-20 至 2026-12-25 云南六日游');

    expect(parsed.draft.departureDate).toBe('2026-12-20');
    expect(parsed.draft.returnDate).toBe('2026-12-25');
    expect(parsed.draft.routeName).toBe('云南六日游');
  });

  it('picks the remaining date when the labelled departure is not the first date', () => {
    const parsed = parseOrderText('出发 2026-12-20 之前 2026-12-10 就已经确认');

    expect(parsed.draft.departureDate).toBe('2026-12-20');
    expect(parsed.draft.returnDate).toBeNull();
    expect(parsed.notices).toContain('date_order_reversed');
  });

  it('leaves the return date empty when every date equals the departure', () => {
    const parsed = parseOrderText('出发 2026-12-20 号 2026-12-20 也确认');

    expect(parsed.draft.departureDate).toBe('2026-12-20');
    expect(parsed.draft.returnDate).toBeNull();
    expect(parsed.notices).toEqual([]);
  });

  it('ignores a return date earlier than departure and says why', () => {
    const parsed = parseOrderText('出发 2026-12-25 返程 2026-12-20 云南六日游');

    expect(parsed.draft.departureDate).toBe('2026-12-25');
    expect(parsed.draft.returnDate).toBeNull();
    expect(parsed.notices).toContain('date_order_reversed');
  });
});

describe('parseOrderText amount handling', () => {
  it('reads an amount with currency sign and thousands separators', () => {
    const parsed = parseOrderText('报价：¥7,500.00 云南六日游');

    expect(parsed.draft.totalAmount).toBe(7500);
  });

  it('drops an amount above the money contract limit', () => {
    const parsed = parseOrderText('总价 1,000,000,000,000 云南六日游');

    expect(parsed.draft.totalAmount).toBeNull();
  });
});

describe('parseOrderText counts', () => {
  it('reads the labelled adult and child counts', () => {
    const parsed = parseOrderText('成人：3 儿童：2 云南六日游');

    expect(parsed.draft.adultCount).toBe(3);
    expect(parsed.draft.childCount).toBe(2);
  });

  it('reads the 人数 wording for both counts', () => {
    const parsed = parseOrderText('成人人数 4 儿童人数 1 云南六日游');

    expect(parsed.draft.adultCount).toBe(4);
    expect(parsed.draft.childCount).toBe(1);
  });

  it('reads the short 大 / 小 wording', () => {
    const parsed = parseOrderText('2大1小 云南六日游');

    expect(parsed.draft.adultCount).toBe(2);
    expect(parsed.draft.childCount).toBe(1);
  });
});

describe('orderAiSuggester', () => {
  it('falls back to the rule based parser when the environment has no override', () => {
    const suggester = orderAiSuggester({} as ApiEnvironment['Bindings']);

    expect(suggester).toBe(ruleBasedSuggester);
  });

  it('returns the injected suggester as is', () => {
    const injected = {
      suggest: async () => parseOrderText('云南六日游'),
    };

    expect(
      orderAiSuggester({ ORDER_AI_SUGGESTER: injected } as unknown as ApiEnvironment['Bindings']),
    ).toBe(injected);
  });

  it('parses through the default binding', async () => {
    const parsed = await ruleBasedSuggester.suggest({
      rawText: '客户：王强 13912345678 云南六日游 2 成人',
      organizationId: 'org-alpha',
    });

    expect(parsed.draft.customerName).toBe('王强');
    expect(parsed.draft.customerPhone).toBe('13912345678');
    expect(parsed.draft.adultCount).toBe(2);
  });
});
