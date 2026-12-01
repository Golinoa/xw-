<script lang="ts" setup>
import { onMounted, ref, watch } from 'vue';

import { Alert, Button, Input, Popconfirm, Space, Tag } from 'ant-design-vue';

import { ApiClientError, ContractViolationError } from '#/lib/api-client';
import { $t } from '#/locales';
import { useAuthStore } from '#/store';

/**
 * 订单详细行程：逐日文字 + 订单级图片。
 *
 * 草稿可以只存文字；confirm/lock 时服务端还会检查「至少一天 + 至少一张 stored 图片」，
 * 所以这里的提示只是让用户少跑一趟，不是唯一防线。
 */
const props = defineProps<{
  canWrite: boolean;
  orderId: string;
}>();

const emit = defineEmits<{ changed: [] }>();

interface DayRow {
  key: string;
  id?: string;
  dayIndex: number;
  travelDate: string;
  description: string;
  accommodation: string;
  meals: string;
  note: string;
}

interface AttachmentItem {
  attachmentId: string;
  fileName: string;
  contentType: string;
  byteSize: number;
  status: string;
}

const authStore = useAuthStore();
const days = ref<DayRow[]>([]);
const images = ref<AttachmentItem[]>([]);
const saving = ref(false);
const uploading = ref(false);
const error = ref('');
const inputFile = ref<HTMLInputElement | null>(null);

let rowSequence = 0;
function nextKey(): string {
  rowSequence += 1;
  return `day-${Date.now()}-${rowSequence}`;
}

function blankDay(index: number): DayRow {
  return {
    key: nextKey(),
    dayIndex: index,
    travelDate: '',
    description: '',
    accommodation: '',
    meals: '',
    note: '',
  };
}

function describeError(cause: unknown): string {
  if (cause instanceof ApiClientError) return cause.message;
  if (cause instanceof ContractViolationError) {
    return `${$t('shell.itinerary.saveFailed')}：${cause.issues
      .map((issue) => issue.path)
      .join('、')}`;
  }
  return $t('shell.itinerary.saveFailed');
}

async function load(): Promise<void> {
  error.value = '';
  try {
    const [itinerary, attachments] = await Promise.all([
      authStore.api.call('listOrderItinerary', { params: { orderId: props.orderId } }),
      authStore.api.call('listTenantAttachments', {
        body: { entityType: 'order_itinerary', entityId: props.orderId },
      }),
    ]);
    days.value = itinerary.days.map((day) => ({
      key: nextKey(),
      id: day.id,
      dayIndex: day.dayIndex,
      travelDate: day.travelDate ?? '',
      description: day.description,
      accommodation: day.accommodation ?? '',
      meals: day.meals ?? '',
      note: day.note ?? '',
    }));
    if (days.value.length === 0) days.value = [blankDay(1)];
    images.value = attachments.items as AttachmentItem[];
  } catch (error_) {
    error.value = describeError(error_);
  }
}

async function save(): Promise<void> {
  const filled = days.value.filter((day) => day.description.trim() !== '');
  if (filled.length === 0 && images.value.length === 0) {
    days.value = [blankDay(1)];
    return;
  }
  saving.value = true;
  error.value = '';
  try {
    await authStore.api.call('replaceOrderItinerary', {
      params: { orderId: props.orderId },
      body: {
        days: filled.map((day) => ({
          travelDate: day.travelDate === '' ? null : day.travelDate,
          description: day.description,
          accommodation: day.accommodation === '' ? null : day.accommodation,
          meals: day.meals === '' ? null : day.meals,
          note: day.note === '' ? null : day.note,
        })),
      },
    });
    await load();
    emit('changed');
  } catch (error_) {
    error.value = describeError(error_);
  } finally {
    saving.value = false;
  }
}

async function upload(file: File): Promise<void> {
  uploading.value = true;
  error.value = '';
  try {
    const created = await authStore.api.call('createTenantAttachment', {
      body: {
        entityType: 'order_itinerary',
        entityId: props.orderId,
        fileName: file.name,
        contentType: file.type as 'image/jpeg' | 'image/png' | 'image/webp',
        byteSize: file.size,
      },
    });
    const response = await fetch(created.uploadUrl, {
      method: 'PUT',
      headers: { 'Content-Type': file.type },
      body: file,
    });
    if (!response.ok) throw new Error('upload rejected');
    await authStore.api.call('completeTenantAttachment', {
      params: { attachmentId: created.attachmentId },
      body: { attachmentId: created.attachmentId },
    });
    await load();
    emit('changed');
  } catch (error_) {
    error.value = describeError(error_);
  } finally {
    uploading.value = false;
    if (inputFile.value) inputFile.value.value = '';
  }
}

