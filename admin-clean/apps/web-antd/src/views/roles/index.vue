<script lang="ts" setup>
import type { Permission } from '@erp/contracts';

import { computed, onMounted, ref } from 'vue';

import { Page } from '@vben/common-ui';

import { authorizationForRole, PERMISSIONS } from '@erp/contracts';
import { Alert, Card, Table, Tag } from 'ant-design-vue';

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
  { dataIndex: 'permission', key: 'permission', title: $t('basic-system.roles.colCode'), width: 220 },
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
  <Page :description="$t('basic-system.roles.description')" :title="$t('shell.menu.roles')">
    <Alert v-if="!canRead" :message="$t('basic-system.roles.forbidden')" show-icon type="warning" />

    <Card v-else :loading="loading">
      <p class="mb-4 text-sm text-muted-foreground">
        {{ $t('basic-system.roles.note', { permissions: size.permissions, roles: size.roles }) }}
      </p>
      <p v-if="unlisted.length > 0" class="mb-4 text-sm text-red-600" role="alert">
        {{ $t('basic-system.roles.unknownPermission', { code: unlisted.join(', ') }) }}
      </p>

      <Table
        :columns="columns"
        :data-source="matrixRows"
        :pagination="false"
        row-key="key"
        size="small"
      >
        <template #bodyCell="{ column, record }">
          <template v-if="column.key === 'permission'">
            <code class="text-xs">{{ (record as { permission: string }).permission }}</code>
          </template>
          <template v-else-if="column.key === 'permissionLabel'">
            {{ permissionLabel((record as { permission: string }).permission) }}
          </template>
          <template v-else-if="String(column.key).startsWith('role:')">
            <Tag
              :color="hasPermission(String(column.key).slice(5), (record as { permission: Permission }).permission) ? 'green' : 'default'"
            >
              {{
                hasPermission(String(column.key).slice(5), (record as { permission: Permission }).permission)
                  ? $t('basic-system.roles.granted')
                  : $t('basic-system.roles.notGranted')
              }}
            </Tag>
          </template>
        </template>
      </Table>

      <div class="mt-6 grid gap-4 md:grid-cols-2">
        <Card v-for="role in roleList" :key="role.code" size="small" :title="$t(role.roleLabelKey)">
          <p class="text-sm">
            <span class="text-muted-foreground">{{ $t('basic-system.roles.colCode') }}：</span>
            <code class="text-xs">{{ role.code }}</code>
          </p>
          <p class="mt-1 text-sm">
            <span class="text-muted-foreground">{{ $t('basic-system.roles.dataScope') }}：</span>
            {{ $t(role.dataScopeLabelKey) }}
          </p>
          <p class="mt-1 text-sm">
            <span class="text-muted-foreground">{{ $t('basic-system.roles.colCount') }}：</span>
            {{ $t('basic-system.roles.permissionCount', { count: role.permissionCount }) }}
          </p>
          <div class="mt-2 flex flex-wrap gap-1">
            <Tag
              v-for="group in groups.filter((entry) =>
                entry.permissions.some((permission) => role.granted.has(permission)),
              )"
              :key="group.group"
              color="blue"
            >
              {{ $t(group.labelKey) }}
            </Tag>
          </div>
        </Card>
      </div>
    </Card>
  </Page>
</template>
