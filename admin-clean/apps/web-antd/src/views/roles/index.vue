<script lang="ts" setup>
import type { Permission } from '@erp/contracts';

import { computed, onMounted, ref } from 'vue';

import { authorizationForRole, PERMISSIONS } from '@erp/contracts';

import { $t } from '#/locales';
import { useAuthStore } from '#/store';

import {
  hasPermission,
  matrixSize,
  permissionGroups,
  permissionLabelKey,
  roleRows,
  unlistedPermissions,
} from './roles-display';

defineOptions({ name: 'Roles' });

const authStore = useAuthStore();
const loading = ref(true);

const permissions = computed<readonly Permission[]>(() => {
  const role = authStore.currentOrganization?.role;
  return role ? authorizationForRole(role).permissions : [];
});
const canRead = computed(() => permissions.value.includes(PERMISSIONS.ORGANIZATION_READ));

const roleList = roleRows();
const groups = permissionGroups();
const size = matrixSize();
/** 分组漏掉的权限码要在页面上显形，不能静默丢——否则「17 项」与实际展示不符还查不出来。 */
const unlisted = unlistedPermissions();

const permissionLabel = (permission: string): string => {
  const key = permissionLabelKey(permission);
  return key ? $t(key) : $t('basic-system.roles.unknownPermission', { code: permission });
};

/** 矩阵表格：一行一个权限码，一列一个角色，格子是 ✓ 或 —。 */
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
  ...roleList.map((role) => ({
    align: 'center' as const,
    key: `role:${role.code}`,
    title: $t(role.roleLabelKey),
    width: 96,
  })),
];

onMounted(() => {
  loading.value = false;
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
                    ><code class="small">{{ row.permission }}</code></template
                  >
                  <template v-else-if="col.key === 'permissionLabel'">{{
                    permissionLabel(row.permission)
                  }}</template>
                  <template v-else
                    ><span
                      :class="
                        hasPermission(String(col.key).slice(5), row.permission)
                          ? 'badge bg-success-subtle text-success'
                          : 'text-muted'
                      "
                      >{{
                        hasPermission(String(col.key).slice(5), row.permission)
                          ? $t('basic-system.roles.granted')
                          : $t('basic-system.roles.notGranted')
                      }}</span
                    ></template
                  >
                </td>
              </tr>
            </tbody>
          </table>
        </div>
        <div class="row g-3 mt-1">
          <div v-for="role in roleList" :key="role.code" class="col-md-6">
            <div class="card h-100">
              <div class="card-header fw-semibold">{{ $t(role.roleLabelKey) }}</div>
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
                  v-for="group in groups.filter((entry) =>
                    entry.permissions.some((permission) => role.granted.has(permission)),
                  )"
                  :key="group.group"
                  class="badge bg-primary-subtle text-primary me-1"
                  >{{ $t(group.labelKey) }}</span
                >
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>
