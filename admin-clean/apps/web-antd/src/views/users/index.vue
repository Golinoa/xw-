<script lang="ts" setup>
import type {
  OrganizationInvitation,
  OrganizationInvitationRecord,
  OrganizationMember,
  Permission,
} from '@erp/contracts';

import { computed, onMounted, reactive, ref } from 'vue';

import { authorizationForRole, PERMISSIONS } from '@erp/contracts';
import { Button, Input, InputSearch, message, Modal, Popconfirm, Select } from 'ant-design-vue';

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
  MEMBER_ROLE_OPTIONS,
  MEMBER_STATUS_OPTIONS,
  memberCompanyLabel,
  memberName,
  memberRoleLabelKey,
  memberStatusClass,
  memberStatusLabelKey,
  memberUpdateBlock,
} from './users-display';
import {
  canResend,
  canRevoke,
  invitationAcceptedText,
  invitationExpiryText,
  invitationShareText,
  invitationStatusClass,
  invitationStatusLabelKey,
  isInvitationConflict,
  sortInvitations,
} from './users-invitation-display';

defineOptions({ name: 'Users' });

const authStore = useAuthStore();

const members = ref<OrganizationMember[]>([]);
const loading = ref(true);
const loadFailed = ref('');
const busy = ref(false);
const actionError = ref('');

const invitations = ref<OrganizationInvitationRecord[]>([]);
const invitationsLoading = ref(true);
const invitationsFailed = ref('');
/** 正在重发/撤销的那条邀请：只让那一行的按钮转圈，不锁整页。 */
const invitationBusyId = ref('');

const keywordInput = ref('');
const filters = reactive<{
  keyword: string;
  role: '' | OrganizationMember['role'];
  status: '' | OrganizationMember['status'];
}>({ keyword: '', role: '', status: '' });

const inviteOpen = ref(false);
/** 邮件通道不可用时的降级结果：链接 + 一次性密码，只能在这里展示一次。 */
const inviteResult = ref<null | OrganizationInvitation>(null);
/** 回执弹框里要一起转发出去的邮箱：新建时取输入框，重发时取列表行。 */
const inviteResultEmail = ref('');
/** 结果弹框的标题：新建邀请与重发邀请的结论不同，不能说成同一件事。 */
const inviteResultTitleKey = ref('basic-system.users.inviteManualTitle');
const inviteEmail = ref('');
const inviteRole = ref<OrganizationMember['role']>('operator');
const editOpen = ref(false);
const editing = ref<null | OrganizationMember>(null);
const editRole = ref<OrganizationMember['role']>('operator');
const editStatus = ref<OrganizationMember['status']>('active');
/** 昵称输入框的原始内容：是否提交、提交什么由 displayNamePatch 决定。 */
const editDisplayName = ref('');

const permissions = computed<readonly Permission[]>(() => {
  const role = authStore.currentOrganization?.role;
  return role ? authorizationForRole(role).permissions : [];
});
const canRead = computed(() => permissions.value.includes(PERMISSIONS.ORGANIZATION_READ));
const canManage = computed(() => permissions.value.includes(PERMISSIONS.MEMBER_MANAGE));

const organizationId = computed(() => authStore.currentOrganization?.organizationId ?? '');
/**
 * 公司名：成员接口不带公司名，只能从 getCompanySettings 取。
 * 没有 settings 读权限或接口失败时留空，表格退回组织 ID，不伪造。
 */
const companyName = ref('');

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

const roleOptions = MEMBER_ROLE_OPTIONS.map((role) => ({
  label: $t(memberRoleLabelKey(role)),
  value: role,
}));
const statusOptions = MEMBER_STATUS_OPTIONS.map((status) => ({
  label:
    status === 'active'
      ? $t('basic-system.users.statusActive')
      : $t('basic-system.users.statusDisabled'),
  value: status,
}));

const columns = [
  { dataIndex: 'displayName', key: 'displayName', title: $t('basic-system.users.colName') },
  { key: 'company', title: $t('basic-system.users.colCompany'), width: 200 },
  { dataIndex: 'userId', key: 'userId', title: $t('basic-system.users.colUserId') },
  { dataIndex: 'role', key: 'role', title: $t('basic-system.users.colRole'), width: 120 },
  { dataIndex: 'status', key: 'status', title: $t('basic-system.users.colStatus'), width: 100 },
  { key: 'action', title: $t('basic-system.users.colAction'), width: 200 },
];

