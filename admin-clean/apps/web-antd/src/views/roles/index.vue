<script lang="ts" setup>
import type { AuthRole, Permission, RolePermissionEntry } from '@erp/contracts';

import { computed, onMounted, ref, watch } from 'vue';

import { authorizationForRole, PERMISSIONS, ROLE_CODES } from '@erp/contracts';
import { Button, message, Spin } from 'ant-design-vue';

import { ApiClientError } from '#/lib/api-client';
import { $t } from '#/locales';
import { useAuthStore } from '#/store';

import {
  ALL_PERMISSIONS,
  matrixSize,
  permissionGroups,
  permissionLabelKey,
  roleGroupCounts,
  roleRows,
  unlistedPermissions,
} from './roles-display';

defineOptions({ name: 'Roles' });

const authStore = useAuthStore();
const loading = ref(true);
const saving = ref(false);
const errorText = ref('');

const permissions = computed<readonly Permission[]>(() => {
  const role = authStore.currentOrganization?.role;
  return role ? authorizationForRole(role).permissions : [];
});
const canRead = computed(() => permissions.value.includes(PERMISSIONS.SETTINGS_MANAGE));
const canEdit = computed(() => permissions.value.includes(PERMISSIONS.SETTINGS_MANAGE));
const organizationId = computed(() => authStore.currentOrganization?.organizationId ?? '');

type Draft = Record<AuthRole, Set<Permission>>;

function emptyDraft(): Draft {
  return Object.fromEntries(ROLE_CODES.map((role) => [role, new Set<Permission>()])) as Draft;
}

const draft = ref<Draft>(emptyDraft());
const original = ref<Draft>(emptyDraft());
const scopes = ref<Record<string, string>>({});

const defaultRows = roleRows();
const groups = permissionGroups();
const size = matrixSize();
const unlisted = unlistedPermissions();

const roleViews = computed(() =>
  defaultRows.map((row) => ({
    code: row.code,
    roleLabelKey: row.roleLabelKey,
    dataScopeLabelKey:
      (scopes.value[row.code] ?? row.dataScope) === 'all'
        ? 'basic-system.roles.dataScopeAll'
        : 'basic-system.roles.dataScopeOwn',
    permissionCount: draft.value[row.code as AuthRole]?.size ?? 0,
    granted: new Set<string>(draft.value[row.code as AuthRole]),
    groupCounts: roleGroupCounts(new Set<string>(draft.value[row.code as AuthRole])),
  })),
);

const permissionLabel = (permission: string): string => {
  const key = permissionLabelKey(permission);
  return key ? $t(key) : $t('basic-system.roles.unknownPermission', { code: permission });
};

/** 矩阵表格：一行一个权限码，一列一个角色。管理员看到复选框，其余账号只读。 */
const matrixRows = groups.flatMap((group) =>
  group.permissions.map((permission) => ({
    group: group.group,
    groupLabelKey: group.labelKey,
    key: permission,
    permission,
  })),
);

const columns = [
  {
    dataIndex: 'permission',
    key: 'permission',
    title: $t('basic-system.roles.colCode'),
    width: 220,
  },
  { key: 'permissionLabel', title: $t('basic-system.roles.colPermissionLabel') },
  ...roleViews.value.map((role) => ({
    align: 'center' as const,
    key: 'role:' + role.code,
    title: $t(role.roleLabelKey),
    width: 96,
  })),
];

function isGranted(roleCode: string, permission: string): boolean {
  // 管理员拥有全部权限：不受租户覆盖影响，矩阵里始终全选。
  if (roleCode === 'admin') return true;
  return draft.value[roleCode as AuthRole]?.has(permission as Permission) ?? false;
}

function onPermissionToggle(roleCode: string, permission: string, event: Event): void {
  const target = event.target as HTMLInputElement;
  // 管理员权限不可裁剪：勾选被锁定，保存也不会提交管理员列。
  if (!canEdit.value || roleCode === 'admin') return;
  const code = roleCode as AuthRole;
  const next = new Set(draft.value[code]);
  const value = permission as Permission;
  if (target.checked) next.add(value);
  else next.delete(value);
  draft.value = { ...draft.value, [code]: next };
}

function applyMatrix(roles: RolePermissionEntry[]): void {
  const next = emptyDraft();
  const base = emptyDraft();
  const nextScopes: Record<string, string> = {};
  for (const entry of roles) {
    if (!(ROLE_CODES as readonly string[]).includes(entry.role)) continue;
    const code = entry.role as AuthRole;
    const permissions =
      code === 'admin' ? [...ALL_PERMISSIONS] : entry.permissions;
    next[code] = new Set(permissions);
    base[code] = new Set(permissions);
    nextScopes[code] = code === 'admin' ? 'all' : entry.dataScope;
  }
  draft.value = next;
  original.value = base;
  scopes.value = nextScopes;
}

async function loadMatrix(): Promise<void> {
  const organization = organizationId.value;
  if (!organization) return;
  loading.value = true;
  errorText.value = '';
  try {
    const response = await authStore.api.call('getRolePermissions', {
      params: { id: organization },
    });
    applyMatrix(response.roles as RolePermissionEntry[]);
  } catch (error) {
    errorText.value =
      error instanceof ApiClientError
        ? error.message
        : $t('basic-system.roles.loadFailed');
  } finally {
    loading.value = false;
  }
}

const changedRoles = computed<AuthRole[]>(() =>
  ROLE_CODES.filter((role) => {
    const current = [...draft.value[role]].toSorted().join('|');
    const baseline = [...original.value[role]].toSorted().join('|');
    return current !== baseline;
  }),
);

