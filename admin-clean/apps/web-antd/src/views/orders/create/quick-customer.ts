import type { CreateCustomerRequest, CustomerDuplicate, CustomerSource } from '@erp/contracts';

import { ApiClientError } from '#/lib/api-client';

export interface QuickCustomerDraft {
  email: string;
  name: string;
  phone: string;
  remark: string;
  sourceId: string | undefined;
}

export const EMPTY_QUICK_CUSTOMER_DRAFT: QuickCustomerDraft = { email: '', name: '', phone: '', remark: '', sourceId: undefined };
export const QUICK_CUSTOMER_NAME_MAX = 100;
export const QUICK_CUSTOMER_PHONE_MIN = 3;
export const QUICK_CUSTOMER_PHONE_MAX = 32;
export const QUICK_CUSTOMER_REMARK_MAX = 2000;

export interface QuickCustomerValidation {
  email: string;
  name: string;
  phone: string;
  remark: string;
  valid: boolean;
}

function trimmed(value: string | undefined): string {
  return typeof value === 'string' ? value.trim() : '';
}

export function validateQuickCustomer(draft: QuickCustomerDraft): QuickCustomerValidation {
  const name = trimmed(draft.name);
  const phone = trimmed(draft.phone);
  const email = trimmed(draft.email);
  const remark = trimmed(draft.remark);
  const emailOk = !email || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
  const phoneOk = !phone || (phone.length >= QUICK_CUSTOMER_PHONE_MIN && phone.length <= QUICK_CUSTOMER_PHONE_MAX);
  return {
    email: emailOk ? '' : 'email',
    name: name ? (name.length > QUICK_CUSTOMER_NAME_MAX ? 'nameTooLong' : '') : 'name',
    phone: phoneOk ? '' : 'phone',
    remark: remark.length > QUICK_CUSTOMER_REMARK_MAX ? 'remarkTooLong' : '',
    valid: Boolean(name) && name.length <= QUICK_CUSTOMER_NAME_MAX && phoneOk && emailOk && remark.length <= QUICK_CUSTOMER_REMARK_MAX,
  };
}

export function buildQuickCustomerRequest(draft: QuickCustomerDraft): CreateCustomerRequest {
  const name = trimmed(draft.name);
  const phone = trimmed(draft.phone);
  const email = trimmed(draft.email).toLowerCase();
  const remark = trimmed(draft.remark);
  return {
    name,
    ...(phone ? { phone } : {}),
    ...(email ? { email } : {}),
    ...(draft.sourceId ? { sourceId: draft.sourceId } : {}),
    ...(remark ? { remark } : {}),
  };
}

export interface QuickCustomerSourceOption {
  label: string;
  value: string;
  disabled: boolean;
}

export function quickCustomerSourceOptions(sources: readonly CustomerSource[], disabledSuffix: string): QuickCustomerSourceOption[] {
  const roots = sources.filter((source) => !source.parentId);
  return roots.flatMap((root) => {
    const children = sources.filter((source) => source.parentId === root.id);
    const rootLabel = root.isActive ? root.name : root.name + disabledSuffix;
    return [
      { disabled: !root.isActive, label: rootLabel, value: root.id },
      ...children.map((child) => ({
        disabled: !child.isActive || !root.isActive,
        label: rootLabel + ' / ' + (child.isActive ? child.name : child.name + disabledSuffix),
        value: child.id,
      })),
    ];
  });
}

export type QuickCustomerOutcome =
  | { customer: { id: string; name: string }; duplicates: CustomerDuplicate[]; kind: 'created'; }
  | { kind: 'duplicate'; message: string }
  | { kind: 'failed'; message: string }
  | { kind: 'invalid'; message: string };

interface QuickCustomerResult {
  customer?: { id?: unknown; name?: unknown };
  duplicates?: unknown;
}

export function describeQuickCustomerError(error: unknown, conflictText: string, failedText: string): string {
  if (error instanceof ApiClientError) {
    if (error.status === 409 || error.code === 'VALIDATION_ERROR') return conflictText;
    return error.message || failedText;
  }
  if (typeof error === 'object' && error !== null && 'code' in error) {
    const code = (error as { code?: unknown }).code;
    if (code === 'CONFLICT' || code === 'VALIDATION_ERROR') return conflictText;
  }
  return failedText;
}

export function normalizeQuickCustomerResult(result: QuickCustomerResult | undefined, conflictText: string, failedText: string): QuickCustomerOutcome {
  const id = typeof result?.customer?.id === 'string' ? result.customer.id : '';
  const name = typeof result?.customer?.name === 'string' ? result.customer.name : '';
  if (!id || !name) return { kind: 'failed', message: failedText };
  const duplicates = Array.isArray(result?.duplicates) ? (result.duplicates as CustomerDuplicate[]) : [];
  if (duplicates.length > 0) return { kind: 'duplicate', message: conflictText };
  return { kind: 'created', customer: { id, name }, duplicates };
}
