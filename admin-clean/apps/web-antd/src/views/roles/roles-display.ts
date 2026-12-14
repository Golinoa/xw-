import type { DataScope, Permission } from '@erp/contracts';

import { PERMISSIONS, ROLE_AUTHORIZATION } from '@erp/contracts';

/**
 * 角色权限页的纯逻辑。
 *
 * 唯一真源是 @erp/contracts 的 ROLE_AUTHORIZATION：角色、权限码、数据范围全从它读，
 * 页面不维护第二份矩阵。契约没有角色 CRUD 端点（没有 createRole/updateRole），
 * 所以这一页只读——不提供「新建角色」「保存权限」这类做不成事的按钮。
 */

export const ROLE_CODES = Object.keys(ROLE_AUTHORIZATION) as Array<
  keyof typeof ROLE_AUTHORIZATION
>;

export interface PermissionGroup {
  /** 语言包分组标题的键后缀，如 organization → basic-system.roles.groupOrganization。 */
  group: string;
  permissions: Permission[];
}

/**
 * 权限码按业务归属分组，顺序固定。
 *
 * 分组只影响展示：权限码本身来自 PERMISSIONS 枚举，漏登记的码会被
 * `unlistedPermissions` 兜出来，而不是静默消失。
 */
const PERMISSION_GROUPS: ReadonlyArray<{ group: string; permissions: readonly Permission[] }> = [
  {
    group: 'organization',
    permissions: [
      PERMISSIONS.ORGANIZATION_READ,
      PERMISSIONS.MEMBER_MANAGE,
      PERMISSIONS.SETTINGS_MANAGE,
      PERMISSIONS.AUDIT_READ,
    ],
  },
  {
    group: 'customer',
    permissions: [
      PERMISSIONS.CUSTOMER_READ,
      PERMISSIONS.CUSTOMER_WRITE,
      PERMISSIONS.CUSTOMER_SENSITIVE_READ,
      PERMISSIONS.CUSTOMER_RESTORE,
    ],
  },
  {
    group: 'order',
    permissions: [
      PERMISSIONS.ORDER_READ,
      PERMISSIONS.ORDER_WRITE,
      PERMISSIONS.ORDER_RESTORE,
    ],
  },
  {
    group: 'supplier',
    permissions: [
      PERMISSIONS.SUPPLIER_READ,
      PERMISSIONS.SUPPLIER_WRITE,
      PERMISSIONS.SUPPLIER_RESTORE,
    ],
  },
  {
    group: 'route',
    permissions: [PERMISSIONS.ROUTE_READ, PERMISSIONS.ROUTE_WRITE, PERMISSIONS.ROUTE_RESTORE],
  },
  {
    group: 'finance',
    permissions: [PERMISSIONS.FINANCE_WRITE, PERMISSIONS.FINANCE_APPROVE],
  },
  {
    group: 'guide',
    permissions: [PERMISSIONS.GUIDE_READ, PERMISSIONS.GUIDE_WRITE],
  },
];

/** 所有已登记权限码，按 PERMISSIONS 的声明顺序。 */
export const ALL_PERMISSIONS = Object.values(PERMISSIONS);

/** 没被任何分组覆盖的权限码。新增权限码时这里会先红，避免页面漏展示。 */
export function unlistedPermissions(): Permission[] {
  const listed = new Set(PERMISSION_GROUPS.flatMap((entry) => entry.permissions));
  return ALL_PERMISSIONS.filter((permission) => !listed.has(permission));
}

export interface PermissionGroupView extends PermissionGroup {
  labelKey: string;
}

/** 分组视图：附带语言包键，供模板直接 $t。 */
export function permissionGroups(): PermissionGroupView[] {
  return PERMISSION_GROUPS.map((entry) => ({
    group: entry.group,
    labelKey: `basic-system.roles.group${entry.group.charAt(0).toUpperCase()}${entry.group.slice(1)}`,
    permissions: [...entry.permissions],
  }));
}

export interface RoleRow {
  code: string;
  dataScope: DataScope;
  dataScopeLabelKey: string;
  permissionCount: number;
  /** 该角色拥有的权限码集合，模板里用来给每个权限项打勾。 */
  granted: Set<Permission>;
  roleLabelKey: string;
}

export function roleRows(): RoleRow[] {
  return ROLE_CODES.map((code) => {
    const authorization = ROLE_AUTHORIZATION[code];
    return {
      code,
      dataScope: authorization.dataScope,
      dataScopeLabelKey:
        authorization.dataScope === 'all'
          ? 'basic-system.roles.dataScopeAll'
          : 'basic-system.roles.dataScopeOwn',
      granted: new Set(authorization.permissions),
      permissionCount: authorization.permissions.length,
      roleLabelKey: `shell.role.${code}`,
    };
  });
}

/**
 * 权限码的语言包键。
 *
 * 契约里的权限码是 `domain.action` 形式（route.read），语言包键里点换成下划线
 * 并小写（route_read）。未登记的码返回 null，页面显示原始码而不硬塞文案。
 */
export function permissionLabelKey(permission: string): null | string {
  const known: readonly string[] = ALL_PERMISSIONS;
  if (!known.includes(permission)) return null;
  return `basic-system.roles.permission.${permission.replaceAll('.', '_')}`;
}

/** 某个角色是否拥有某个权限码。 */
export function hasPermission(role: string, permission: Permission): boolean {
  const authorization = ROLE_AUTHORIZATION[role as keyof typeof ROLE_AUTHORIZATION];
  if (!authorization) return false;
  // 契约里的 permissions 是字面量元组，直接 .includes 会把形参收窄成那串字面量；
  // 显式标成 readonly Permission[] 才是这条断言真正想要的类型。
  const granted: readonly Permission[] = authorization.permissions;
  return granted.includes(permission);
}

/** 汇总口径：角色数 × 权限码数，写在页面说明里。 */
export function matrixSize(): { permissions: number; roles: number } {
  return { permissions: ALL_PERMISSIONS.length, roles: ROLE_CODES.length };
}


export interface RoleGroupCount {
  /** 该分组下此角色拥有的权限数量。 */
  count: number;
  /** 分组标识，如 organization。 */
  group: string;
  /** 分组标题的语言包键。 */
  labelKey: string;
}

/**
 * 角色卡上的「分组计数」：每个权限分组里这个角色拿到了几项。
 *
 * 原来卡片只显示「有该组任一权限」的组名徽标，看不出密度；改成「组名 + 计数」，
 * 计数为 0 的组不渲染，避免 6 个 0 噪声。计数直接由授权集合算出，
 * 与矩阵表格共用 permissionGroups() 的同一份分组，不维护第二份映射。
 */
export function roleGroupCounts(granted: ReadonlySet<string>): RoleGroupCount[] {
  return permissionGroups()
    .map((entry) => ({
      count: entry.permissions.filter((permission) => granted.has(permission)).length,
      group: entry.group,
      labelKey: entry.labelKey,
    }))
    .filter((entry) => entry.count > 0);
}
