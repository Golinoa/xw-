import { describe, expect, it } from 'vitest';

import { CUSTOMER_ID_TYPE_LABEL_KEYS, CUSTOMER_ID_TYPE_ORDER } from './display';

describe('客户证件类型', () => {
  it('顺序固定为身份证 / 护照 / 其他', () => {
    expect(CUSTOMER_ID_TYPE_ORDER).toEqual(['id_card', 'passport', 'other']);
  });

  it('每种证件都有文案键', () => {
    for (const type of CUSTOMER_ID_TYPE_ORDER) {
      expect(CUSTOMER_ID_TYPE_LABEL_KEYS[type]).toMatch(/^shell\.customers\.idType/);
    }
  });
});
