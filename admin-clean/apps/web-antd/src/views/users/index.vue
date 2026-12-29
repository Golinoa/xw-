<script lang="ts" setup>
import type { OrganizationMember, Permission } from '@erp/contracts';

import { computed, onMounted, reactive, ref } from 'vue';

import {
  authorizationForRole,
  MEMBER_PASSWORD_MIN_LENGTH,
  PERMISSIONS,
} from '@erp/contracts';
import {
  Button,
  Input,
  InputPassword,
  InputSearch,
  message,
  Modal,
  Popconfirm,
  Select,
} from 'ant-design-vue';

import { ApiClientError } from '#/lib/api-client';
import { formatDateTime } from '#/lib/format';
import { $t } from '#/locales';
import { useAuthStore } from '#/store';

import {
  buildMemberUpdate,
  countMembers,
  displayNamePatch,
  filterMembers,
  isInviteEmailValid,
  isLastActiveAdmin,
  isSelfMember,
  MEMBER_ROLE_OPTIONS,
  MEMBER_STATUS_OPTIONS,
  memberCompanyLabel,
  memberName,
  memberRoleLabelKey,
  memberStatusClass,
  memberStatusLabelKey,
  memberUpdateBlock,
  normalizeInviteEmail,
  validateMemberPassword,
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

const createOpen = ref(false);
const createEmail = ref('');
const createDisplayName = ref('');
const createRole = ref<OrganizationMember['role']>('operator');
const createPassword = ref('');
const createPasswordConfirm = ref('');

const editOpen = ref(false);
const editing = ref<null | OrganizationMember>(null);
const editRole = ref<OrganizationMember['role']>('operator');
const editStatus = ref<OrganizationMember['status']>('active');
/** 昵称输入框的原始内容：是否提交、提交什么由 displayNamePatch 决定。 */
const editDisplayName = ref('');

const resetOpen = ref(false);
const resetTarget = ref<null | OrganizationMember>(null);
const resetPassword = ref('');
const resetPasswordConfirm = ref('');

const detailOpen = ref(false);
const detailLoading = ref(false);
const detailError = ref('');
const detailMember = ref<null | OrganizationMember>(null);

const permissions = computed<readonly Permission[]>(() => {
  const role = authStore.currentOrganization?.role;
  return role ? authorizationForRole(role).permissions : [];
});
const canRead = computed(() =>
  permissions.value.includes(PERMISSIONS.ORGANIZATION_READ),
);
const canManage = computed(() =>
  permissions.value.includes(PERMISSIONS.MEMBER_MANAGE),
);

const organizationId = computed(
  () => authStore.currentOrganization?.organizationId ?? '',
);
const currentUserId = computed(() => authStore.session?.user.id ?? '');
const visibleMembers = computed(() => filterMembers(members.value, filters));
const counts = computed(() => countMembers(members.value));

/**
 * 正在编辑的这位是不是公司里唯一的管理员。
 *
 * 是的话弹窗顶部直接说明「要改岗或停用，得先把别人提成管理员」，
 * 而不是等用户点保存再看一句「提交的内容不合法」。
 */
const editingLastAdmin = computed(() =>
  editing.value ? isLastActiveAdmin(members.value, editing.value) : false,
);

const roleOptions = computed(() =>
  MEMBER_ROLE_OPTIONS.map((role) => ({
    label: $t(memberRoleLabelKey(role)),
    value: role,
  })),
);
const statusOptions = computed(() =>
  MEMBER_STATUS_OPTIONS.map((status) => ({
    label:
      status === 'active'
        ? $t('basic-system.users.statusActive')
        : $t('basic-system.users.statusDisabled'),
    value: status,
  })),
);

const columns = computed(() => [
  {
    dataIndex: 'displayName',
    key: 'displayName',
    title: $t('basic-system.users.colName'),
  },
  { key: 'email', title: $t('basic-system.users.colEmail') },
  {
    dataIndex: 'role',
    key: 'role',
    title: $t('basic-system.users.colRole'),
    width: 110,
  },
  {
    dataIndex: 'status',
    key: 'status',
    title: $t('basic-system.users.colStatus'),
    width: 90,
  },
  {
    key: 'createdAt',
    title: $t('basic-system.users.colCreatedAt'),
    width: 180,
  },
  { key: 'action', title: $t('basic-system.users.colAction'), width: 380 },
]);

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
    const result = await authStore.api.call('listMembers', {
      params: { id: organizationId.value },
    });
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

function openCreate() {
  createEmail.value = '';
  createDisplayName.value = '';
  createRole.value = 'operator';
  createPassword.value = '';
  createPasswordConfirm.value = '';
  actionError.value = '';
  createOpen.value = true;
}

async function submitCreate() {
  const email = createEmail.value.trim();
  if (!email) {
    actionError.value = $t('basic-system.users.createEmailRequired');
    return;
  }
  if (!isInviteEmailValid(email)) {
    actionError.value = $t('basic-system.users.createEmailInvalid');
    return;
  }
  const passwordError = validateMemberPassword(
    createPassword.value,
    createPasswordConfirm.value,
  );
  if (passwordError) {
    actionError.value = $t(
      `basic-system.users.passwordError_${passwordError}`,
      {
        min: MEMBER_PASSWORD_MIN_LENGTH,
      },
    );
    return;
  }
  const displayName = createDisplayName.value.trim();
  busy.value = true;
  actionError.value = '';
  try {
    const created = await authStore.createMember({
      email: normalizeInviteEmail(email),
      password: createPassword.value,
      role: createRole.value,
      ...(displayName ? { displayName } : {}),
    });
    if (!created) {
      actionError.value =
        authStore.lastSessionError?.message ??
        $t('basic-system.users.createFailed');
      return;
    }
    createOpen.value = false;
    message.success($t('basic-system.users.createDone'));
    await load();
  } catch (error) {
    actionError.value = describeError(error, 'basic-system.users.createFailed');
  } finally {
    busy.value = false;
  }
}

function openEdit(member: OrganizationMember) {
  editing.value = member;
  editRole.value = member.role;
  editStatus.value = member.status;
  // 没有昵称时给空串而不是 undefined：Input 的 value 不接受 undefined。
  editDisplayName.value = member.displayName ?? '';
  actionError.value = '';
  editOpen.value = true;
}

async function submitEdit() {
  const member = editing.value;
  if (!member) return;
  const next = buildMemberUpdate(member, {
    role: editRole.value,
    status: editStatus.value,
    // 没动输入框就不带 displayName；删空则显式传空串，让后端真的清掉。
    displayName: displayNamePatch(member, editDisplayName.value),
  });
  // 数据库里这条更新必然被 23514 拒（唯一在职管理员不能改岗/停用）。
  // 提前拦住，把原因写在弹窗里，别让用户对着「提交的内容不合法」反复重填。
  if (
    memberUpdateBlock(members.value, member, next.role, next.status) ===
    'last_admin'
  ) {
    actionError.value = $t('basic-system.users.lastAdminBlocked');
    return;
  }
  busy.value = true;
  actionError.value = '';
  try {
    const ok = await authStore.updateMember(
      member.userId,
      next.role,
      next.status,
      next.displayName,
    );
    if (!ok) {
      actionError.value =
        authStore.lastSessionError?.message ??
        $t('basic-system.users.editFailed');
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

async function setStatus(
  member: OrganizationMember,
  status: OrganizationMember['status'],
) {
  if (busy.value) return;
  if (
    memberUpdateBlock(members.value, member, member.role, status) ===
    'last_admin'
  ) {
    message.error($t('basic-system.users.lastAdminDisableBlocked'));
    return;
  }
  busy.value = true;
  actionError.value = '';
  try {
    const ok = await authStore.updateMember(member.userId, member.role, status);
    if (!ok) {
      message.error(
        authStore.lastSessionError?.message ??
          $t('basic-system.users.editFailed'),
      );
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

function openReset(member: OrganizationMember) {
  resetTarget.value = member;
  resetPassword.value = '';
  resetPasswordConfirm.value = '';
  actionError.value = '';
  resetOpen.value = true;
}

async function submitReset() {
  const target = resetTarget.value;
  if (!target) return;
  const passwordError = validateMemberPassword(
    resetPassword.value,
    resetPasswordConfirm.value,
  );
  if (passwordError) {
    actionError.value = $t(
      `basic-system.users.passwordError_${passwordError}`,
      {
        min: MEMBER_PASSWORD_MIN_LENGTH,
      },
    );
    return;
  }
  busy.value = true;
  actionError.value = '';
  try {
    const ok = await authStore.resetMemberPassword(
      target.userId,
      resetPassword.value,
    );
    if (!ok) {
      actionError.value =
        authStore.lastSessionError?.message ??
        $t('basic-system.users.resetFailed');
      return;
    }
    resetOpen.value = false;
    resetPassword.value = '';
    resetPasswordConfirm.value = '';
    message.success($t('basic-system.users.resetDone'));
  } catch (error) {
    actionError.value = describeError(error, 'basic-system.users.resetFailed');
  } finally {
    busy.value = false;
  }
}

async function removeMember(member: OrganizationMember) {
  if (busy.value) return;
  if (isSelfMember(member, currentUserId.value)) {
    message.error($t('basic-system.users.deleteSelfBlocked'));
    return;
  }
  busy.value = true;
  actionError.value = '';
  try {
    const ok = await authStore.deleteMember(member.userId);
    if (!ok) {
      message.error(
        authStore.lastSessionError?.message ??
          $t('basic-system.users.deleteFailed'),
      );
      return;
    }
    message.success($t('basic-system.users.deleteDone'));
  } catch (error) {
    message.error(describeError(error, 'basic-system.users.deleteFailed'));
  } finally {
    busy.value = false;
    await load();
  }
}

async function openDetail(member: OrganizationMember) {
  detailOpen.value = true;
  detailMember.value = null;
  detailError.value = '';
  detailLoading.value = true;
  try {
    const result = await authStore.api.call('getMember', {
      params: { id: organizationId.value, userId: member.userId },
    });
    detailMember.value = result.member;
  } catch (error) {
    detailError.value = describeError(error, 'basic-system.users.detailFailed');
  } finally {
    detailLoading.value = false;
  }
}

onMounted(load);
</script>

<template>
  <div class="target-page users-page">
    <div class="ov-page-title">
      <span class="ov-page-title-icon"><i class="bi bi-person-badge"></i></span>
      <div>
        <h5>{{ $t('shell.menu.users') }}</h5>
        <p>{{ $t('basic-system.users.description') }}</p>
      </div>
    </div>
    <div v-if="!canRead" class="alert alert-warning" role="alert">
      {{ $t('basic-system.users.forbidden') }}
    </div>
    <template v-else>
      <div class="card oms-card oms-filter-card">
        <div class="card-body">
          <p class="text-muted small mb-1">
            {{ $t('basic-system.users.note') }}
          </p>
          <p v-if="!canManage" class="text-muted small mb-1">
            {{ $t('basic-system.users.manageReadOnly') }}
          </p>
          <p v-if="loadFailed" class="text-danger small mb-1" role="alert">
            {{ loadFailed }}
          </p>
          <p
            v-if="actionError && !createOpen && !editOpen && !resetOpen"
            class="text-danger small mb-2"
            role="alert"
          >
            {{ actionError }}
          </p>
          <div class="d-flex flex-wrap align-items-center gap-2">
            <InputSearch
              v-model:value="keywordInput"
              allow-clear
              class="w-56"
              :placeholder="$t('basic-system.users.keywordPlaceholder')"
              @search="search"
            />
            <Select
              v-model:value="filters.role"
              allow-clear
              class="w-40"
              :options="roleOptions"
              :placeholder="$t('basic-system.users.roleFilter')"
            />
            <Select
              v-model:value="filters.status"
              allow-clear
              class="w-32"
              :options="statusOptions"
              :placeholder="$t('common.status')"
            />
            <Button @click="resetFilters">{{ $t('common.reset') }}</Button>
            <span class="me-auto text-muted small">{{
              $t('basic-system.users.total', {
                total: counts.total,
                active: counts.active,
                disabled: counts.disabled,
              })
            }}</span>
            <Button
              v-if="canManage"
              data-testid="create-member-button"
              type="primary"
              @click="openCreate"
            >
              {{ $t('basic-system.users.createTitle') }}
            </Button>
          </div>
        </div>
      </div>
      <div class="card oms-card oms-list-card">
        <div class="card-header d-flex flex-wrap align-items-center gap-2">
          <span class="fw-semibold">{{
            $t('basic-system.users.totalTitle')
          }}</span>
          <span class="badge bg-secondary" data-testid="users-total">{{
            counts.total
          }}</span>
          <span class="text-muted small" data-testid="users-total-detail">{{
            $t('basic-system.users.total', {
              total: counts.total,
              active: counts.active,
              disabled: counts.disabled,
            })
          }}</span>
        </div>
        <div class="card-body p-0">
          <div class="oms-table-scroll">
            <table class="table table-hover oms-data-table mb-0">
              <thead>
                <tr>
                  <th v-for="col in columns" :key="String(col.key)">
                    {{ col.title }}
                  </th>
                </tr>
              </thead>
              <tbody>
                <tr
                  v-for="record in visibleMembers"
                  :key="record.userId"
                  :data-user-id="record.userId"
                >
                  <td>
                    {{
                      memberName(record) ||
                      $t('basic-system.users.memberNoName')
                    }}
                  </td>
                  <td>
                    {{ record.email || $t('basic-system.users.emailHidden') }}
                  </td>
                  <td>{{ $t(memberRoleLabelKey(record.role)) }}</td>
                  <td>
                    <span :class="memberStatusClass(record)">
                      {{ $t(memberStatusLabelKey(record)) }}
                    </span>
                  </td>
                  <td>
                    {{
                      record.createdAt ? formatDateTime(record.createdAt) : '—'
                    }}
                  </td>
                  <td>
                    <div class="d-flex flex-wrap gap-1">
                      <Button size="small" @click="openDetail(record)">
                        {{ $t('basic-system.users.view') }}
                      </Button>
                      <template v-if="canManage">
                        <Button size="small" @click="openEdit(record)">
                          {{ $t('basic-system.users.edit') }}
                        </Button>
                        <Button size="small" @click="openReset(record)">
                          {{ $t('basic-system.users.resetPassword') }}
                        </Button>
                        <Popconfirm
                          v-if="record.status === 'active'"
                          :disabled="isLastActiveAdmin(members, record)"
                          :ok-text="$t('basic-system.users.disable')"
                          :title="$t('basic-system.users.disableConfirm')"
                          @confirm="setStatus(record, 'disabled')"
                        >
                          <Button
                            danger
                            :disabled="isLastActiveAdmin(members, record)"
                            :title="
                              isLastActiveAdmin(members, record)
                                ? $t('basic-system.users.lastAdminHint')
                                : undefined
                            "
                            size="small"
                          >
                            {{ $t('basic-system.users.disable') }}
                          </Button>
                        </Popconfirm>
                        <Button
                          v-else
                          :loading="busy"
                          size="small"
                          @click="setStatus(record, 'active')"
                        >
                          {{ $t('basic-system.users.enable') }}
                        </Button>
                        <Popconfirm
                          :disabled="isSelfMember(record, currentUserId)"
                          :ok-text="$t('basic-system.users.delete')"
                          :title="$t('basic-system.users.deleteConfirm')"
                          @confirm="removeMember(record)"
                        >
                          <Button
                            danger
                            :disabled="isSelfMember(record, currentUserId)"
                            :title="
                              isSelfMember(record, currentUserId)
                                ? $t('basic-system.users.deleteSelfHint')
                                : undefined
                            "
                            size="small"
                            type="text"
                          >
                            {{ $t('basic-system.users.delete') }}
                          </Button>
                        </Popconfirm>
                      </template>
                    </div>
                  </td>
                </tr>
                <tr v-if="loading">
                  <td
                    :colspan="columns.length"
                    class="text-center text-muted py-5"
                  >
                    {{ $t('common.loading') }}
                  </td>
                </tr>
                <tr v-else-if="visibleMembers.length === 0">
                  <td
                    :colspan="columns.length"
                    class="text-center text-muted py-5"
                  >
                    {{
                      members.length === 0
                        ? $t('basic-system.users.empty')
                        : $t('basic-system.users.emptyFiltered')
                    }}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </template>
    <Modal
      v-model:open="createOpen"
      :confirm-loading="busy"
      :ok-text="$t('basic-system.users.createSubmit')"
      :title="$t('basic-system.users.createTitle')"
      @ok="submitCreate"
    >
      <div v-if="actionError" class="alert alert-danger" role="alert">
        {{ actionError }}
      </div>
      <p class="text-muted small">{{ $t('basic-system.users.createHint') }}</p>
      <div class="mb-3">
        <label class="form-label" for="create-email">{{
          $t('basic-system.users.createEmail')
        }}</label>
        <Input
          id="create-email"
          v-model:value="createEmail"
          autocomplete="off"
        />
      </div>
      <div class="mb-3">
        <label class="form-label" for="create-display-name">{{
          $t('basic-system.users.editDisplayName')
        }}</label>
        <Input
          id="create-display-name"
          v-model:value="createDisplayName"
          allow-clear
          :maxlength="40"
          :placeholder="$t('basic-system.users.editDisplayNamePlaceholder')"
        />
      </div>
      <div class="mb-3">
        <label class="form-label" for="create-role">{{
          $t('basic-system.users.inviteRole')
        }}</label>
        <Select
          id="create-role"
          v-model:value="createRole"
          class="w-100"
          :options="roleOptions"
        />
      </div>
      <div class="mb-3">
        <label class="form-label" for="create-password">{{
          $t('basic-system.users.initialPassword')
        }}</label>
        <InputPassword
          id="create-password"
          v-model:value="createPassword"
          autocomplete="new-password"
          :placeholder="
            $t('basic-system.users.passwordPlaceholder', {
              min: MEMBER_PASSWORD_MIN_LENGTH,
            })
          "
        />
      </div>
      <div class="mb-3">
        <label class="form-label" for="create-password-confirm">{{
          $t('basic-system.users.confirmPassword')
        }}</label>
        <InputPassword
          id="create-password-confirm"
          v-model:value="createPasswordConfirm"
          autocomplete="new-password"
          :placeholder="$t('basic-system.users.confirmPasswordPlaceholder')"
        />
      </div>
    </Modal>
    <Modal
      v-model:open="editOpen"
      :confirm-loading="busy"
      :ok-text="$t('basic-system.users.editSubmit')"
      :title="
        $t('basic-system.users.editTitle', {
          name: editing
            ? memberName(editing) || $t('basic-system.users.memberNoName')
            : '',
        })
      "
      @ok="submitEdit"
    >
      <div v-if="actionError" class="alert alert-danger" role="alert">
        {{ actionError }}
      </div>
      <div
        v-else-if="editingLastAdmin"
        class="alert alert-warning"
        data-testid="users-last-admin-hint"
        role="alert"
      >
        {{ $t('basic-system.users.lastAdminHint') }}
      </div>
      <p class="text-muted small">
        {{
          $t('basic-system.users.editEmailReadonly', {
            email: editing?.email || '—',
          })
        }}
      </p>
      <div class="mb-3">
        <label class="form-label" for="edit-display-name">{{
          $t('basic-system.users.editDisplayName')
        }}</label>
        <Input
          id="edit-display-name"
          v-model:value="editDisplayName"
          allow-clear
          :maxlength="40"
          :placeholder="$t('basic-system.users.editDisplayNamePlaceholder')"
        />
      </div>
      <div class="mb-3">
        <label class="form-label" for="edit-role">{{
          $t('basic-system.users.editRole')
        }}</label>
        <Select
          id="edit-role"
          v-model:value="editRole"
          class="w-100"
          :options="roleOptions"
        />
      </div>
      <div class="mb-3">
        <label class="form-label" for="edit-status">{{
          $t('basic-system.users.editStatus')
        }}</label>
        <Select
          id="edit-status"
          v-model:value="editStatus"
          class="w-100"
          :options="statusOptions"
        />
      </div>
    </Modal>
    <Modal
      v-model:open="resetOpen"
      :confirm-loading="busy"
      :ok-text="$t('basic-system.users.resetSubmit')"
      :title="
        $t('basic-system.users.resetTitle', {
          name: resetTarget
            ? memberName(resetTarget) || $t('basic-system.users.memberNoName')
            : '',
        })
      "
      @ok="submitReset"
    >
      <div v-if="actionError" class="alert alert-danger" role="alert">
        {{ actionError }}
      </div>
      <p class="text-muted small">
        {{
          $t('basic-system.users.resetEmail', {
            email: resetTarget?.email || '—',
          })
        }}
      </p>
      <div class="mb-3">
        <label class="form-label" for="reset-password">{{
          $t('basic-system.users.initialPassword')
        }}</label>
        <InputPassword
          id="reset-password"
          v-model:value="resetPassword"
          autocomplete="new-password"
          :placeholder="
            $t('basic-system.users.passwordPlaceholder', {
              min: MEMBER_PASSWORD_MIN_LENGTH,
            })
          "
        />
      </div>
      <div class="mb-3">
        <label class="form-label" for="reset-password-confirm">{{
          $t('basic-system.users.confirmPassword')
        }}</label>
        <InputPassword
          id="reset-password-confirm"
          v-model:value="resetPasswordConfirm"
          autocomplete="new-password"
          :placeholder="$t('basic-system.users.confirmPasswordPlaceholder')"
        />
      </div>
      <p class="text-muted small mb-0">
        {{ $t('basic-system.users.resetHint') }}
      </p>
    </Modal>
    <Modal
      v-model:open="detailOpen"
      :footer="null"
      :title="$t('basic-system.users.detailTitle')"
    >
      <p v-if="detailLoading" class="text-muted">{{ $t('common.loading') }}</p>
      <div v-else-if="detailError" class="alert alert-danger" role="alert">
        {{ detailError }}
      </div>
      <div
        v-else-if="detailMember"
        class="users-detail"
        data-testid="member-detail"
      >
        <dl class="row mb-0">
          <dt class="col-4">{{ $t('basic-system.users.colName') }}</dt>
          <dd class="col-8">
            {{
              memberName(detailMember) || $t('basic-system.users.memberNoName')
            }}
          </dd>
          <dt class="col-4">{{ $t('basic-system.users.colEmail') }}</dt>
          <dd class="col-8">
            {{ detailMember.email || $t('basic-system.users.emailHidden') }}
          </dd>
          <dt class="col-4">{{ $t('basic-system.users.colRole') }}</dt>
          <dd class="col-8">{{ $t(memberRoleLabelKey(detailMember.role)) }}</dd>
          <dt class="col-4">{{ $t('basic-system.users.colStatus') }}</dt>
          <dd class="col-8">
            <span :class="memberStatusClass(detailMember)">
              {{ $t(memberStatusLabelKey(detailMember)) }}
            </span>
          </dd>
          <dt class="col-4">{{ $t('basic-system.users.colCreatedAt') }}</dt>
          <dd class="col-8">
            {{
              detailMember.createdAt
                ? formatDateTime(detailMember.createdAt)
                : '—'
            }}
          </dd>
          <dt class="col-4">{{ $t('basic-system.users.colUserId') }}</dt>
          <dd class="col-8">{{ detailMember.userId }}</dd>
          <dt class="col-4">{{ $t('basic-system.users.colCompany') }}</dt>
          <dd class="col-8">
            {{
              memberCompanyLabel(
                authStore.currentOrganization?.organizationName ?? '',
                organizationId,
              )
            }}
          </dd>
        </dl>
      </div>
    </Modal>
  </div>
</template>