async function download(attachmentId: string): Promise<void> {
  try {
    const access = await authStore.api.call('accessTenantAttachment', {
      params: { attachmentId },
    });
    window.open(access.url, '_blank', 'noopener');
  } catch (error_) {
    error.value = describeError(error_);
  }
}

async function remove(attachmentId: string): Promise<void> {
  try {
    await authStore.api.call('deleteTenantAttachment', {
      params: { attachmentId },
      body: { attachmentId },
    });
    await load();
    emit('changed');
  } catch (error_) {
    error.value = describeError(error_);
  }
}

function addDay(): void {
  days.value.push(blankDay(days.value.length + 1));
}

function removeDay(key: string): void {
  days.value = days.value
    .filter((day) => day.key !== key)
    .map((day, index) => ({
      ...day,
      dayIndex: index + 1,
    }));
}

watch(
  () => props.orderId,
  (value) => {
    if (value) void load();
  }
);

onMounted(() => {
  if (props.orderId) void load();
});
</script>

<template>
  <section class="mt-6">
    <div class="mb-2 flex items-center justify-between">
      <h3 class="text-sm font-semibold">{{ $t('shell.itinerary.title') }}</h3>
      <Space v-if="canWrite">
        <Button size="small" type="link" :loading="saving" @click="save">
          {{ $t('shell.itinerary.save') }}
        </Button>
        <Button size="small" @click="addDay">{{ $t('shell.itinerary.addDay') }}</Button>
      </Space>
    </div>

    <Alert v-if="error" class="mb-3" type="error" :message="error" />

    <div v-for="(day, index) in days" :key="day.key" class="mb-3 rounded border border-border p-3">
      <div class="mb-2 flex items-center justify-between">
        <Tag color="blue">{{ $t('shell.itinerary.day', { index: index + 1 }) }}</Tag>
        <Popconfirm
          v-if="canWrite"
          :title="$t('shell.itinerary.removeDayConfirm')"
          @confirm="removeDay(day.key)"
        >
          <Button danger size="small" type="link">{{ $t('shell.itinerary.removeDay') }}</Button>
        </Popconfirm>
      </div>
      <div class="grid grid-cols-2 gap-2">
        <Input
          v-model:value="day.travelDate"
          type="date"
          :placeholder="$t('shell.itinerary.date')"
        />
        <Input
          v-model:value="day.accommodation"
          :placeholder="$t('shell.itinerary.accommodation')"
        />
      </div>
      <Input v-model:value="day.meals" class="mt-2" :placeholder="$t('shell.itinerary.meals')" />
      <Input.TextArea
        v-model:value="day.description"
        class="mt-2"
        :rows="3"
        :placeholder="$t('shell.itinerary.description')"
      />
      <Input v-model:value="day.note" class="mt-2" :placeholder="$t('shell.itinerary.note')" />
    </div>

    <div class="mt-4">
      <p class="mb-2 text-sm font-semibold">{{ $t('shell.itinerary.images') }}</p>
      <div class="flex flex-wrap gap-2">
        <Tag
          v-for="image in images"
          :key="image.attachmentId"
          closable
          @close="remove(image.attachmentId)"
        >
          <a href="javascript:void(0)" @click="download(image.attachmentId)">{{
            image.fileName
          }}</a>
          <span v-if="image.status !== 'stored'" class="ml-1 text-xs text-warning">
            ({{ $t('shell.itinerary.pending') }})
          </span>
        </Tag>
      </div>
      <div v-if="canWrite" class="mt-2 flex items-center gap-2">
        <input
          ref="inputFile"
          type="file"
          accept="image/png,image/jpeg,image/webp,application/pdf"
          @change="(event) => { const input = event.target as HTMLInputElement; const file = input.files?.[0]; if (file) void upload(file); }"
        />
        <span v-if="uploading" class="text-xs text-muted-foreground">{{
          $t('shell.itinerary.uploading')
        }}</span>
      </div>
      <p class="mt-2 text-xs text-muted-foreground">{{ $t('shell.itinerary.hint') }}</p>
    </div>
  </section>
</template>
