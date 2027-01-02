<script lang="ts" setup>
import type { ShareEntityType, ShareLink } from '@erp/contracts';

import { computed, reactive, ref, watch } from 'vue';

import { DEFAULT_SHARE_LINK_OPTIONS } from '@erp/contracts';
import { message, Modal, Popconfirm, Switch } from 'ant-design-vue';

import { ApiClientError } from '#/lib/api-client';
import { formatDateTime } from '#/lib/format';
import { $t } from '#/locales';
import { useAuthStore } from '#/store';

import {
  normalizeShareExpiry,
  shareLinkStatus,
  shareLinkUrl,
} from './share-link-display';

/**
 * 对外分享链接弹窗（M5）：
 * - 线路列表行操作「分享」/ 订单详情右上「分享给客户」共用；
 * - 可选有效期、显示项开关，生成后复制 `/s/<token>`；
 * - 列表展示访问次数、最近访问时间与撤销入口。
 */
const props = defineProps<{
  entityId: string;
  entityName?: string;
  entityType: ShareEntityType;
  open: boolean;
}>();

const emit = defineEmits<{ 'update:open': [value: boolean] }>();

const authStore = useAuthStore();
const loading = ref(false);
const saving = ref(false);
const error = ref('');
const links = ref<ShareLink[]>([]);
const expiresAt = ref('');
const options = reactive({ ...DEFAULT_SHARE_LINK_OPTIONS.route });

const title = computed(() =>
  props.entityType === 'order'
    ? $t('business-resources.share.orderTitle')
    : $t('business-resources.share.title'),
);

function resetOptions() {
  Object.assign(options, DEFAULT_SHARE_LINK_OPTIONS[props.entityType]);
}

async function loadLinks() {
  if (!props.entityId) return;
  loading.value = true;
  error.value = '';
  try {
    const result = await authStore.api.call('listShareLinks', {
      body: { entityType: props.entityType, entityId: props.entityId },
    });
    links.value = result.items;
  } catch (error_) {
    error.value =
      error_ instanceof ApiClientError ? error_.message : $t('business-resources.share.loadFailed');
    links.value = [];
  } finally {
    loading.value = false;
  }
}

function shareUrl(link: ShareLink): string {
  const origin = typeof window === 'undefined' ? '' : window.location.origin;
  return shareLinkUrl(link.token, origin);
}

function linkStatus(link: ShareLink): 'active' | 'expired' | 'revoked' {
  return shareLinkStatus(link);
}

async function copyLink(link: ShareLink) {
  const url = shareUrl(link);
  try {
    await navigator.clipboard.writeText(url);
    message.success($t('business-resources.share.copied'));
  } catch {
    message.warning($t('business-resources.share.copyFailed'));
  }
}

async function createLink() {
  error.value = '';
  if (!props.entityId) {
    error.value = $t('business-resources.share.createFailed');
    return;
  }
  const expiry = normalizeShareExpiry(expiresAt.value);
  const expiresAtIso = expiry.iso;
  if (!expiry.valid) {
    message.warning($t('business-resources.share.expiresHint'));
    return;
  }
  saving.value = true;
  try {
    const result = await authStore.api.call('createShareLink', {
      body: {
        entityType: props.entityType,
        entityId: props.entityId,
        options: {
          showContact: options.showContact,
          showDescriptions: options.showDescriptions,
          showImages: options.showImages,
          showPrice: props.entityType === 'route' ? false : options.showPrice,
        },
        expiresAt: expiresAtIso,
      },
    });
    links.value = [result.link, ...links.value];
    await copyLink(result.link);
  } catch (error_) {
    error.value =
      error_ instanceof ApiClientError
        ? error_.message
        : $t('business-resources.share.createFailed');
  } finally {
    saving.value = false;
  }
}

async function revokeLink(link: ShareLink) {
  error.value = '';
  try {
    await authStore.api.call('revokeShareLink', { params: { linkId: link.id } });
    await loadLinks();
  } catch (error_) {
    error.value =
      error_ instanceof ApiClientError
        ? error_.message
        : $t('business-resources.share.revokeFailed');
  }
}

function displayTime(value: null | string): string {
  return value ? formatDateTime(value) : $t('business-resources.share.never');
}

watch(
  () => [props.open, props.entityId, props.entityType] as const,
  ([open]) => {
    if (!open) return;
    resetOptions();
    expiresAt.value = '';
    error.value = '';
    links.value = [];
    void loadLinks();
  },
  { immediate: true },
);
</script>

