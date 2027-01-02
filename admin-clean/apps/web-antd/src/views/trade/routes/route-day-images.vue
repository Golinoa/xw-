<script lang="ts" setup>
import { computed, ref, watch } from 'vue';

import { $t } from '#/locales';
import { useAuthStore } from '#/store';

import { loadAttachmentUrls, uploadRouteImage } from './route-image-upload';

/**
 * 模板每日配图（M4）：每天 ≤6 张，可上移 / 下移 / 删除，带上传中与失败态。
 *
 * 上传时机（P3-20）：附件 entity_id 是 `route_itinerary_days.client_key`，
 * 而新加的天的 client_key 在「保存行程」之前并不在库里——`tenant_attachment_entity_exists`
 * 会直接判 `entity_not_found`。所以未保存的天不开放上传，只提示「先保存再传图」，
 * 而不是让用户传完才看到一张永远挂不上的孤儿图。
 */
const props = withDefaults(
  defineProps<{
    canWrite: boolean;
    clientKey: string;
    max?: number;
    persisted: boolean;
  }>(),
  { max: 6 },
);

interface DayImageItem {
  attachmentId: string;
  byteSize: number;
  contentType: string;
  createdAt: string;
  fileName: string;
  status: 'pending' | 'stored';
}

const authStore = useAuthStore();

const items = ref<DayImageItem[]>([]);
const urls = ref<Record<string, string>>({});
const loading = ref(false);
const uploading = ref(false);
const error = ref('');
const fileInput = ref<HTMLInputElement | null>(null);

const limitReached = computed(() => items.value.length >= props.max);
const uploadDisabled = computed(() => !props.canWrite || !props.persisted || uploading.value);

function describe(cause: unknown): string {
  return cause instanceof Error
    ? cause.message
    : $t('business-resources.routes.itinerary.imagesFailed');
}

async function load(): Promise<void> {
  if (!props.persisted || !props.clientKey) {
    items.value = [];
    urls.value = {};
    return;
  }
  loading.value = true;
  try {
    const list = await authStore.api.call('listTenantAttachments', {
      body: { entityId: props.clientKey, entityType: 'route_itinerary_day' },
    });
    items.value = (list.items ?? []) as DayImageItem[];
    urls.value = await loadAttachmentUrls(
      authStore,
      items.value.map((item) => item.attachmentId),
    );
  } catch (error_) {
    items.value = [];
    error.value = describe(error_);
  } finally {
    loading.value = false;
  }
}

async function pick(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = '';
  if (file) await upload(file);
}

async function upload(file: File): Promise<void> {
  if (uploadDisabled.value || limitReached.value) return;
  uploading.value = true;
  error.value = '';
  try {
    await uploadRouteImage(authStore, {
      entityId: props.clientKey,
      entityType: 'route_itinerary_day',
      file,
    });
    await load();
  } catch (error_) {
    error.value = describe(error_);
  } finally {
    uploading.value = false;
  }
}

async function remove(attachmentId: string): Promise<void> {
  if (!props.canWrite) return;
  error.value = '';
  try {
    await authStore.api.call('deleteTenantAttachment', {
      body: { attachmentId },
      params: { attachmentId },
    });
    await load();
  } catch (error_) {
    error.value = describe(error_);
  }
}

/** 排序是持久顺序（sort_order）：先就地换位，再交完整 id 列表给服务端。 */
async function move(index: number, delta: number): Promise<void> {
  const target = index + delta;
  if (!props.canWrite || target < 0 || target >= items.value.length) return;
  const next = [...items.value];
  const [moved] = next.splice(index, 1);
  if (!moved) return;
  next.splice(target, 0, moved);
  const previous = items.value;
  items.value = next;
  error.value = '';
  try {
    await authStore.api.call('reorderTenantAttachments', {
      body: {
        attachmentIds: next.map((item) => item.attachmentId),
        entityId: props.clientKey,
        entityType: 'route_itinerary_day',
      },
    });
  } catch (error_) {
    items.value = previous;
    error.value = describe(error_);
  }
}

