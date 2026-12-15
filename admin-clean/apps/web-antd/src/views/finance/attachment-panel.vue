<script lang="ts" setup>
import { onMounted, ref, watch } from 'vue';

import { Alert, Button, Tag, Upload } from 'ant-design-vue';

import { ApiClientError } from '#/lib/api-client';
import { uploadToSignedUrl } from '#/lib/upload-signed';
import { $t } from '#/locales';
import { useAuthStore } from '#/store';

type EntityType =
  | 'customer'
  | 'finance_voucher'
  | 'order_invoice'
  | 'order_itinerary'
  | 'supplier_image';

interface AttachmentItem {
  attachmentId: string;
  fileName: string;
  status: 'pending' | 'stored';
}

const props = defineProps<{
  canWrite: boolean;
  entityId: null | string;
  entityType: EntityType;
}>();

const emit = defineEmits<{ changed: [] }>();

const authStore = useAuthStore();
const items = ref<AttachmentItem[]>([]);
const uploading = ref(false);
const error = ref('');

function describeError(cause: unknown): string {
  return cause instanceof ApiClientError ? cause.message : $t('shell.attachments.failed');
}

async function load() {
  if (!props.entityId) {
    items.value = [];
    return;
  }
  try {
    const result = await authStore.api.call('listTenantAttachments', {
      body: { entityType: props.entityType, entityId: props.entityId },
    });
    items.value = result.items as AttachmentItem[];
  } catch (error_) {
    error.value = describeError(error_);
  }
}

async function upload(file: File) {
  if (!props.entityId) return;
  uploading.value = true;
  error.value = '';
  try {
    const created = await authStore.api.call('createTenantAttachment', {
      body: {
        byteSize: file.size,
        contentType: file.type as 'image/jpeg' | 'image/png' | 'image/webp',
        entityId: props.entityId,
        entityType: props.entityType,
        fileName: file.name,
      },
    });
    const response = await uploadToSignedUrl(created, file);
    if (!response.ok) throw new Error('upload rejected');
    await authStore.api.call('completeTenantAttachment', {
      body: { attachmentId: created.attachmentId },
      params: { attachmentId: created.attachmentId },
    });
    await load();
    emit('changed');
  } catch (error_) {
    error.value = describeError(error_);
  } finally {
    uploading.value = false;
  }
}

/**
 * 换成 antd Upload 的自定义上传：beforeUpload 返回 false 拦下组件自己的请求，
 * 真正的三步上传仍走 upload()，签名 URL、进度和错误提示都不用重写。
 */
function beforeUpload(file: File): boolean {
  void upload(file);
  return false;
}

async function download(attachmentId: string) {
  try {
    const access = await authStore.api.call('accessTenantAttachment', {
      params: { attachmentId },
    });
    window.open(access.url, '_blank', 'noopener');
  } catch (error_) {
    error.value = describeError(error_);
  }
}

async function remove(attachmentId: string) {
  try {
    await authStore.api.call('deleteTenantAttachment', {
      body: { attachmentId },
      params: { attachmentId },
    });
    await load();
    emit('changed');
  } catch (error_) {
    error.value = describeError(error_);
  }
}

onMounted(load);
watch(() => [props.entityId, props.entityType] as const, load);
</script>

<template>
  <div class="space-y-2">
    <div class="flex flex-wrap gap-2">
      <Tag
        v-for="item in items"
        :key="item.attachmentId"
        :closable="canWrite"
        @close="remove(item.attachmentId)"
      >
        <a href="javascript:void(0)" @click="download(item.attachmentId)">{{ item.fileName }}</a>
        <span v-if="item.status !== 'stored'" class="ml-1 text-xs text-warning">
          ({{ $t('shell.itinerary.pending') }})
        </span>
      </Tag>
      <span v-if="items.length === 0" class="text-sm text-muted-foreground">
        {{ $t('shell.attachments.empty') }}
      </span>
    </div>
    <Upload
      v-if="canWrite && entityId"
      accept="image/png,image/jpeg,image/webp,application/pdf"
      :before-upload="beforeUpload"
      :show-upload-list="false"
    >
      <Button :loading="uploading" size="small">{{ $t('shell.attachments.chooseFile') }}</Button>
    </Upload>
    <Alert v-if="error" type="error" :message="error" />
  </div>
</template>