async function save(): Promise<void> {
  if (!canEdit.value || saving.value || changedRoles.value.length === 0) return;
  saving.value = true;
  errorText.value = '';
  try {
    for (const role of changedRoles.value) {
      await authStore.api.call('updateRolePermissions', {
        params: { id: organizationId.value },
        body: { role, permissions: [...draft.value[role]] },
      });
    }
    message.success($t('basic-system.roles.permissionsSaved'));
    await loadMatrix();
  } catch (error) {
    errorText.value =
      error instanceof ApiClientError
        ? error.message
        : $t('basic-system.roles.saveFailed');
  } finally {
    saving.value = false;
  }
}

onMounted(() => {
  void loadMatrix();
});
watch(organizationId, (id) => {
  if (id) void loadMatrix();
});
</script>

<template>
  <div class="target-page roles-page">
    <div class="ov-page-title">
      <span class="ov-page-title-icon"><i class="bi bi-shield-check"></i></span>
      <div>
        <h5>{{ $t('shell.menu.roles') }}</h5>
        <p>{{ $t('basic-system.roles.description') }}</p>
      </div>
    </div>
    <div v-if="!canRead" class="alert alert-warning" role="alert">
      {{ $t('basic-system.roles.forbidden') }}
    </div>
    <div v-else class="card oms-card">
      <div class="card-body">
        <p class="text-muted small">
          {{ $t('basic-system.roles.note', { permissions: size.permissions, roles: size.roles }) }}
        </p>
        <p v-if="unlisted.length > 0" class="text-danger small" role="alert">
          {{ $t('basic-system.roles.unknownPermission', { code: unlisted.join(', ') }) }}
        </p>
        <p v-if="errorText" class="text-danger small" role="alert">{{ errorText }}</p>
        <div v-if="loading" class="text-center py-4"><Spin /></div>
        <template v-else>
          <div v-if="canEdit" class="d-flex justify-content-end align-items-center mb-2 gap-3">
            <span v-if="changedRoles.length > 0" class="text-warning small">{{
              $t('basic-system.roles.unsaved')
            }}</span>
            <!-- 没有改动时按钮必须禁用：save() 里 changedRoles 为空直接 return，
                 按钮却能点，用户点完看不到任何反馈，会以为保存坏了。 -->
            <span v-else class="text-muted small">{{ $t('basic-system.roles.noChanges') }}</span>
            <Button type="primary" :disabled="changedRoles.length === 0" :loading="saving" @click="save">
{{
              $t('basic-system.roles.savePermissions')
            }}
</Button>
          </div>
          <p v-else class="alert alert-info small" role="note">
            {{ $t('basic-system.roles.readOnlyEdit') }}
          </p>
          <div class="oms-table-scroll">
            <table class="table oms-data-table mb-0">
              <thead>
                <tr>
                  <th v-for="col in columns" :key="String(col.key)">{{ col.title }}</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="row in matrixRows" :key="row.key">
                  <td v-for="col in columns" :key="String(col.key)">
                    <template v-if="col.key === 'permission'"
                      >
<code class="small">{{ row.permission }}</code>
</template
                    >
                    <template v-else-if="col.key === 'permissionLabel'">
{{
                      permissionLabel(row.permission)
                    }}
</template>
                    <template v-else-if="canEdit">
                      <input
                        class="form-check-input"
                        type="checkbox"
                        :aria-label="`${String(col.key).slice(5) } ${ row.permission}`"
                        :checked="isGranted(String(col.key).slice(5), row.permission)"
                        :disabled="String(col.key).slice(5) === 'admin'"
                        @change="onPermissionToggle(String(col.key).slice(5), row.permission, $event)"
                      />
                    </template>
                    <template v-else
                      >
<span
                        :class="
                          isGranted(String(col.key).slice(5), row.permission)
                            ? 'badge bg-success-subtle text-success'
                            : 'text-muted'
                        "
                        >{{
                          isGranted(String(col.key).slice(5), row.permission)
                            ? $t('basic-system.roles.granted')
                            : $t('basic-system.roles.notGranted')
                        }}</span
                      >
</template
                    >
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
          <div class="row g-3 mt-1">
            <div v-for="role in roleViews" :key="role.code" class="col-md-6">
              <div class="card h-100">
                <div class="card-header d-flex align-items-center justify-content-between">
                  <span class="fw-semibold">{{ $t(role.roleLabelKey) }}</span>
                  <span class="badge bg-secondary-subtle text-secondary">{{
                    $t('basic-system.roles.permissionCount', { count: role.permissionCount })
                  }}</span>
                </div>
                <div class="card-body small">
                  <p class="mb-1">
                    <span class="text-muted">{{ $t('basic-system.roles.colCode') }}：</span
                    ><code>{{ role.code }}</code>
                  </p>
                  <p class="mb-1">
                    <span class="text-muted">{{ $t('basic-system.roles.dataScope') }}：</span
                    >{{ $t(role.dataScopeLabelKey) }}
                  </p>
                  <p class="mb-2">
                    <span class="text-muted">{{ $t('basic-system.roles.colCount') }}：</span
                    >{{ $t('basic-system.roles.permissionCount', { count: role.permissionCount }) }}
                  </p>
                  <span
                    v-for="entry in role.groupCounts"
                    :key="entry.group"
                    class="badge bg-primary-subtle text-primary me-1"
                    :data-testid="`role-group-${role.code}-${entry.group}`"
                    >{{ $t(entry.labelKey) }} {{ entry.count }}</span
                  >
                </div>
              </div>
            </div>
          </div>
        </template>
      </div>
    </div>
  </div>
</template>