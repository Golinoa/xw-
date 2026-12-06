<script lang="ts" setup>
import type { OrganizationMember, Permission } from '@erp/contracts';

import { computed, onMounted, reactive, ref } from 'vue';

import { Page } from '@vben/common-ui';

import { authorizationForRole, PERMISSIONS } from '@erp/contracts';
import {
  Alert,
  Button,
  Card,
  Input,
  InputSearch,
  message,
  Modal,
  Popconfirm,
  Select,
  Table,
  Tag,
} from 'ant-design-vue';

import { ApiClientError } from '#/lib/api-client';
import { $t } from '#/locales';
import { useAuthStore } from '#/store';

import {
  buildMemberUpdate,
  countMembers,
  filterMembers,
  isInviteEmailValid,
  MEMBER_ROLE_OPTIONS,
  MEMBER_STATUS_OPTIONS,
  memberName,
  memberRoleLabelKey,
} from './users-display';

defineOptions({ name: 'Users' });

const authStore = useAuthStore();

const members = ref<OrganizationMember[]>([]);
const loading = ref(true);
const loadFailed = ref('');
const busy = ref(false);
const actionError = ref('');

const keywordInput = ref('');
const filters = reactive<{
  keyword: string;
  role: '' | OrganizationMember['role'];
  status: '' | OrganizationMember['status'];
}>({ keyword: '', role: '', status: '' });

const inviteOpen = ref(false);
const inviteEmail = ref('');
const inviteRole = ref<OrganizationMember['role']>('operator');
const editOpen = ref(false);
const editing = ref<null | OrganizationMember>(null);
const editRole = ref<OrganizationMember['role']>('operator');
const editStatus = ref<OrganizationMember['status']>('active');

const permissions = computed<readonly Permission[]>(() => {
  const role = authStore.currentOrganization?.role;
  return role ? authorizationForRole(role).permissions : [];
});
const canRead = computed(() => permissions.value.includes(PERMISSIONS.ORGANIZATION_READ));
const canManage = computed(() => permissions.value.includes(PERMISSIONS.MEMBER_MANAGE));

const visibleMembers = computed(() => filterMembers(members.value, filters));
const counts = computed(() => countMembers(members.value));

const roleOptions = MEMBER_ROLE_OPTIONS.map((role) => ({ label: $t(memberRoleLabelKey(role)), value: role }));
const statusOptions = MEMBER_STATUS_OPTIONS.map((status) => ({
  label:
    status === 'active' ? $t('basic-system.users.statusActive') : $t('basic-system.users.statusDisabled'),
  value: status,
}));

const columns = [
  { dataIndex: 'displayName', key: 'displayName', title: $t('basic-system.users.colName') },
  { dataIndex: 'userId', key: 'userId', title: $t('basic-system.users.colUserId') },
  { dataIndex: 'role', key: 'role', title: $t('basic-system.users.colRole'), width: 120 },
  { dataIndex: 'status', key: 'status', title: $t('basic-system.users.colStatus'), width: 100 },
  { key: 'action', title: $t('basic-system.users.colAction'), width: 200 },
];

function describeError(error: unknown, fallbackKey: string): string {
  return error instanceof ApiClientError ? error.message : $t(fallbackKey);
}

async function load() {
  if (!canRead.value) {
    members.value = [];
    loading.value = false;
    return;
  }
  loading.value = true;
  loadFailed.value = '';
  try {
    const result = await authStore.api.call('listMembers', { params: { id: authStore.currentOrganization?.organizationId ?? '' } });
    members.value = result.members;
  } catch (error) {
    members.value = [];
    loadFailed.value = describeError(error, 'basic-system.users.loadFailed');
  } finally {
    loading.value = false;
  }
}

function search() {
  filters.keyword = keywordInput.value.trim();
}

function resetFilters() {
  keywordInput.value = '';
  filters.keyword = '';
  filters.role = '';
  filters.status = '';
}

function openInvite() {
  inviteEmail.value = '';
  inviteRole.value = 'operator';
  actionError.value = '';
  inviteOpen.value = true;
}

