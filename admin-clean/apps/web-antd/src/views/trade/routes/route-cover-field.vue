<script lang="ts" setup>
import type { RouteCoverResponse } from '@erp/contracts';

import { onMounted, ref, watch } from 'vue';

import { $t } from '#/locales';
import { useAuthStore } from '#/store';

import { loadAttachmentUrls, uploadRouteImage } from './route-image-upload';

/**
 * 线路封面（M4）：单张、16:9 裁切预览、可替换 / 删除。
 *
 * 封面策略是「每条线路 1 张」（ROUTE_COVER_ATTACHMENT_POLICY.maxPerEntity = 1）。
 * 换封面是「先传新 → 再把指针原子地指向新图 → 旧行与旧对象由 API 回收」：
 * 不是先摘旧再传新。先摘旧的话，新图上传/complete 一失败就永久丢封面（L2）。
 */
const props = defineProps<{ canWrite: boolean; routeId: string }>();

const authStore = useAuthStore();

const cover = ref<null | RouteCoverResponse>(null);
const previewUrl = ref('');
const busy = ref(false);
const error = ref('');
const fileInput = ref<HTMLInputElement | null>(null);

function describe(cause: unknown): string {
  return cause instanceof Error
    ? cause.message
    : $t('business-resources.routes.itinerary.coverFailed');
}

async function load(): Promise<void> {
  if (!props.routeId) {
    cover.value = null;
    previewUrl.value = '';
    return;
  }
  try {
    const result = await authStore.api.call('getRouteCover', {
      params: { routeId: props.routeId },
    });
    cover.value = result;
    const attachmentId = result.attachment?.attachmentId;
    const urls = attachmentId ? await loadAttachmentUrls(authStore, [attachmentId]) : {};
    previewUrl.value = attachmentId ? (urls[attachmentId] ?? '') : '';
  } catch {
    cover.value = null;
    previewUrl.value = '';
  }
}

async function pick(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = '';
  if (file) await upload(file);
}

async function upload(file: File): Promise<void> {
  if (!props.canWrite || busy.value) return;
  busy.value = true;
  error.value = '';
  try {
    // L2：先传新图，再把指针原子地指向新图（setRouteCover 会回收旧行与旧对象）。
    // 不先摘旧：先 setRouteCover(null) 的话，新图上传或 complete 一失败就永久丢封面。
    const newAttachmentId = await uploadRouteImage(authStore, {
      entityId: props.routeId,
      entityType: 'route_cover',
      file,
    });

    await authStore.api.call('setRouteCover', {
      params: { routeId: props.routeId },
      body: { attachmentId: newAttachmentId },
    });
    await load();
  } catch (error_) {
    error.value = describe(error_);
    // 失败不动指针：旧封面仍在（新图可能成为一条 pending/stored 的孤儿，由配额过期清理）。
    await load();
  } finally {
    busy.value = false;
  }
}

async function removeCover(): Promise<void> {
  if (!props.canWrite || busy.value) return;
  busy.value = true;
  error.value = '';
  try {
    await authStore.api.call('setRouteCover', {
      params: { routeId: props.routeId },
      body: { attachmentId: null },
    });
    await load();
  } catch (error_) {
    error.value = describe(error_);
  } finally {
    busy.value = false;
  }
}

onMounted(() => {
  void load();
});

watch(
  () => props.routeId,
  () => {
    void load();
  },
);
</script>

<template>
  <section class="mb-3" data-testid="route-cover-field">
    <div class="d-flex align-items-center gap-2 mb-1">
      <span class="form-label small mb-0">{{ $t('business-resources.routes.itinerary.coverTitle') }}</span>
      <div v-if="canWrite" class="ms-auto d-flex gap-1">
        <button
          class="btn btn-sm btn-light"
          data-testid="route-cover-pick"
          :disabled="busy"
          type="button"
          @click="fileInput?.click()"
        >
          {{
            cover?.coverAttachmentId
              ? $t('business-resources.routes.itinerary.coverReplace')
              : $t('business-resources.routes.itinerary.coverPick')
          }}
        </button>
        <button
          v-if="cover?.coverAttachmentId"
          class="btn btn-sm btn-outline-danger"
          data-testid="route-cover-remove"
          :disabled="busy"
          type="button"
          @click="removeCover"
        >
          {{ $t('business-resources.routes.itinerary.coverRemove') }}
        </button>
      </div>
    </div>

    <div
      class="route-cover-preview ratio ratio-16x9 border rounded bg-light d-flex align-items-center justify-content-center overflow-hidden"
      data-testid="route-cover-preview"
    >
      <img v-if="previewUrl" :alt="$t('business-resources.routes.itinerary.coverTitle')" :src="previewUrl" />
      <span v-else class="text-muted small">
        {{ $t('business-resources.routes.itinerary.coverEmpty') }}
      </span>
    </div>

    <p class="text-muted small mb-0 mt-1">
      {{ busy ? $t('business-resources.routes.itinerary.coverUploading') : $t('business-resources.routes.itinerary.coverHint') }}
    </p>
    <p v-if="error" class="text-danger small mb-0" data-testid="route-cover-error">{{ error }}</p>

    <input
      ref="fileInput"
      accept="image/*"
      class="d-none"
      data-testid="route-cover-input"
      type="file"
      @change="pick"
    />
  </section>
</template>

<style scoped>
.route-cover-preview img {
  block-size: 100%;
  inline-size: 100%;
  object-fit: cover;
}
</style>
