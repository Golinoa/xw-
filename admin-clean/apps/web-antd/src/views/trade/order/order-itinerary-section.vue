<script lang="ts" setup>
import { computed, onMounted, ref, watch } from 'vue';

import { authorizationForRole, PERMISSIONS } from '@erp/contracts';
import {
  Alert,
  Button,
  Input,
  InputSearch,
  message,
  Modal,
  Popconfirm,
  Space,
  Tag,
  Upload,
} from 'ant-design-vue';

import { ApiClientError, ContractViolationError } from '#/lib/api-client';
import { uploadToSignedUrl } from '#/lib/upload-signed';
import { $t } from '#/locales';
import { useAuthStore } from '#/store';

import {
  daysPayload,
  itemsPayload,
  type ItineraryDayRowLike,
  type ItineraryItemRow,
} from './order-itinerary-payload';

/**
 * 订单详细行程：逐日文字 + 订单级图片。
 *
 * 草稿可以只存文字；confirm/lock 时服务端还会检查「至少一天 + 至少一张 stored 图片」，
 * 所以这里的提示只是让用户少跑一趟，不是唯一防线。
 *
 * M3：整份覆盖 + 级联删天，所以加载了什么就必须原样回传什么——
 * 天级 title/summary/transport 与 source_* 三列、以及 order_itinerary_items 全部往返，
 * 否则保存一次就会把模板带出的内容与来源抹平（差异与重置链路随之失效）。
 */
const props = defineProps<{
  canWrite: boolean;
  orderId: string;
}>();

const emit = defineEmits<{ changed: [] }>();

interface DayRow extends ItineraryDayRowLike {
  key: string;
  id?: string;
}

interface AttachmentItem {
  attachmentId: string;
  fileName: string;
  contentType: string;
  byteSize: number;
  status: string;
}

const authStore = useAuthStore();

const canWriteRoute = computed(() => {
  const role = authStore.currentOrganization?.role;
  return role ? authorizationForRole(role).permissions.includes(PERMISSIONS.ROUTE_WRITE) : false;
});

interface ItineraryDiffDay {
  /** 稳定唯一键（契约保证）：v-for 用它，不用 dayIndex（同序号 added+removed 会重复）。 */
  key: string;
  dayIndex: number;
  status: 'added' | 'changed' | 'removed' | 'unchanged';
  title: null | string;
}
interface ItineraryDiff {
  hasSource: boolean;
  sourceRouteId: null | string;
  sourceRouteVersion: null | number;
  routeName: null | string;
  templateVersion: null | number;
  templateUpdated: boolean;
  summary: { added: number; changed: number; removed: number; unchanged: number };
  days: ItineraryDiffDay[];
}
const diff = ref<ItineraryDiff | null>(null);
const diffOpen = ref(false);
const templateOpen = ref(false);
const templateKeyword = ref('');
const templateRoutes = ref<{ id: string; name: string }[]>([]);
const templateLoading = ref(false);
let templateSeq = 0;
const saveAsOpen = ref(false);
const saveAsName = ref('');
const saveAsSaving = ref(false);
const actionError = ref('');
const days = ref<DayRow[]>([]);
const images = ref<AttachmentItem[]>([]);
/** 订单版本（GET 响应带回）：三处写入口都拿它当 expectedVersion。 */
const version = ref(0);
const saving = ref(false);
const uploading = ref(false);
const error = ref('');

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
    title: '',
    summary: '',
    description: '',
    accommodation: '',
    meals: '',
    transport: '',
    note: '',
    sourceRouteId: null,
    sourceRouteVersion: null,
    sourceDayIndex: null,
    items: [],
  };
}

function describeError(cause: unknown): string {
  if (cause instanceof ApiClientError) {
    // 乐观锁冲突：明确告诉用户「别人改过」，不要静默覆盖本地编辑。
    if (cause.code === 'CONFLICT') return $t('shell.itinerary.changedByOthers');
    return cause.message;
  }
  if (cause instanceof ContractViolationError) {
    return `${$t('shell.itinerary.saveFailed')}：${cause.issues
      .map((issue) => issue.path)
      .join('、')}`;
  }
  return $t('shell.itinerary.saveFailed');
}