async function submitInvite() {
  if (!inviteEmail.value.trim()) {
    actionError.value = $t('basic-system.users.inviteEmailRequired');
    return;
  }
  if (!isInviteEmailValid(inviteEmail.value)) {
    actionError.value = $t('basic-system.users.inviteEmailInvalid');
    return;
  }
  busy.value = true;
  actionError.value = '';
  try {
    const invitation = await authStore.createInvitation(inviteEmail.value, inviteRole.value);
    if (!invitation) {
      actionError.value = authStore.lastSessionError?.message ?? $t('basic-system.users.inviteFailed');
      return;
    }
    inviteOpen.value = false;
    message.success($t('basic-system.users.inviteDone', { expiresAt: invitation.expiresAt }));
    await load();
  } catch (error) {
    actionError.value = describeError(error, 'basic-system.users.inviteFailed');
  } finally {
    busy.value = false;
  }
}

function openEdit(member: OrganizationMember) {
  editing.value = member;
  editRole.value = member.role;
  editStatus.value = member.status;
  actionError.value = '';
  editOpen.value = true;
}

async function submitEdit() {
  const member = editing.value;
  if (!member) return;
  busy.value = true;
  actionError.value = '';
  try {
    const next = buildMemberUpdate(member, editRole.value, editStatus.value);
    const ok = await authStore.updateMember(member.userId, next.role, next.status);
    if (!ok) {
      actionError.value = authStore.lastSessionError?.message ?? $t('basic-system.users.editFailed');
      return;
    }
    editOpen.value = false;
    message.success($t('basic-system.users.editDone'));
    await load();
  } catch (error) {
    actionError.value = describeError(error, 'basic-system.users.editFailed');
  } finally {
    busy.value = false;
  }
}

/** 列表里直接把启用切成停用，避免为一次状态切换开弹窗；停用前仍要二次确认。 */
async function setStatus(member: OrganizationMember, status: OrganizationMember['status']) {
  if (busy.value) return;
  busy.value = true;
  actionError.value = '';
  try {
    const ok = await authStore.updateMember(member.userId, member.role, status);
    if (!ok) {
      message.error(authStore.lastSessionError?.message ?? $t('basic-system.users.editFailed'));
      return;
    }
    message.success($t('basic-system.users.editDone'));
    await load();
  } catch (error) {
    message.error(describeError(error, 'basic-system.users.editFailed'));
  } finally {
    busy.value = false;
  }
}

onMounted(load);
</script>

