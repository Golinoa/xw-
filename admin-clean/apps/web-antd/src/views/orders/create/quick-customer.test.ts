import type { CustomerSource } from '@erp/contracts';

import { describe, expect, it } from 'vitest';

import { ApiClientError } from '#/lib/api-client';

import {
  buildQuickCustomerRequest,
  describeQuickCustomerError,
  EMPTY_QUICK_CUSTOMER_DRAFT,
  normalizeQuickCustomerResult,
  quickCustomerSourceOptions,
  validateQuickCustomer,
} from './quick-customer';

const source = (id: string, parentId: null | string, name: string, isActive: boolean): CustomerSource => ({ id, isActive, name, parentId, sortOrder: 0 });

describe('quick customer helpers', () => {
  it('validates required name and optional contact fields', () => {
    expect(validateQuickCustomer(EMPTY_QUICK_CUSTOMER_DRAFT).valid).toBe(false);
    expect(validateQuickCustomer({ ...EMPTY_QUICK_CUSTOMER_DRAFT, name: ' 王强 ' }).valid).toBe(true);
    expect(validateQuickCustomer({ ...EMPTY_QUICK_CUSTOMER_DRAFT, name: '王强', phone: '12', email: 'bad' }))
      .toMatchObject({ email: 'email', phone: 'phone', valid: false });
  });

  it('builds a contract-safe request without empty optional strings', () => {
    expect(buildQuickCustomerRequest({ email: '', name: '  王强  ', phone: ' 13900000000 ', remark: '  微信 wxid_1  ', sourceId: 'src-1' }))
      .toEqual({ name: '王强', phone: '13900000000', remark: '微信 wxid_1', sourceId: 'src-1' });
    expect(buildQuickCustomerRequest({ ...EMPTY_QUICK_CUSTOMER_DRAFT, name: '李四', phone: '  ' })).toEqual({ name: '李四' });
  });

  it('flattens source options with hierarchy and disabled state', () => {
    expect(quickCustomerSourceOptions([
      source('root', null, '门店', true),
      source('child', 'root', '小红书', true),
      source('old', null, '停用来源', false),
    ], '（已停用）')).toEqual([
      { disabled: false, label: '门店', value: 'root' },
      { disabled: false, label: '门店 / 小红书', value: 'child' },
      { disabled: true, label: '停用来源（已停用）', value: 'old' },
    ]);
  });

  it('classifies duplicate, validation and generic failures', () => {
    expect(describeQuickCustomerError(new ApiClientError('CONFLICT', 'x', 409), '重复', '失败')).toBe('重复');
    expect(describeQuickCustomerError(new ApiClientError('VALIDATION_ERROR', 'x', 400), '重复', '失败')).toBe('重复');
    expect(describeQuickCustomerError(new Error('network'), '重复', '失败')).toBe('失败');
  });

  it('normalises create result and duplicate warnings', () => {
    expect(normalizeQuickCustomerResult({ customer: { id: 'c1', name: '王强' }, duplicates: [] }, '重复', '失败'))
      .toEqual({ kind: 'created', customer: { id: 'c1', name: '王强' }, duplicates: [] });
    expect(normalizeQuickCustomerResult({ customer: { id: 'c1', name: '王强' }, duplicates: [{ id: 'd1' }] }, '重复', '失败'))
      .toMatchObject({ kind: 'duplicate', message: '重复' });
    expect(normalizeQuickCustomerResult(undefined, '重复', '失败')).toEqual({ kind: 'failed', message: '失败' });
  });
});