const invitationColumns = [
  { key: 'email', title: $t('basic-system.users.inviteColEmail') },
  { key: 'role', title: $t('basic-system.users.inviteColRole'), width: 120 },
  { key: 'status', title: $t('basic-system.users.inviteColStatus'), width: 120 },
  { key: 'createdAt', title: $t('basic-system.users.inviteColCreatedAt'), width: 180 },
  { key: 'expiresAt', title: $t('basic-system.users.inviteColExpiresAt'), width: 200 },
  { key: 'inviteAction', title: $t('basic-system.users.inviteColAction'), width: 200 },
];

/** 邀请行 + 已经拼好的文案：模板里只做展示，不在 v-for 里反复调 $t。 */
interface InvitationRow extends OrganizationInvitationRecord {
  statusText: string;
  expiryText: string;
  acceptedText: string;
}

const invitationRows = computed<InvitationRow[]>(() => {
  const now = new Date();
  return sortInvitations(invitations.value).map((invitation) => {
    const expiry = invitationExpiryText(invitation, now);
    const accepted = invitationAcceptedText(invitation);
    return {
      ...invitation,
      statusText: $t(invitationStatusLabelKey(invitation)),
      // $t 的类型不接受 undefined 作为具名参数，而 params 只在带占位符时才存在。
      expiryText: $t(expiry.key, expiry.params ?? {}),
      acceptedText: accepted ? $t(accepted.key, accepted.params ?? {}) : '',
    };
  });
});

function describeError(error: unknown, fallbackKey: string): string {
  return error instanceof ApiClientError ? error.message : $t(fallbackKey);
}

async function load() {
  if (!canRead.value) {
    members.value = [];
    invitations.value = [];
    loading.value = false;
    invitationsLoading.value = false;
    return;
  }
  loading.value = true;
  loadFailed.value = '';
  try {
    const result = await authStore.api.call('listMembers', {
      params: { id: authStore.currentOrganization?.organizationId ?? '' },
    });
    members.value = result.members;
  } catch (error) {
    members.value = [];
    loadFailed.value = describeError(error, 'basic-system.users.loadFailed');
  } finally {
    loading.value = false;
  }
  // 公司名与邀请记录各自失败各自提示，谁也不拖垮成员列表。
  await Promise.all([loadCompanyName(), loadInvitations()]);
}

/**
 * 邀请记录单独取一次。
 *
 * 失败只写 invitationsFailed：这一块是成员列表的附加信息，接口 403 或超时
 * 不应该把整页打成错误态，成员该看的照样能看。
 */
async function loadInvitations() {
  const id = organizationId.value;
  if (!canRead.value || !id) {
    invitations.value = [];
    invitationsLoading.value = false;
    return;
  }
  invitationsLoading.value = true;
  invitationsFailed.value = '';
  try {
    const result = await authStore.api.call('listInvitations', { params: { id } });
    invitations.value = result.invitations;
  } catch (error) {
    invitations.value = [];
    invitationsFailed.value = describeError(error, 'basic-system.users.inviteListFailed');
  } finally {
    invitationsLoading.value = false;
  }
}

/**
 * 公司名单独取一次，失败不算列表失败：没有 settings 读权限时这一列照常显示组织 ID。
 * 只有成功拿到 companyName 才覆盖，避免一次 403 把已有值清空。
 */
async function loadCompanyName() {
  try {
    const settings = await authStore.api.call('getCompanySettings');
    const name = (settings.data?.companyName ?? '').trim();
    if (name) companyName.value = name;
  } catch {
    // 无权限或接口异常：保留空值，表格退回组织 ID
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
      actionError.value =
        authStore.lastSessionError?.message ?? $t('basic-system.users.inviteFailed');
      return;
    }
    inviteOpen.value = false;
    // 邮件真发出去才报成功；没发出去就把链接和一次性密码交给管理员，不再当失败处理。
    if (invitation.delivery === 'email') {
      message.success($t('basic-system.users.inviteDone', { expiresAt: invitation.expiresAt }));
    } else {
      inviteResultTitleKey.value = 'basic-system.users.inviteManualTitle';
      inviteResult.value = invitation;
      inviteResultEmail.value = inviteEmail.value.trim();
    }
    await load();
  } catch (error) {
    actionError.value = describeError(error, 'basic-system.users.inviteFailed');
  } finally {
    busy.value = false;
  }
}

