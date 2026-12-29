import { describe, expect, expectTypeOf, it } from 'vitest';
import {
  authorizationForRole,
  canViewOrderListFinancials,
  canViewOrderPaymentProgress,
  PERMISSIONS,
  type Permission,
} from './permissions';

describe('shared permissions', () => {
  it('exports the required permission constants and literal type', () => {
    expect(PERMISSIONS).toEqual({
      ORGANIZATION_READ: 'organization.read',
      MEMBER_MANAGE: 'member.manage',
      SETTINGS_MANAGE: 'settings.manage',
      AUDIT_READ: 'audit.read',
      CUSTOMER_READ: 'customer.read',
      CUSTOMER_WRITE: 'customer.write',
      CUSTOMER_SENSITIVE_READ: 'customer.sensitive.read',
      ORDER_READ: 'order.read',
      ORDER_WRITE: 'order.write',
      SUPPLIER_READ: 'supplier.read',
      SUPPLIER_WRITE: 'supplier.write',
      ROUTE_READ: 'route.read',
      ROUTE_WRITE: 'route.write',
      FINANCE_WRITE: 'finance.write',
      FINANCE_APPROVE: 'finance.approve',
      CUSTOMER_RESTORE: 'customer.restore',
      ORDER_RESTORE: 'order.restore',
      GUIDE_READ: 'guide.read',
      GUIDE_WRITE: 'guide.write',
      SUPPLIER_RESTORE: 'supplier.restore',
      ROUTE_RESTORE: 'route.restore',
    });
    expectTypeOf<Permission>().toEqualTypeOf<
      | 'organization.read'
      | 'member.manage'
      | 'settings.manage'
      | 'audit.read'
      | 'customer.read'
      | 'customer.write'
      | 'customer.sensitive.read'
      | 'order.read'
      | 'order.write'
      | 'supplier.read'
      | 'supplier.write'
      | 'route.read'
      | 'route.write'
      | 'finance.write'
      | 'finance.approve'
      | 'customer.restore'
      | 'order.restore'
      | 'guide.read'
      | 'guide.write'
      | 'supplier.restore'
      | 'route.restore'
    >();
  });

  it('assigns permissions and own/all data scope independently by organization role', () => {
    expect(authorizationForRole('admin')).toEqual({
      permissions: [
        'organization.read',
        'member.manage',
        'settings.manage',
        'audit.read',
        'customer.read',
        'customer.write',
        'customer.sensitive.read',
        'order.read',
        'order.write',
        'supplier.read',
        'supplier.write',
        'route.read',
        'route.write',
        'finance.write',
        'finance.approve',
        'customer.restore',
        'order.restore',
        'supplier.restore',
        'route.restore',
        'guide.read',
        'guide.write',
      ],
      dataScope: 'all',
    });
    // 计调员数据范围是 own：客户与订单在 API 与 RLS 两侧都会按本人创建过滤。
    expect(authorizationForRole('operator')).toEqual({
      permissions: [
        'organization.read',
        'customer.read',
        'customer.write',
        'customer.sensitive.read',
        'order.read',
        'order.write',
        'supplier.read',
        'supplier.write',
        'route.read',
        'route.write',
        'guide.read',
        'guide.write',
        'finance.write',
      ],
      dataScope: 'own',
    });
    // 财务负责收付款申请的创建与审批，但不改订单业务内容（REQUIREMENTS.md §16.3、R-FIN-02/03）。
    expect(authorizationForRole('finance')).toEqual({
      permissions: [
        'organization.read',
        'audit.read',
        'customer.read',
        'order.read',
        'supplier.read',
        'route.read',
        'guide.read',
        'finance.write',
        'finance.approve',
      ],
      dataScope: 'all',
    });
  });

  it('limits order-list cost/profit columns and payment progress to admin, finance and departure', () => {
    for (const role of ['admin', 'departure', 'finance'] as const) {
      expect(canViewOrderListFinancials(role), role).toBe(true);
      expect(canViewOrderPaymentProgress(role), role).toBe(true);
    }
    for (const role of ['sales', 'operator', undefined, null] as const) {
      expect(canViewOrderListFinancials(role), String(role)).toBe(false);
      expect(canViewOrderPaymentProgress(role), String(role)).toBe(false);
    }
  });
});
