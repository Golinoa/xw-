<script lang="ts" setup>
import type { Profile } from '@erp/contracts';

import { computed, onMounted, ref } from 'vue';

import { Button, Input, message } from 'ant-design-vue';

import { $t } from '#/locales';
import { useAuthStore } from '#/store';

import {
  DISPLAY_NAME_MAX_LENGTH,
  normalizeDisplayName,
  profileInitial,
  readOnlyText,
  serviceBadge,
  validateDisplayName,
} from './profile-display';

defineOptions({ name: 'Profile' });

const authStore = useAuthStore();

const profile = ref<null | Profile>(null);
const loading = ref(true);
const loadFailed = ref(false);
const displayName = ref('');
const submitting = ref(false);
const formError = ref('');

/**
 * 角色文案复用 shell.role.*（与侧栏、成员列表同一套映射）。
 * 三处各写一份「管理员/业务操作员」，迟早同一个角色出现两个叫法。
 */
const roleLabelKey = computed(() => {
  const role = profile.value?.role;
  return role ? `shell.role.${role}` : null;
});

/** 头像块按当前输入即时算首字：保存前也能看出改成了谁，没有名字时用「?」而不是邮箱首字母。 */
const avatarText = computed(() => profileInitial(displayName.value));

/** 有效期只做「状态 + 日期 → 文案」的映射，日期缺失时由 serviceBadge 降级，不在这里补日期。 */
const service = computed(() => {
  const current = profile.value;
  return current ? serviceBadge(current.serviceStatus, current.serviceEndsOn) : null;
});

/** 只读字段统一走 readOnlyText：null / 空串都收敛成 null，模板只负责显示「未设置」。 */
const organizationName = computed(() => readOnlyText(profile.value?.organizationName));
const loginEmail = computed(() => readOnlyText(authStore.session?.user.email));

/**
 * 读取是页面唯一的入口：加载失败时保留「重试」，但不清空 profile——
 * 保存显示名失败后重试一次不该把已经读到的公司名、有效期一起抹掉。
 */
async function load() {
  loading.value = true;
  loadFailed.value = false;
  try {
    const result = await authStore.api.call('getProfile');
    profile.value = result.profile;
    displayName.value = result.profile.displayName ?? '';
    // 右上角显示名来自 userInfo（登录时只有邮箱）。这里回写一次，
    // 避免「资料页明明写了名字、头像旁边还是邮箱」的割裂感。
    authStore.applyDisplayName(result.profile.displayName);
  } catch {
    loadFailed.value = true;
  } finally {
    loading.value = false;
  }
}

/**
 * 保存显示名：先本地校验再发请求。契约的 max(40) 与服务端 trim 都在这里对齐一次，
 * 免得用户看到的是「提交的内容不合法」这种与输入框无关的报错。
 */
async function save() {
  const error = validateDisplayName(displayName.value);
  if (error) {
    formError.value = $t(`shell.profile.${error}`, { max: DISPLAY_NAME_MAX_LENGTH });
    return;
  }
  formError.value = '';
  submitting.value = true;
  try {
    const result = await authStore.api.call('updateProfile', {
      body: { displayName: normalizeDisplayName(displayName.value) },
    });
    profile.value = result.profile;
    displayName.value = result.profile.displayName ?? '';
    authStore.applyDisplayName(result.profile.displayName);
    message.success($t('shell.profile.saved'));
  } catch {
    formError.value = $t('shell.profile.saveFailed');
  } finally {
    submitting.value = false;
  }
}

onMounted(() => void load());
</script>
<template>
  <div class="target-page profile-page">
    <div class="ov-page-title">
      <h5 class="mb-1">{{ $t('shell.profile.pageTitle') }}</h5>
      <p class="mb-0">{{ $t('shell.profile.pageDescription') }}</p>
    </div>

    <div v-if="loadFailed" class="alert alert-warning d-flex align-items-center gap-2" role="alert">
      <i class="bi bi-exclamation-triangle"></i>
      <span>{{ $t('shell.profile.loadFailed') }}</span>
      <a class="ms-auto" href="javascript:void(0)" @click="load">
        {{ $t('shell.common.retry') }}
      </a>
    </div>

    <div class="card oms-card" style="max-width: 720px">
      <div class="card-body">
        <div class="d-flex align-items-center gap-3 mb-4">
          <div class="profile-avatar">{{ avatarText }}</div>
          <div class="min-w-0">
            <div class="fw-semibold text-truncate">
              {{ displayName || $t('shell.profile.notSet') }}
            </div>
            <div class="text-muted small text-truncate">
              {{ loginEmail ?? $t('shell.profile.notSet') }}
            </div>
          </div>
        </div>

        <div v-if="loading" class="text-muted small mb-3">
          {{ $t('shell.profile.loading') }}
        </div>

        <div class="mb-4" style="max-width: 460px">
          <label class="form-label small text-muted" for="profile-display-name">
            {{ $t('shell.profile.displayName') }}
          </label>
          <div class="d-flex gap-2">
            <Input
              id="profile-display-name"
              v-model:value="displayName"
              :disabled="loading || submitting"
              :maxlength="DISPLAY_NAME_MAX_LENGTH"
              :placeholder="$t('shell.profile.displayNamePlaceholder')"
            />
            <Button
              :disabled="loading"
              :loading="submitting"
              data-testid="profile-save"
              type="primary"
              @click="save"
            >
              {{ $t('shell.profile.save') }}
            </Button>
          </div>
          <p v-if="formError" class="text-danger small mt-2 mb-0" role="alert">
            {{ formError }}
          </p>
        </div>

        <dl class="row mb-0 profile-fields">
          <dt class="col-sm-3 small text-muted">{{ $t('shell.profile.loginEmail') }}</dt>
          <dd class="col-sm-9">{{ loginEmail ?? $t('shell.profile.notSet') }}</dd>

          <dt class="col-sm-3 small text-muted">{{ $t('shell.profile.role') }}</dt>
          <dd class="col-sm-9">
            {{ roleLabelKey ? $t(roleLabelKey) : $t('shell.profile.notSet') }}
          </dd>

          <dt class="col-sm-3 small text-muted">{{ $t('shell.profile.organization') }}</dt>
          <dd class="col-sm-9">{{ organizationName ?? $t('shell.profile.notSet') }}</dd>

          <dt class="col-sm-3 small text-muted">{{ $t('shell.profile.service') }}</dt>
          <dd class="col-sm-9">
            {{ service ? (service.date ? $t(service.key, { date: service.date }) : $t(service.key)) : '—' }}
          </dd>
        </dl>
      </div>
    </div>
  </div>
</template>