/**
 * 重发邀请。
 *
 * 走邮件通道时只报一句「已重新发送」；没走成邮件（manual / reused）就把新的
 * 接受链接与一次性密码弹出来——这两样后端只回一次，错过就得再重发一遍。
 */
async function resendInvitation(invitation: OrganizationInvitationRecord) {
  if (invitationBusyId.value) return;
  invitationBusyId.value = invitation.id;
  try {
    const result = await authStore.api.call('resendInvitation', {
      params: { id: organizationId.value, invitationId: invitation.id },
    });
    if (result.invitation.delivery === 'email') {
      message.success($t('basic-system.users.inviteResendDone'));
    } else {
      inviteResultTitleKey.value = 'basic-system.users.inviteResendResultTitle';
      inviteResult.value = result.invitation;
      inviteResultEmail.value = invitation.email;
    }
    await loadInvitations();
  } catch (error) {
    message.error(describeError(error, 'basic-system.users.inviteResendFailed'));
  } finally {
    invitationBusyId.value = '';
  }
}

/**
 * 撤销邀请。
 *
 * 409 CONFLICT 表示这条邀请已经被接受了：那句通用文案「状态冲突」会让人以为
 * 点错了按钮，这里单独说清，并且照样刷新列表——列表里那条其实已经变了。
 */
async function revokeInvitation(invitation: OrganizationInvitationRecord) {
  if (invitationBusyId.value) return;
  invitationBusyId.value = invitation.id;
  try {
    await authStore.api.call('revokeInvitation', {
      params: { id: organizationId.value, invitationId: invitation.id },
    });
    message.success($t('basic-system.users.inviteRevokeDone'));
  } catch (error) {
    message.error(
      isInvitationConflict(error)
        ? $t('basic-system.users.inviteRevokeConflict')
        : describeError(error, 'basic-system.users.inviteRevokeFailed'),
    );
  } finally {
    invitationBusyId.value = '';
    await loadInvitations();
  }
}

/**
 * 把「链接 + 临时密码 + 有效期」拼成一段话复制走。
 *
 * 单独复制链接和单独复制密码，转发时很容易只发出一半；拼好的一段粘进微信
 * 就是完整的一次通知，对方照着做就能完成首次登录并设置自己的密码。
 */
function copyFullInvitation() {
  if (!inviteResult.value) return;
  void copyInvite(
    invitationShareText(inviteResult.value, inviteResultEmail.value, {
      email: $t('basic-system.users.inviteShareEmail'),
      expiresAt: $t('basic-system.users.inviteShareExpiresAt'),
      hint: $t('basic-system.users.inviteShareHint'),
      link: $t('basic-system.users.inviteShareLink'),
      password: $t('basic-system.users.inviteSharePassword'),
    }),
  );
}

async function copyInvite(text: string) {
  try {
    await navigator.clipboard.writeText(text);
    message.success($t('basic-system.users.inviteCopied'));
  } catch {
    message.error($t('basic-system.users.inviteCopyFailed'));
  }
}

