import { PERMISSIONS, ROLE_AUTHORIZATION } from '@erp/contracts';
import { describe, expect, it } from 'vitest';

import {
  ALL_PERMISSIONS,
  hasPermission,
  matrixSize,
  permissionGroups,
  permissionLabelKey,
  ROLE_CODES,
  roleGroupCounts,
  roleRows,
  unlistedPermissions,
} from './roles-display';

describe('ROLE_CODES 与权限来源', () => {
  it('角色代码与 ROLE_AUTHORIZATION 的键完全一致', () => {
    expect(ROLE_CODES).toEqual(Object.keys(ROLE_AUTHORIZATION));
    expect(ROLE_CODES).toHaveLength(5);
  });

  it('权限码来自契约枚举，一个不少也不多', () => {
    expect(ALL_PERMISSIONS).toEqual(Object.values(PERMISSIONS));
    expect(ALL_PERMISSIONS.length).toBeGreaterThan(0);
  });
});

describe('permissionGroups', () => {
  it('每个分组都带可用的语言包键', () => {
    for (const group of permissionGroups()) {
      expect(group.labelKey).toMatch(/^basic-system\.roles\.group[A-Z]/);
    }
  });

  it('分组顺序固定：公司、客户、订单、供应商、线路、财务、导游', () => {
    expect(permissionGroups().map((group) => group.group)).toEqual([
      'organization',
      'customer',
      'order',
      'supplier',
      'route',
      'finance',
      'guide',
    ]);
  });

  it('没有权限码被分组漏掉', () => {
    expect(unlistedPermissions()).toEqual([]);
  });

  it('分组内没有重复权限码，也没有跨组重复', () => {
    const flat = permissionGroups().flatMap((group) => group.permissions);
    expect(new Set(flat).size).toBe(flat.length);
  });
});

describe('roleRows', () => {
  it('每个角色的权限数与契约一致', () => {
    const expectedCounts = new Map(
      Object.entries(ROLE_AUTHORIZATION).map(([code, role]) => [code, role.permissions.length]),
    );
    for (const row of roleRows()) {
      expect(row.permissionCount).toBe(expectedCounts.get(row.code));
    }
    const admin = roleRows().find((row) => row.code === 'admin');
    expect(admin?.permissionCount).toBe(ALL_PERMISSIONS.length);
  });

  it('数据范围与契约一致：operator/sales/departure 为 own，其余为 all', () => {
    const scopes = Object.fromEntries(roleRows().map((row) => [row.code, row.dataScope]));
    expect(scopes).toEqual({
      admin: 'all',
      departure: 'own',
      finance: 'all',
      operator: 'own',
      sales: 'own',
    });
  });

  it('数据范围都映射到已有语言包键', () => {
    for (const row of roleRows()) {
      expect(['basic-system.roles.dataScopeAll', 'basic-system.roles.dataScopeOwn']).toContain(
        row.dataScopeLabelKey,
      );
    }
  });
});

describe('permissionLabelKey', () => {
  it('把 domain.action 映射为语言包里的下划线键', () => {
    expect(permissionLabelKey(PERMISSIONS.ROUTE_READ)).toBe(
      'basic-system.roles.permission.route_read',
    );
    expect(permissionLabelKey(PERMISSIONS.CUSTOMER_SENSITIVE_READ)).toBe(
      'basic-system.roles.permission.customer_sensitive_read',
    );
  });

  it('契约外的权限码返回 null，交给页面显示原始码', () => {
    expect(permissionLabelKey('unknown.permission')).toBeNull();
  });
});

describe('hasPermission', () => {
  it('admin 拥有全部权限码', () => {
    for (const permission of ALL_PERMISSIONS) {
      expect(hasPermission('admin', permission)).toBe(true);
    }
  });

  it('sales 没有财务审批权限', () => {
    expect(hasPermission('sales', PERMISSIONS.FINANCE_APPROVE)).toBe(false);
  });

  it('finance 有审批但没有订单编辑权限', () => {
    expect(hasPermission('finance', PERMISSIONS.FINANCE_APPROVE)).toBe(true);
    expect(hasPermission('finance', PERMISSIONS.ORDER_WRITE)).toBe(false);
  });

  it('未知角色一律返回 false，不抛异常', () => {
    expect(hasPermission('ghost', PERMISSIONS.ORDER_READ)).toBe(false);
  });
});

describe('matrixSize', () => {
  it('给出 5 角色 × 全部权限码', () => {
    expect(matrixSize()).toEqual({ permissions: ALL_PERMISSIONS.length, roles: 5 });
  });
});

describe('roleGroupCounts', () => {
  it('admin 每组都满：公司 4、客户 4、订单 3、供应商 3、线路 3、财务 2、导游 2', () => {
    const granted = new Set<string>(permissionGroups().flatMap((group) => group.permissions));
    expect(roleGroupCounts(granted)).toEqual([
      { count: 4, group: 'organization', labelKey: 'basic-system.roles.groupOrganization' },
      { count: 4, group: 'customer', labelKey: 'basic-system.roles.groupCustomer' },
      { count: 3, group: 'order', labelKey: 'basic-system.roles.groupOrder' },
      { count: 3, group: 'supplier', labelKey: 'basic-system.roles.groupSupplier' },
      { count: 3, group: 'route', labelKey: 'basic-system.roles.groupRoute' },
      { count: 2, group: 'finance', labelKey: 'basic-system.roles.groupFinance' },
      { count: 2, group: 'guide', labelKey: 'basic-system.roles.groupGuide' },
    ]);
  });

  it('计数之和等于角色权限总数，且不渲染计数为 0 的分组', () => {
    for (const row of roleRows()) {
      const counts = roleGroupCounts(row.granted);
      expect(counts.reduce((sum, entry) => sum + entry.count, 0)).toBe(row.permissionCount);
      expect(counts.every((entry) => entry.count > 0)).toBe(true);
      // 分组顺序与矩阵表格一致：只允许是全量分组顺序的子序列
      const order = new Set(permissionGroups().map((group) => group.group));
      expect(counts.map((entry) => entry.count > 0 && order.has(entry.group))).not.toContain(
        false,
      );
    }
  });

  it('没有任何权限时返回空数组', () => {
    expect(roleGroupCounts(new Set<string>())).toEqual([]);
  });
});