function itemRowsByDayId(
  itineraryItems: {
    dayId: string;
    description: null | string;
    durationMinutes: null | number;
    isInternal: boolean;
    kind: ItineraryItemRow['kind'];
    period: ItineraryItemRow['period'];
    sortOrder: number;
    sourceItemId: null | string;
    startTime: null | string;
    title: string;
  }[],
): Map<string, ItineraryItemRow[]> {
  const grouped = new Map<string, ItineraryItemRow[]>();
  for (const item of itineraryItems.toSorted((left, right) => left.sortOrder - right.sortOrder)) {
    const bucket = grouped.get(item.dayId) ?? [];
    bucket.push({
      period: item.period,
      kind: item.kind,
      title: item.title,
      description: item.description,
      startTime: item.startTime,
      durationMinutes: item.durationMinutes,
      isInternal: item.isInternal,
      sourceItemId: item.sourceItemId,
    });
    grouped.set(item.dayId, bucket);
  }
  return grouped;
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
    version.value = itinerary.version;
    const itemsByDay = itemRowsByDayId(itinerary.items);
    days.value = itinerary.days.map((day) => ({
      key: nextKey(),
      id: day.id,
      dayIndex: day.dayIndex,
      travelDate: day.travelDate ?? '',
      title: day.title ?? '',
      summary: day.summary ?? '',
      description: day.description ?? '',
      accommodation: day.accommodation ?? '',
      meals: day.meals ?? '',
      transport: day.transport ?? '',
      note: day.note ?? '',
      sourceRouteId: day.sourceRouteId,
      sourceRouteVersion: day.sourceRouteVersion,
      sourceDayIndex: day.sourceDayIndex,
      items: itemsByDay.get(day.id) ?? [],
    }));
    if (days.value.length === 0) days.value = [blankDay(1)];
    images.value = attachments.items as AttachmentItem[];
    void loadDiff();
  } catch (error_) {
    error.value = describeError(error_);
  }
}

async function loadDiff(): Promise<void> {
  try {
    diff.value = await authStore.api.call('getOrderItineraryDiff', {
      params: { orderId: props.orderId },
    });
  } catch {
    diff.value = null;
  }
}

function openTemplateImport(): void {
  actionError.value = '';
  templateKeyword.value = '';
  templateRoutes.value = [];
  templateOpen.value = true;
  void searchTemplateRoutes();
}

async function searchTemplateRoutes(): Promise<void> {
  const seq = ++templateSeq;
  templateLoading.value = true;
  try {
    const cleaned = templateKeyword.value.trim();
    const result = await authStore.api.call('listRoutes', {
      body: {
        order: 'asc',
        page: 1,
        pageSize: 50,
        sort: 'name',
        ...(cleaned ? { keyword: cleaned } : {}),
      },
    });
    if (seq !== templateSeq) return;
    templateRoutes.value = result.items.map((item) => ({ id: item.id, name: item.name }));
  } catch (error_) {
    if (seq !== templateSeq) return;
    actionError.value = describeError(error_);
  } finally {
    if (seq === templateSeq) templateLoading.value = false;
  }
}

async function importFromRoute(routeId: string): Promise<void> {
  actionError.value = '';
  saving.value = true;
  try {
    const result = await authStore.api.call('importOrderItineraryFromRoute', {
      params: { orderId: props.orderId },
      body: { routeId, expectedVersion: version.value },
    });
    templateOpen.value = false;
    message.success($t('shell.itinerary.importSuccess', { count: result.insertedCount }));
    await load();
    emit('changed');
  } catch (error_) {
    actionError.value = describeError(error_);
  } finally {
    saving.value = false;
  }
}

async function resetFromTemplate(): Promise<void> {
  const routeId = diff.value?.sourceRouteId;
  if (!routeId) return;
  actionError.value = '';
  saving.value = true;
  try {
    const result = await authStore.api.call('resetOrderItineraryFromRoute', {
      params: { orderId: props.orderId },
      body: { routeId, expectedVersion: version.value },
    });
    message.success($t('shell.itinerary.importSuccess', { count: result.insertedCount }));
    await load();
    emit('changed');
  } catch (error_) {
    actionError.value = describeError(error_);
  } finally {
    saving.value = false;
  }
}

function openSaveAs(): void {
  actionError.value = '';
  saveAsName.value = diff.value?.routeName ? `${diff.value.routeName} 副本` : '';
  saveAsOpen.value = true;
}

async function submitSaveAs(): Promise<void> {
  const name = saveAsName.value.trim();
  if (!name) {
    actionError.value = $t('shell.itinerary.saveAsNameRequired');
    return;
  }
  saveAsSaving.value = true;
  actionError.value = '';
  try {
    const result = await authStore.api.call('saveOrderItineraryAsRoute', {
      params: { orderId: props.orderId },
      body: { name },
    });
    saveAsOpen.value = false;
    message.success($t('shell.itinerary.saveAsSuccess', { name: result.name }));
  } catch (error_) {
    actionError.value = describeError(error_);
  } finally {
    saveAsSaving.value = false;
  }
}