<template>
  <Page :description="$t('basic-system.users.description')" :title="$t('shell.menu.users')">
    <Alert v-if="!canRead" :message="$t('basic-system.users.forbidden')" show-icon type="warning" />

    <Card v-else>
      <p class="mb-4 text-sm text-muted-foreground">{{ $t('basic-system.users.note') }}</p>
      <p v-if="!canManage" class="mb-4 text-sm text-muted-foreground">
        {{ $t('basic-system.users.manageReadOnly') }}
      </p>
      <p v-if="loadFailed" class="mb-4 text-sm text-red-600" role="alert">{{ loadFailed }}</p>
      <p v-if="actionError && !inviteOpen && !editOpen" class="mb-4 text-sm text-red-600" role="alert">
        {{ actionError }}
      </p>

      <div class="mb-4 flex flex-wrap items-center gap-3">
        <InputSearch
          v-model:value="keywordInput"
          allow-clear
          class="w-56"
          :placeholder="$t('basic-system.users.colUserId')"
          @search="search"
        />
        <Select
          v-model:value="filters.role"
          allow-clear
          class="w-40"
          :options="roleOptions"
          :placeholder="$t('basic-system.users.roleFilter')"
        />
        <Select v-model:value="filters.status" allow-clear class="w-32" :options="statusOptions" :placeholder="$t('common.status')" />
        <Button @click="resetFilters">{{ $t('common.reset') }}</Button>
        <span class="mr-auto text-sm text-muted-foreground">
          {{ $t('basic-system.users.total', { total: counts.total, active: counts.active, disabled: counts.disabled }) }}
        </span>
        <Button v-if="canManage" type="primary" @click="openInvite">
          {{ $t('basic-system.users.inviteTitle') }}
        </Button>
      </div>

      <Table
        :columns="columns"
        :data-source="visibleMembers"
        :loading="loading"
        :pagination="false"
        row-key="userId"
        size="small"
      >
        <template #bodyCell="{ column, record }">
          <template v-if="column.key === 'displayName'">{{ memberName(record as OrganizationMember) }}</template>
          <template v-else-if="column.key === 'role'">
            {{ $t(memberRoleLabelKey((record as OrganizationMember).role)) }}
          </template>
          <template v-else-if="column.key === 'status'">
            <Tag :color="(record as OrganizationMember).status === 'active' ? 'green' : 'default'">
              {{
                (record as OrganizationMember).status === 'active'
                  ? $t('basic-system.users.statusActive')
                  : $t('basic-system.users.statusDisabled')
              }}
            </Tag>
          </template>
          <template v-else-if="column.key === 'action'">
            <div v-if="canManage" class="flex gap-2">
              <Button size="small" @click="openEdit(record as OrganizationMember)">
                {{ $t('basic-system.users.edit') }}
              </Button>
              <Popconfirm
                v-if="(record as OrganizationMember).status === 'active'"
                :ok-text="$t('basic-system.users.disable')"
                :title="$t('basic-system.users.disableConfirm')"
                @confirm="setStatus(record as OrganizationMember, 'disabled')"
              >
                <Button danger size="small">{{ $t('basic-system.users.disable') }}</Button>
              </Popconfirm>
              <Button
                v-else
                :loading="busy"
                size="small"
                @click="setStatus(record as OrganizationMember, 'active')"
              >
                {{ $t('basic-system.users.enable') }}
              </Button>
            </div>
            <span v-else class="text-muted-foreground">—</span>
          </template>
        </template>
        <template #emptyText>
          <div class="py-8 text-center text-muted-foreground">
            {{
              members.length === 0
                ? $t('basic-system.users.empty')
                : $t('basic-system.users.emptyFiltered')
            }}
          </div>
        </template>
      </Table>
    </Card>

    <Modal
      v-model:open="inviteOpen"
      :confirm-loading="busy"
      :ok-text="$t('basic-system.users.inviteSubmit')"
      :title="$t('basic-system.users.inviteTitle')"
      @ok="submitInvite"
    >
      <Alert v-if="actionError" :message="actionError" class="mb-3" role="alert" show-icon type="error" />
      <div class="space-y-3">
        <div>
          <label class="mb-1 block text-sm" for="invite-email">{{ $t('basic-system.users.inviteEmail') }}</label>
          <Input id="invite-email" v-model:value="inviteEmail" autocomplete="off" />
        </div>
        <div>
          <label class="mb-1 block text-sm" for="invite-role">{{ $t('basic-system.users.inviteRole') }}</label>
          <Select
            id="invite-role"
            v-model:value="inviteRole"
            class="w-full"
            :options="roleOptions"
          />
        </div>
      </div>
    </Modal>

    <Modal
      v-model:open="editOpen"
      :confirm-loading="busy"
      :ok-text="$t('basic-system.users.editSubmit')"
      :title="$t('basic-system.users.editTitle', { name: editing ? memberName(editing) : '' })"
      @ok="submitEdit"
    >
      <Alert v-if="actionError" :message="actionError" class="mb-3" role="alert" show-icon type="error" />
      <div class="space-y-3">
        <div>
          <label class="mb-1 block text-sm" for="edit-role">{{ $t('basic-system.users.editRole') }}</label>
          <Select id="edit-role" v-model:value="editRole" class="w-full" :options="roleOptions" />
        </div>
        <div>
          <label class="mb-1 block text-sm" for="edit-status">{{ $t('basic-system.users.editStatus') }}</label>
          <Select id="edit-status" v-model:value="editStatus" class="w-full" :options="statusOptions" />
        </div>
      </div>
    </Modal>
  </Page>
</template>