<template>
  <Modal
    :footer="null"
    :open="open"
    :title="title"
    :width="640"
    data-testid="share-link-modal"
    @update:open="emit('update:open', $event)"
  >
    <p class="text-muted small mb-3">
      {{ $t('business-resources.share.description') }}
      <span v-if="entityName">· {{ entityName }}</span>
    </p>

    <div class="row g-3 mb-3">
      <div class="col-12 col-md-6">
        <label class="form-label small fw-semibold" for="share-expires-at">
          {{ $t('business-resources.share.expiresAt') }}
        </label>
        <input
          id="share-expires-at"
          v-model="expiresAt"
          class="form-control form-control-sm"
          data-testid="share-expires-at"
          type="datetime-local"
        />
        <div class="form-text">{{ $t('business-resources.share.expiresHint') }}</div>
      </div>
      <div class="col-12 col-md-6">
        <div class="d-flex flex-column gap-2 pt-md-4">
          <label class="d-flex align-items-center gap-2 small">
            <Switch
              v-model:checked="options.showImages"
              data-testid="share-option-images"
              size="small"
            />
            {{ $t('business-resources.share.showImages') }}
          </label>
          <label class="d-flex align-items-center gap-2 small">
            <Switch
              v-model:checked="options.showDescriptions"
              data-testid="share-option-descriptions"
              size="small"
            />
            {{ $t('business-resources.share.showDescriptions') }}
          </label>
          <label class="d-flex align-items-center gap-2 small">
            <Switch
              v-model:checked="options.showContact"
              data-testid="share-option-contact"
              size="small"
            />
            {{ $t('business-resources.share.showContact') }}
          </label>
          <label
            v-if="entityType === 'order'"
            class="d-flex align-items-center gap-2 small"
          >
            <Switch
              v-model:checked="options.showPrice"
              data-testid="share-option-price"
              size="small"
            />
            {{ $t('business-resources.share.showPrice') }}
          </label>
          <div v-else class="form-text">{{ $t('business-resources.share.routePriceHint') }}</div>
        </div>
      </div>
    </div>
    <p class="text-muted small">{{ $t('business-resources.share.salesContactHint') }}</p>

    <button
      class="btn btn-primary w-100 mb-3"
      :disabled="saving"
      data-testid="share-create-button"
      type="button"
      @click="createLink"
    >
      {{
        saving
          ? $t('business-resources.share.creating')
          : $t('business-resources.share.create')
      }}
    </button>

    <div v-if="error" class="alert alert-danger py-2 small" role="alert">{{ error }}</div>

    <div class="d-flex align-items-center justify-content-between mb-2">
      <h6 class="mb-0">{{ $t('business-resources.share.links') }}</h6>
      <span v-if="loading" class="text-muted small">…</span>
    </div>
    <div v-if="!loading && links.length === 0" class="text-muted small py-3 text-center">
      {{ $t('business-resources.share.empty') }}
    </div>
    <div
      v-for="link in links"
      :key="link.id"
      class="border border-border rounded p-2 mb-2"
      data-testid="share-link-row"
    >
      <div class="d-flex flex-wrap align-items-center gap-2 mb-1">
        <span
          class="badge"
          :class="{
            'bg-success-subtle text-success-emphasis': linkStatus(link) === 'active',
            'bg-secondary-subtle text-secondary-emphasis': linkStatus(link) === 'revoked',
            'bg-warning-subtle text-warning-emphasis': linkStatus(link) === 'expired',
          }"
        >
          {{ $t(`business-resources.share.${linkStatus(link)}`) }}
        </span>
        <span class="small text-muted">
          {{ $t('business-resources.share.viewCount') }}：{{ link.viewCount }}
        </span>
        <span class="small text-muted">
          {{ $t('business-resources.share.lastViewed') }}：{{ displayTime(link.lastViewedAt) }}
        </span>
      </div>
      <div class="input-group input-group-sm mb-1">
        <input
          class="form-control"
          data-testid="share-link-url"
          :value="shareUrl(link)"
          readonly
          type="text"
        />
        <button
          class="btn btn-outline-secondary"
          :disabled="linkStatus(link) !== 'active'"
          type="button"
          @click="copyLink(link)"
        >
          {{ $t('business-resources.share.copy') }}
        </button>
        <Popconfirm
          v-if="linkStatus(link) !== 'revoked'"
          :ok-text="$t('business-resources.share.revoke')"
          :title="$t('business-resources.share.revokeConfirm')"
          @confirm="revokeLink(link)"
        >
          <button class="btn btn-outline-danger" type="button">
            {{ $t('business-resources.share.revoke') }}
          </button>
        </Popconfirm>
      </div>
      <div class="small text-muted">
        {{ $t('business-resources.share.expiresLabel') }}：{{ displayTime(link.expiresAt) }}
        · {{ $t('business-resources.share.createdAt') }}：{{ displayTime(link.createdAt) }}
      </div>
    </div>
  </Modal>
</template>