watch(
  () => [props.clientKey, props.persisted] as const,
  () => {
    void load();
  },
  { immediate: true },
);
</script>

<template>
  <section class="mb-2" data-testid="route-day-images">
    <div class="d-flex align-items-center gap-2 mb-1">
      <span class="form-label small mb-0">
        {{ $t('business-resources.routes.itinerary.imagesTitle') }}
      </span>
      <span class="badge bg-secondary-subtle text-secondary-emphasis">
        {{ items.length }}/{{ max }}
      </span>
      <button
        v-if="canWrite && persisted"
        class="btn btn-sm btn-light ms-auto"
        data-testid="route-day-images-add"
        :disabled="uploadDisabled || limitReached"
        type="button"
        @click="fileInput?.click()"
      >
        {{ $t('business-resources.routes.itinerary.imagesAdd') }}
      </button>
    </div>

    <p
      v-if="!persisted"
      class="alert alert-info py-1 px-2 small mb-1"
      data-testid="route-day-images-save-first"
    >
      {{ $t('business-resources.routes.itinerary.imagesSaveFirst') }}
    </p>

    <p v-else-if="loading" class="text-muted small mb-1">…</p>
    <p v-else-if="items.length === 0" class="text-muted small mb-1">
      {{ $t('business-resources.routes.itinerary.imagesEmpty') }}
    </p>

    <div v-if="persisted && items.length > 0" class="d-flex flex-wrap gap-2">
      <figure
        v-for="(item, index) in items"
        :key="item.attachmentId"
        class="route-day-image mb-0 position-relative border rounded overflow-hidden"
        :data-testid="`route-day-images-item-${index + 1}`"
      >
        <img
          v-if="urls[item.attachmentId]"
          :alt="item.fileName"
          class="route-day-image-thumb"
          :src="urls[item.attachmentId]"
        />
        <span
          v-else
          class="d-flex align-items-center justify-content-center route-day-image-thumb bg-light text-muted small"
        >{{ item.status === 'pending' ? $t('business-resources.routes.itinerary.imagesUploading') : '…' }}</span>
        <div v-if="canWrite" class="route-day-image-actions d-flex gap-1 p-1 bg-white">
          <button
            class="btn btn-sm btn-light py-0 px-1"
            :disabled="index === 0"
            type="button"
            :title="$t('business-resources.routes.itinerary.imagesMoveUp')"
            @click="move(index, -1)"
          >
            <i class="bi bi-arrow-left"></i>
          </button>
          <button
            class="btn btn-sm btn-light py-0 px-1"
            :disabled="index === items.length - 1"
            type="button"
            :title="$t('business-resources.routes.itinerary.imagesMoveDown')"
            @click="move(index, 1)"
          >
            <i class="bi bi-arrow-right"></i>
          </button>
          <button
            class="btn btn-sm btn-outline-danger py-0 px-1"
            type="button"
            :title="$t('business-resources.routes.itinerary.imagesRemove')"
            @click="remove(item.attachmentId)"
          >
            <i class="bi bi-trash"></i>
          </button>
        </div>
      </figure>
    </div>

    <p class="text-muted small mb-0">
      {{
        uploading
          ? $t('business-resources.routes.itinerary.imagesUploading')
          : limitReached
            ? $t('business-resources.routes.itinerary.imagesLimit', { max })
            : $t('business-resources.routes.itinerary.imagesHint', { max })
      }}
    </p>
    <p v-if="error" class="text-danger small mb-0" data-testid="route-day-images-error">
      {{ error }}
    </p>

    <input
      ref="fileInput"
      accept="image/*"
      class="d-none"
      data-testid="route-day-images-input"
      type="file"
      @change="pick"
    />
  </section>
</template>

<style scoped>
.route-day-image {
  block-size: 96px;
  inline-size: 96px;
}

.route-day-image-thumb {
  block-size: 96px;
  inline-size: 96px;
  object-fit: cover;
}

.route-day-image-actions {
  inset-block-end: 0;
  inset-inline: 0;
  position: absolute;
}
</style>