function closeInviteResult() {
  inviteResult.value = null;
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
  if (memberUpdateBlock(members.value, member, next.role, next.status) === 'last_admin') {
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
        authStore.lastSessionError?.message ?? $t('basic-system.users.editFailed');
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
  if (memberUpdateBlock(members.value, member, member.role, status) === 'last_admin') {
    message.error($t('basic-system.users.lastAdminDisableBlocked'));
    return;
  }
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
          <p class="text-muted small mb-1">{{ $t('basic-system.users.note') }}</p>
          <p v-if="!canManage" class="text-muted small mb-1">
            {{ $t('basic-system.users.manageReadOnly') }}
          </p>
          <p v-if="loadFailed" class="text-danger small mb-1" role="alert">{{ loadFailed }}</p>
          <p
            v-if="actionError && !inviteOpen && !editOpen"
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
            <Button v-if="canManage" type="primary" @click="openInvite">
              {{ $t('basic-system.users.inviteTitle') }}
            </Button>
          </div>
        </div>
      </div>
      <div class="card oms-card oms-list-card">
        <div class="card-header d-flex flex-wrap align-items-center gap-2">
          <span class="fw-semibold">{{ $t('basic-system.users.totalTitle') }}</span>
          <span class="badge bg-secondary" data-testid="users-total">{{ counts.total }}</span>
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
                  <th v-for="col in columns" :key="String(col.key)">{{ col.title }}</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="record in visibleMembers" :key="record.userId">
                  <td>{{ memberName(record) || $t('basic-system.users.memberNoName') }}</td>
                  <td>{{ memberCompanyLabel(companyName, organizationId) }}</td>
                  <td>{{ record.userId }}</td>
                  <td>{{ $t(memberRoleLabelKey(record.role)) }}</td>
                  <td>
                    <span :class="memberStatusClass(record)">
                      {{ $t(memberStatusLabelKey(record)) }}
                    </span>
                  </td>
                  <td>
                    <div v-if="canManage" class="d-flex gap-2">
                      <Button size="small" @click="openEdit(record)">
                        {{ $t('basic-system.users.edit') }}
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
                      <Button v-else :loading="busy" size="small" @click="setStatus(record, 'active')">
                        {{ $t('basic-system.users.enable') }}
                      </Button>
                    </div>
                    <span v-else class="text-muted">—</span>
                  </td>
                </tr>
                <tr v-if="loading">
                  <td :colspan="columns.length" class="text-center text-muted py-5">
                    {{ $t('common.loading') }}
                  </td>
                </tr>
                <tr v-else-if="visibleMembers.length === 0">
                  <td :colspan="columns.length" class="text-center text-muted py-5">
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
      <div class="card oms-card oms-list-card">
        <div class="card-header d-flex flex-wrap align-items-center gap-2">
          <span class="fw-semibold">{{ $t('basic-system.users.inviteListTitle') }}</span>
          <span class="badge bg-secondary" data-testid="invitations-total">{{
            invitationRows.length
          }}</span>
          <span v-if="invitationsFailed" class="text-danger small ms-auto" role="alert">{{
            invitationsFailed
          }}</span>
        </div>
        <div class="card-body p-0">
          <div class="oms-table-scroll">
            <table class="table table-hover oms-data-table mb-0">
              <thead>
                <tr>
                  <th v-for="col in invitationColumns" :key="String(col.key)">{{ col.title }}</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="record in invitationRows" :key="record.id" :data-invitation="record.id">
                  <td>{{ record.email }}</td>
                  <td>{{ $t(memberRoleLabelKey(record.role)) }}</td>
                  <td>
                    <span :class="invitationStatusClass(record)">{{ record.statusText }}</span>
                  </td>
                  <td>{{ formatDateTime(record.createdAt) }}</td>
                  <td>{{ record.expiryText }}</td>
                  <td>
                    <div v-if="canManage && canResend(record)" class="d-flex gap-2">
                      <Button
                        size="small"
                        :loading="invitationBusyId === record.id"
                        @click="resendInvitation(record)"
                      >
                        {{ $t('basic-system.users.inviteResend') }}
                      </Button>
                      <Popconfirm
                        v-if="canRevoke(record)"
                        :ok-text="$t('basic-system.users.inviteRevoke')"
                        :title="$t('basic-system.users.inviteRevokeConfirm')"
                        @confirm="revokeInvitation(record)"
                      >
                        <Button danger :disabled="invitationBusyId === record.id" size="small">
                          {{ $t('basic-system.users.inviteRevoke') }}
                        </Button>
                      </Popconfirm>
                    </div>
                    <span v-else-if="record.acceptedText" class="text-muted small">
                      {{ record.acceptedText }}
                    </span>
                    <span v-else class="text-muted">—</span>
                  </td>
                </tr>
                <tr v-if="invitationsLoading">
                  <td :colspan="invitationColumns.length" class="text-center text-muted py-4">
                    {{ $t('common.loading') }}
                  </td>
                </tr>
                <tr v-else-if="invitationRows.length === 0">
                  <td :colspan="invitationColumns.length" class="text-center text-muted py-4">
                    {{ $t('basic-system.users.inviteEmpty') }}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </template>
    <Modal
      v-model:open="inviteOpen"
      :confirm-loading="busy"
      :ok-text="$t('basic-system.users.inviteSubmit')"
      :title="$t('basic-system.users.inviteTitle')"
      @ok="submitInvite"
    >
      <div v-if="actionError" class="alert alert-danger" role="alert">{{ actionError }}</div>
      <div class="mb-3">
        <label class="form-label" for="invite-email">{{
          $t('basic-system.users.inviteEmail')
        }}</label>
        <Input id="invite-email" v-model:value="inviteEmail" autocomplete="off" />
      </div>
      <div class="mb-3">
        <label class="form-label" for="invite-role">{{ $t('basic-system.users.inviteRole') }}</label>
        <Select id="invite-role" v-model:value="inviteRole" class="w-100" :options="roleOptions" />
      </div>
    </Modal>
    <Modal
      :footer="null"
      :open="Boolean(inviteResult)"
      :title="$t(inviteResultTitleKey)"
      @cancel="closeInviteResult"
    >
      <template v-if="inviteResult">
        <div class="alert alert-warning" role="alert">
          {{
            inviteResult.delivery === 'reused'
              ? $t('basic-system.users.inviteReusedNotice')
              : $t('basic-system.users.inviteManualNotice')
          }}
        </div>
        <div v-if="inviteResult.acceptUrl" class="mb-3">
          <label class="form-label" for="invite-accept-link">{{
            $t('basic-system.users.inviteAcceptLink')
          }}</label>
          <div class="d-flex gap-2">
            <Input id="invite-accept-link" :value="inviteResult.acceptUrl" readonly />
            <Button @click="copyInvite(inviteResult.acceptUrl)">
              {{ $t('basic-system.users.inviteCopy') }}
            </Button>
          </div>
        </div>
        <p v-else class="text-muted small">{{ $t('basic-system.users.inviteNoLink') }}</p>
        <div v-if="inviteResult.temporaryPassword" class="mb-3">
          <label class="form-label" for="invite-temp-password">{{
            $t('basic-system.users.inviteTemporaryPassword')
          }}</label>
          <div class="d-flex gap-2">
            <Input
              id="invite-temp-password"
              :value="inviteResult.temporaryPassword"
              readonly
            />
            <Button @click="copyInvite(inviteResult.temporaryPassword)">
              {{ $t('basic-system.users.inviteCopy') }}
            </Button>
          </div>
        </div>
        <p v-else-if="inviteResult.delivery === 'manual'" class="text-muted small">
          {{ $t('basic-system.users.invitePasswordMissing') }}
        </p>
        <p class="text-muted small mb-0">
          {{ $t('basic-system.users.inviteExpiresAt', { expiresAt: inviteResult.expiresAt }) }}
        </p>
        <p class="text-muted small mb-0">{{ $t('basic-system.users.inviteShareHint') }}</p>
        <div class="d-flex justify-content-between mt-3">
          <Button data-testid="invite-copy-all" @click="copyFullInvitation">
            {{ $t('basic-system.users.inviteShare') }}
          </Button>
          <Button type="primary" @click="closeInviteResult">
            {{ $t('basic-system.users.inviteClose') }}
          </Button>
        </div>
      </template>
    </Modal>
    <Modal
      v-model:open="editOpen"
      :confirm-loading="busy"
      :ok-text="$t('basic-system.users.editSubmit')"
      :title="
        $t('basic-system.users.editTitle', {
          name: editing ? memberName(editing) || $t('basic-system.users.memberNoName') : '',
        })
      "
      @ok="submitEdit"
    >
      <div v-if="actionError" class="alert alert-danger" role="alert">{{ actionError }}</div>
      <div
        v-else-if="editingLastAdmin"
        class="alert alert-warning"
        data-testid="users-last-admin-hint"
        role="alert"
      >
        {{ $t('basic-system.users.lastAdminHint') }}
      </div>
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
        <label class="form-label" for="edit-role">{{ $t('basic-system.users.editRole') }}</label>
        <Select id="edit-role" v-model:value="editRole" class="w-100" :options="roleOptions" />
      </div>
      <div class="mb-3">
        <label class="form-label" for="edit-status">{{ $t('basic-system.users.editStatus') }}</label>
        <Select
          id="edit-status"
          v-model:value="editStatus"
          class="w-100"
          :options="statusOptions"
        />
      </div>
    </Modal>
  </div>
</template>