async function save(): Promise<void> {
  // 整份覆盖：只丢掉「完全空白」的天（title 与 description 都空），其余必须原样提交。
  const filled = days.value.filter(
    (day) => day.title.trim() !== '' || day.description.trim() !== '',
  );
  if (filled.length === 0 && images.value.length === 0) {
    days.value = [blankDay(1)];
    return;
  }
  saving.value = true;
  error.value = '';
  try {
    // 天序号按提交顺序重排，items 的 dayIndex 跟着走（服务端按数组下标派 day_index）。
    const renumbered = filled.map((day, index) => ({ ...day, dayIndex: index + 1 }));
    await authStore.api.call('replaceOrderItinerary', {
      params: { orderId: props.orderId },
      body: {
        days: daysPayload(renumbered),
        items: itemsPayload(renumbered),
        expectedVersion: version.value,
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
    const response = await uploadToSignedUrl(created, file);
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
  }
}

/**
 * 换成 antd Upload 的自定义上传：beforeUpload 返回 false 拦下组件自己的请求，
 * 真正的三步上传仍走 upload()；组件不持有原生 input，也就不需要再手工清 value。
 */
function beforeUpload(file: File): boolean {
  void upload(file);
  return false;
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

/** 删掉一天里的某个条目：保存时不再提交它，服务端整份覆盖即删除。 */
function removeItem(dayKey: string, itemIndex: number): void {
  const day = days.value.find((row) => row.key === dayKey);
  if (!day) return;
  day.items.splice(itemIndex, 1);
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
    <Alert v-if="actionError" class="mb-3" type="error" :message="actionError" />
    <Alert
      v-if="diff?.templateUpdated"
      class="mb-3"
      data-testid="itinerary-template-updated"
      type="warning"
      :message="$t('shell.itinerary.templateUpdated')"
    >
      <template #action>
        <Button size="small" type="link" @click="resetFromTemplate">
          {{ $t('shell.itinerary.resetFromTemplate') }}
        </Button>
      </template>
    </Alert>
    <div v-if="canWrite" class="mb-2 flex flex-wrap gap-2">
      <Button data-testid="itinerary-import-template" size="small" @click="openTemplateImport">
        {{ $t('shell.itinerary.importFromTemplate') }}
      </Button>
      <Popconfirm
        v-if="diff?.sourceRouteId"
        :title="$t('shell.itinerary.resetConfirm')"
        @confirm="resetFromTemplate"
      >
        <Button data-testid="itinerary-reset-template" size="small">
          {{ $t('shell.itinerary.resetFromTemplate') }}
        </Button>
      </Popconfirm>
      <Button
        data-testid="itinerary-save-as-template"
        :disabled="!canWriteRoute"
        :title="canWriteRoute ? '' : $t('shell.itinerary.saveAsTemplateNoPermission')"
        size="small"
        @click="openSaveAs"
      >
        {{ $t('shell.itinerary.saveAsTemplate') }}
      </Button>
      <span v-if="!canWriteRoute" class="text-xs text-muted">
        {{ $t('shell.itinerary.saveAsTemplateNoPermission') }}
      </span>
      <Button
        v-if="diff?.hasSource"
        data-testid="itinerary-diff-template"
        size="small"
        @click="diffOpen = true"
      >
        {{ $t('shell.itinerary.diffWithTemplate') }}
      </Button>
    </div>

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
        <Input v-model:value="day.title" :placeholder="$t('shell.itinerary.dayTitle')" />
        <Input
          v-model:value="day.accommodation"
          :placeholder="$t('shell.itinerary.accommodation')"
        />
        <Input v-model:value="day.transport" :placeholder="$t('shell.itinerary.transport')" />
      </div>
      <Input v-model:value="day.meals" class="mt-2" :placeholder="$t('shell.itinerary.meals')" />
      <Input v-model:value="day.summary" class="mt-2" :placeholder="$t('shell.itinerary.summary')" />
      <Input.TextArea
        v-model:value="day.description"
        class="mt-2"
        :rows="3"
        :placeholder="$t('shell.itinerary.description')"
      />
      <Input v-model:value="day.note" class="mt-2" :placeholder="$t('shell.itinerary.note')" />

      <div class="mt-2 rounded bg-muted p-2">
        <p class="mb-1 text-xs text-muted-foreground">{{ $t('shell.itinerary.items') }}</p>
        <p v-if="day.items.length === 0" class="text-xs text-muted">
          {{ $t('shell.itinerary.itemsEmpty') }}
        </p>
        <div
          v-for="(item, itemIndex) in day.items"
          :key="`${day.key}-item-${itemIndex}`"
          class="flex items-center justify-between border-b py-1 text-sm last:border-b-0"
        >
          <span>
            <Tag>{{ $t(`shell.itinerary.period.${item.period}`) }}</Tag>
            <Tag>{{ $t(`shell.itinerary.kind.${item.kind}`) }}</Tag>
            {{ item.title }}
            <span v-if="item.startTime" class="ml-1 text-xs text-muted">{{ item.startTime }}</span>
          </span>
          <Button
            v-if="canWrite"
            danger
            size="small"
            type="link"
            @click="removeItem(day.key, itemIndex)"
          >
            {{ $t('shell.itinerary.removeDay') }}
          </Button>
        </div>
      </div>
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
          <Button type="link" size="small" @click="download(image.attachmentId)">
{{
            image.fileName
          }}
</Button>
          <span v-if="image.status !== 'stored'" class="ml-1 text-xs text-warning">
            ({{ $t('shell.itinerary.pending') }})
          </span>
        </Tag>
      </div>
      <Upload
        v-if="canWrite"
        accept="image/png,image/jpeg,image/webp,application/pdf"
        :before-upload="beforeUpload"
        :show-upload-list="false"
        class="mt-2"
      >
        <Button :loading="uploading" size="small">{{ $t('shell.attachments.chooseFile') }}</Button>
      </Upload>
      <p class="mt-2 text-xs text-muted-foreground">{{ $t('shell.itinerary.hint') }}</p>
    </div>

    <Modal
      :footer="null"
      :open="templateOpen"
      :title="$t('shell.itinerary.importFromTemplate')"
      @update:open="templateOpen = $event"
    >
      <div class="mb-2 flex gap-2">
        <InputSearch
          v-model:value="templateKeyword"
          :placeholder="$t('shell.itinerary.templateSearchPlaceholder')"
          @search="searchTemplateRoutes"
        />
        <Button :loading="templateLoading" @click="searchTemplateRoutes">
          {{ $t('shell.itinerary.templateSearch') }}
        </Button>
      </div>
      <p v-if="!templateLoading && templateRoutes.length === 0" class="text-muted">
        {{ $t('shell.itinerary.templateEmpty') }}
      </p>
      <div class="max-h-80 overflow-auto">
        <div
          v-for="item in templateRoutes"
          :key="item.id"
          class="flex items-center justify-between border-b py-2"
        >
          <span>{{ item.name }}</span>
          <Button
            :disabled="saving"
            data-testid="itinerary-import-route"
            size="small"
            type="link"
            @click="importFromRoute(item.id)"
          >
            {{ $t('shell.itinerary.importFromTemplate') }}
          </Button>
        </div>
      </div>
    </Modal>

    <Modal
      :confirm-loading="saveAsSaving"
      :open="saveAsOpen"
      :title="$t('shell.itinerary.saveAsTemplate')"
      @cancel="saveAsOpen = false"
      @ok="submitSaveAs"
    >
      <Input
        v-model:value="saveAsName"
        :placeholder="$t('shell.itinerary.saveAsNamePlaceholder')"
      />
    </Modal>

    <Modal
      :footer="null"
      :open="diffOpen"
      :title="$t('shell.itinerary.diffTitle')"
      @update:open="diffOpen = $event"
    >
      <div v-if="diff" data-testid="itinerary-diff-list">
        <p class="mb-2 text-xs text-muted">
          +{{ diff.summary.added }} / -{{ diff.summary.removed }} / ~{{ diff.summary.changed }} /
          ={{ diff.summary.unchanged }}
        </p>
        <div v-for="day in diff.days" :key="day.key" class="border-b py-1 text-sm">
          <Tag>{{ day.dayIndex }}</Tag>
          <Tag
            :color="
              day.status === 'unchanged'
                ? 'default'
                : day.status === 'removed'
                  ? 'red'
                  : 'orange'
            "
          >
            {{
              day.status === 'added'
                ? $t('shell.itinerary.diffAdded')
                : day.status === 'removed'
                  ? $t('shell.itinerary.diffRemoved')
                  : day.status === 'changed'
                    ? $t('shell.itinerary.diffChanged')
                    : $t('shell.itinerary.diffUnchanged')
            }}
          </Tag>
          {{ day.title ?? '' }}
        </div>
      </div>
    </Modal>
  </section>
</template>
