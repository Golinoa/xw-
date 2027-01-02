<script lang="ts" setup>
import type { ItineraryItemKind, ItineraryPeriod, TourRoute } from '@erp/contracts';

import type { ItineraryDayDraft, ItineraryValidationIssue } from './route-itinerary-editor';

import { computed, ref, watch } from 'vue';

import { Drawer, InputSearch, message, Modal, Popconfirm } from 'ant-design-vue';

import { ApiClientError } from '#/lib/api-client';
import { $t } from '#/locales';
import { useAuthStore } from '#/store';

import RouteCoverField from './route-cover-field.vue';
import RouteDayImages from './route-day-images.vue';
import {
  appendDays,
  blankDay,
  blankItem,
  buildReplaceRequest,
  duplicateDay,
  fromRouteItinerary,
  moveDay,
  rekeyDay,
  removeDay,
  shiftDay,
  shiftItem,
  validateDays,
} from './route-itinerary-editor';

/**
 * 线路模板行程编辑抽屉（M2）。
 *
 * - 只在本地改草稿，点一次保存才 PUT /api/routes/:routeId/itinerary；
 * - 天/项的顺序就是数组顺序，保存时由服务端按顺序落 day_index / sort_order，
 *   所以重排后编号天然连续（纯函数见 ./route-itinerary-editor.ts）；
 * - 乐观锁：保存带 `expectedVersion`，409 时只提示「他人已修改，请刷新」，不静默覆盖；
 * - 只读角色（有 route.read 无 route.write）也能打开：输入框禁用、无写动作按钮。
 */
const props = defineProps<{
  canWrite: boolean;
  open: boolean;
  route: null | TourRoute;
}>();

const emit = defineEmits<{
  saved: [];
  'update:open': [value: boolean];
}>();

const authStore = useAuthStore();

const days = ref<ItineraryDayDraft[]>([]);
/** 已存在于服务端的 client_key；新加的天不在这里，不到保存就不能传图（P3-20）。 */
const persistedKeys = ref<Set<string>>(new Set());
const version = ref(0);
const loading = ref(false);
const saving = ref(false);
const error = ref('');
const conflict = ref(false);
const dragIndex = ref<null | number>(null);
const dropIndex = ref<null | number>(null);

const importOpen = ref(false);
const importKeywordInput = ref('');
const importKeyword = ref('');
const importResults = ref<TourRoute[]>([]);
const importLoading = ref(false);
const importError = ref('');
const importSelected = ref('');
const importBusy = ref(false);

const drawerTitle = computed(() =>
  $t('business-resources.routes.itinerary.title', { name: props.route?.name ?? '' }),
);
const itemTotal = computed(() =>
  days.value.reduce((total, day) => total + day.items.length, 0),
);
const summaryText = computed(() =>
  $t('business-resources.routes.itinerary.summary', {
    days: days.value.length,
    items: itemTotal.value,
    version: version.value,
  }),
);

const periodOptions = computed(() =>
  (['morning', 'noon', 'afternoon', 'evening', 'all'] as ItineraryPeriod[]).map((value) => ({
    value,
    label: $t(`business-resources.routes.itinerary.period${capitalize(value)}`),
  })),
);
const kindOptions = computed(() =>
  (
    [
      'activity',
      'transport',
      'meal',
      'hotel',
      'ticket',
      'shopping',
      'free',
    ] as ItineraryItemKind[]
  ).map((value) => ({
    value,
    label: $t(`business-resources.routes.itinerary.kind${capitalize(value)}`),
  })),
);

function capitalize(value: string): string {
  return value.charAt(0).toUpperCase() + value.slice(1);
}

/** 新天 / 导入天的 client_key。必须是真 uuid：契约用 z.uuid() 校它。 */
function newClientKey(): string {
  return globalThis.crypto.randomUUID();
}

function nextUid(): string {
  return `item-${globalThis.crypto.randomUUID()}`;
}

function errorText(cause: unknown, fallback: string): string {
  return cause instanceof ApiClientError ? cause.message : fallback;
}

function close() {
  emit('update:open', false);
}

async function load() {
  const routeId = props.route?.id;
  if (!routeId) return;
  loading.value = true;
  error.value = '';
  conflict.value = false;
  try {
    const itinerary = await authStore.api.call('getRouteItinerary', { params: { routeId } });
    version.value = itinerary.version;
    days.value = fromRouteItinerary(itinerary);
    persistedKeys.value = new Set(itinerary.days.map((day) => day.clientKey));
  } catch (error_) {
    days.value = [];
    error.value = errorText(error_, $t('business-resources.routes.itinerary.loadFailed'));
  } finally {
    loading.value = false;
  }
}

watch(
  () => props.open,
  (open) => {
    if (open) void load();
  },
  { immediate: true },
);

function addDay() {
  const index = days.value.length + 1;
  days.value = [
    ...days.value,
    blankDay(newClientKey(), $t('business-resources.routes.itinerary.defaultDayTitle', { index })),
  ];
}

function copyDay(index: number) {
  days.value = duplicateDay(days.value, index, newClientKey());
}

function deleteDay(index: number) {
  days.value = removeDay(days.value, index);
}

function moveDayBy(index: number, delta: number) {
  days.value = shiftDay(days.value, index, delta);
}

function addItem(day: ItineraryDayDraft) {
  day.items = [...day.items, blankItem(nextUid())];
}

function deleteItem(day: ItineraryDayDraft, index: number) {
  day.items = day.items.filter((_, position) => position !== index);
}

function moveItemBy(day: ItineraryDayDraft, index: number, delta: number) {
  day.items = shiftItem(day.items, index, delta);
}

/* 原生 drag-sort：不引入 vuedraggable / sortablejs。拖拽只是加速方式，↑↓ 才是可操作且可访问的路径。 */
function onDragStart(index: number, event: DragEvent) {
  if (!props.canWrite) return;
  dragIndex.value = index;
  dropIndex.value = index;
  if (event.dataTransfer) {
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('text/plain', String(index));
  }
}

function onDragEnter(index: number) {
  if (!props.canWrite || dragIndex.value === null) return;
  dropIndex.value = index;
}

function onDrop(index: number) {
  if (!props.canWrite || dragIndex.value === null) return;
  days.value = moveDay(days.value, dragIndex.value, index);
  dragIndex.value = null;
  dropIndex.value = null;
}

function onDragEnd() {
  dragIndex.value = null;
  dropIndex.value = null;
}

function describeIssue(issue: ItineraryValidationIssue): string {
  if (issue.field === 'day-title') {
    return $t('business-resources.routes.itinerary.invalidDayTitle', { index: issue.dayNumber });
  }
  const item = issue.itemNumber ?? 0;
  if (issue.field === 'item-title') {
    return $t('business-resources.routes.itinerary.invalidItemTitle', {
      item,
      index: issue.dayNumber,
    });
  }
  return $t('business-resources.routes.itinerary.invalidDuration', {
    item,
    index: issue.dayNumber,
  });
}

async function save() {
  const routeId = props.route?.id;
  if (!routeId || saving.value) return;
  const issues = validateDays(days.value);
  const first = issues[0];
  if (first) {
    error.value = describeIssue(first);
    return;
  }
  saving.value = true;
  error.value = '';
  conflict.value = false;
  try {
    const result = await authStore.api.call('replaceRouteItinerary', {
      params: { routeId },
      body: buildReplaceRequest(days.value, version.value),
    });
    version.value = result.version;
    days.value = fromRouteItinerary(result);
    persistedKeys.value = new Set(result.days.map((day) => day.clientKey));
    message.success(
      $t('business-resources.routes.itinerary.saved', { version: result.version }),
    );
    emit('saved');
  } catch (error_) {
    // 409 = 别人先存了。只提示不覆盖：本地草稿留给用户自己取舍。
    if (error_ instanceof ApiClientError && (error_.status === 409 || error_.code === 'CONFLICT')) {
      conflict.value = true;
      error.value = $t('business-resources.routes.itinerary.versionConflict');
    } else {
      error.value = errorText(error_, $t('business-resources.routes.itinerary.saveFailed'));
    }
  } finally {
    saving.value = false;
  }
}

function openImport() {
  if (!props.canWrite) return;
  importOpen.value = true;
  importKeywordInput.value = '';
  importKeyword.value = '';
  importResults.value = [];
  importSelected.value = '';
  importError.value = '';
  void searchImportRoutes();
}

/** 只按关键词服务端搜（listRoutes 的 keyword），不拉全量线路下来过滤。 */
async function searchImportRoutes() {
  importKeyword.value = importKeywordInput.value.trim();
  importLoading.value = true;
  importError.value = '';
  try {
    const result = await authStore.api.call('listRoutes', {
      body: {
        page: 1,
        pageSize: 20,
        ...(importKeyword.value ? { keyword: importKeyword.value } : {}),
      },
    });
    importResults.value = result.items.filter((item) => item.id !== props.route?.id);
  } catch (error_) {
    importResults.value = [];
    importError.value = errorText(error_, $t('business-resources.routes.itinerary.importFailed'));
  } finally {
    importLoading.value = false;
  }
}

async function confirmImport() {
  if (!importSelected.value || importBusy.value) return;
  importBusy.value = true;
  importError.value = '';
  try {
    const itinerary = await authStore.api.call('getRouteItinerary', {
      params: { routeId: importSelected.value },
    });
    // 换键再追加：client_key 是模板图片的挂载键，直接用源线路的键会把两边图片串在一起。
    const incoming = fromRouteItinerary(itinerary).map((day) => rekeyDay(day, newClientKey()));
    days.value = appendDays(days.value, incoming);
    message.success(
      $t('business-resources.routes.itinerary.importDone', { days: incoming.length }),
    );
    importOpen.value = false;
  } catch (error_) {
    importError.value = errorText(error_, $t('business-resources.routes.itinerary.importFailed'));
  } finally {
    importBusy.value = false;
  }
}
</script>

<template>
  <Drawer
    :open="open"
    :title="drawerTitle"
    :width="900"
    @close="close"
  >
    <div class="d-flex flex-wrap align-items-center gap-2 mb-2">
      <span class="text-muted small" data-testid="route-itinerary-summary">{{
        summaryText
      }}</span>
      <template v-if="canWrite">
        <button
          class="btn btn-sm btn-light ms-auto"
          data-testid="route-itinerary-import-open"
          type="button"
          @click="openImport"
        >
          <i class="bi bi-box-arrow-in-down me-1"></i
          >{{ $t('business-resources.routes.itinerary.importFromOther') }}
        </button>
        <button
          class="btn btn-sm btn-green"
          data-testid="route-itinerary-add-day"
          type="button"
          @click="addDay"
        >
          <i class="bi bi-plus-lg me-1"></i
          >{{ $t('business-resources.routes.itinerary.addDay') }}
        </button>
      </template>
    </div>

    <RouteCoverField :can-write="canWrite" :route-id="route?.id ?? ''" />

    <p v-if="!canWrite" class="alert alert-info py-2 small" data-testid="route-itinerary-readonly-hint">
      {{ $t('business-resources.routes.itinerary.readonlyHint') }}
    </p>

    <div v-if="conflict" class="alert alert-warning py-2 small" role="alert">
      <strong>{{ error }}</strong>
      <div class="mt-1">{{ $t('business-resources.routes.itinerary.versionConflictHint') }}</div>
      <button class="btn btn-sm btn-light mt-2" type="button" @click="load">
        {{ $t('business-resources.routes.itinerary.reloadLatest') }}
      </button>
    </div>
    <div v-else-if="error" class="alert alert-danger py-2 small" role="alert">
      {{ error }}
      <button class="btn btn-sm btn-light ms-2" type="button" @click="load">
        {{ $t('business-resources.routes.itinerary.retry') }}
      </button>
    </div>

    <p v-if="loading" class="text-muted small">…</p>

    <template v-else>
      <div v-if="days.length === 0" class="text-center text-muted py-5" data-testid="route-itinerary-empty">
        {{ $t('business-resources.routes.itinerary.empty') }}
      </div>

      <div
        v-for="(day, dayIndex) in days"
        :key="day.clientKey"
        class="card mb-2 route-itinerary-day"
        :class="{ 'border-primary': dropIndex === dayIndex && dragIndex !== null }"
        :data-testid="`route-itinerary-day-${dayIndex + 1}`"
        @dragenter.prevent="onDragEnter(dayIndex)"
        @dragover.prevent
        @drop.prevent="onDrop(dayIndex)"
      >
        <div
          class="card-header d-flex flex-wrap align-items-center gap-2 py-2"
          :draggable="canWrite"
          @dragend="onDragEnd"
          @dragstart="onDragStart(dayIndex, $event)"
        >
          <i
            v-if="canWrite"
            class="bi bi-grip-vertical text-muted"
            :title="$t('business-resources.routes.itinerary.dragHandle')"
          ></i>
          <span class="fw-semibold">{{
            $t('business-resources.routes.itinerary.dayLabel', { index: dayIndex + 1 })
          }}</span>
          <span class="badge bg-secondary-subtle text-secondary-emphasis">{{
            $t('business-resources.routes.itinerary.itemCount', { count: day.items.length })
          }}</span>
          <div v-if="canWrite" class="ms-auto d-flex gap-1">
            <button
              class="btn btn-sm btn-light"
              type="button"
              :disabled="dayIndex === 0"
              :title="$t('business-resources.routes.itinerary.moveUp')"
              @click="moveDayBy(dayIndex, -1)"
            >
              <i class="bi bi-arrow-up"></i>
            </button>
            <button
              class="btn btn-sm btn-light"
              type="button"
              :disabled="dayIndex === days.length - 1"
              :title="$t('business-resources.routes.itinerary.moveDown')"
              @click="moveDayBy(dayIndex, 1)"
            >
              <i class="bi bi-arrow-down"></i>
            </button>
            <button
              class="btn btn-sm btn-light"
              type="button"
              :data-testid="`route-itinerary-copy-day-${dayIndex + 1}`"
              @click="copyDay(dayIndex)"
            >
              {{ $t('business-resources.routes.itinerary.duplicateDay') }}
            </button>
            <Popconfirm
              :ok-text="$t('business-resources.routes.itinerary.removeDay')"
              :title="
                $t('business-resources.routes.itinerary.removeDayConfirm', { index: dayIndex + 1 })
              "
              @confirm="deleteDay(dayIndex)"
            >
              <button class="btn btn-sm btn-outline-danger" type="button">
                {{ $t('business-resources.routes.itinerary.removeDay') }}
              </button>
            </Popconfirm>
          </div>
        </div>

        <div class="card-body py-2">
          <RouteDayImages
            :can-write="canWrite"
            :client-key="day.clientKey"
            :persisted="persistedKeys.has(day.clientKey)"
          />
          <div class="mb-2">
            <label class="form-label small mb-1">{{
              $t('business-resources.routes.itinerary.fieldTitle')
            }}</label>
            <input
              v-model="day.title"
              class="form-control form-control-sm"
              maxlength="200"
              :disabled="!canWrite"
              :placeholder="$t('business-resources.routes.itinerary.titlePlaceholder')"
              type="text"
            />
          </div>
          <div class="row g-2 mb-2">
            <div class="col-md-6">
              <label class="form-label small mb-1">{{
                $t('business-resources.routes.itinerary.fieldSummary')
              }}</label>
              <input
                v-model="day.summary"
                class="form-control form-control-sm"
                maxlength="500"
                :disabled="!canWrite"
                type="text"
              />
            </div>
            <div class="col-md-6">
              <label class="form-label small mb-1">{{
                $t('business-resources.routes.itinerary.fieldTransport')
              }}</label>
              <input
                v-model="day.transport"
                class="form-control form-control-sm"
                maxlength="200"
                :disabled="!canWrite"
                type="text"
              />
            </div>
            <div class="col-md-6">
              <label class="form-label small mb-1">{{
                $t('business-resources.routes.itinerary.fieldAccommodation')
              }}</label>
              <input
                v-model="day.accommodation"
                class="form-control form-control-sm"
                maxlength="200"
                :disabled="!canWrite"
                type="text"
              />
            </div>
            <div class="col-md-6">
              <label class="form-label small mb-1">{{
                $t('business-resources.routes.itinerary.fieldMeals')
              }}</label>
              <input
                v-model="day.meals"
                class="form-control form-control-sm"
                maxlength="200"
                :disabled="!canWrite"
                type="text"
              />
            </div>
          </div>
          <div class="mb-2">
            <label class="form-label small mb-1">{{
              $t('business-resources.routes.itinerary.fieldDescription')
            }}</label>
            <textarea
              v-model="day.description"
              class="form-control form-control-sm"
              maxlength="4000"
              :disabled="!canWrite"
              rows="2"
            ></textarea>
          </div>
          <div class="mb-2">
            <label class="form-label small mb-1">{{
              $t('business-resources.routes.itinerary.fieldNote')
            }}</label>
            <input
              v-model="day.note"
              class="form-control form-control-sm"
              maxlength="500"
              :disabled="!canWrite"
              type="text"
            />
            <div class="form-text">
              {{ $t('business-resources.routes.itinerary.noteHint') }}
            </div>
          </div>

          <div class="d-flex align-items-center gap-2 mb-2">
            <span class="small text-muted">{{
              $t('business-resources.routes.itinerary.itemsTitle')
            }}</span>
            <button
              v-if="canWrite"
              class="btn btn-sm btn-light"
              type="button"
              @click="addItem(day)"
            >
              <i class="bi bi-plus-lg me-1"></i
              >{{ $t('business-resources.routes.itinerary.addItem') }}
            </button>
          </div>

          <div
            v-for="(item, itemIndex) in day.items"
            :key="item.uid"
            class="border rounded p-2 mb-2"
          >
            <div class="d-flex flex-wrap align-items-center gap-1 mb-2">
              <span class="small text-muted">{{ itemIndex + 1 }}</span>
              <select
                v-model="item.period"
                class="form-select form-select-sm w-auto"
                :disabled="!canWrite"
              >
                <option v-for="option in periodOptions" :key="option.value" :value="option.value">
                  {{ option.label }}
                </option>
              </select>
              <select
                v-model="item.kind"
                class="form-select form-select-sm w-auto"
                :disabled="!canWrite"
              >
                <option v-for="option in kindOptions" :key="option.value" :value="option.value">
                  {{ option.label }}
                </option>
              </select>
              <input
                v-model="item.title"
                class="form-control form-control-sm flex-grow-1"
                maxlength="200"
                :disabled="!canWrite"
                :placeholder="$t('business-resources.routes.itinerary.itemTitlePlaceholder')"
                type="text"
              />
              <div v-if="canWrite" class="d-flex gap-1">
                <button
                  class="btn btn-sm btn-light"
                  type="button"
                  :disabled="itemIndex === 0"
                  :title="$t('business-resources.routes.itinerary.moveUp')"
                  @click="moveItemBy(day, itemIndex, -1)"
                >
                  <i class="bi bi-arrow-up"></i>
                </button>
                <button
                  class="btn btn-sm btn-light"
                  type="button"
                  :disabled="itemIndex === day.items.length - 1"
                  :title="$t('business-resources.routes.itinerary.moveDown')"
                  @click="moveItemBy(day, itemIndex, 1)"
                >
                  <i class="bi bi-arrow-down"></i>
                </button>
                <button
                  class="btn btn-sm btn-outline-danger"
                  type="button"
                  @click="deleteItem(day, itemIndex)"
                >
                  {{ $t('business-resources.routes.itinerary.removeItem') }}
                </button>
              </div>
            </div>
            <div class="row g-2">
              <div class="col-md-4">
                <label class="form-label small mb-1">{{
                  $t('business-resources.routes.itinerary.fieldStartTime')
                }}</label>
                <input
                  v-model="item.startTime"
                  class="form-control form-control-sm"
                  :disabled="!canWrite"
                  type="time"
                />
              </div>
              <div class="col-md-4">
                <label class="form-label small mb-1">{{
                  $t('business-resources.routes.itinerary.fieldDuration')
                }}</label>
                <input
                  v-model.number="item.durationMinutes"
                  class="form-control form-control-sm"
                  max="1440"
                  min="0"
                  :disabled="!canWrite"
                  type="number"
                />
              </div>
              <div class="col-md-4 d-flex align-items-end">
                <div class="form-check">
                  <input
                    :id="`itinerary-internal-${item.uid}`"
                    v-model="item.isInternal"
                    class="form-check-input"
                    :disabled="!canWrite"
                    type="checkbox"
                  />
                  <label
                    class="form-check-label small"
                    :for="`itinerary-internal-${item.uid}`"
                  >{{
                    $t('business-resources.routes.itinerary.fieldInternal')
                  }}</label>
                </div>
              </div>
              <div class="col-12">
                <label class="form-label small mb-1">{{
                  $t('business-resources.routes.itinerary.fieldItemDescription')
                }}</label>
                <textarea
                  v-model="item.description"
                  class="form-control form-control-sm"
                  maxlength="2000"
                  :disabled="!canWrite"
                  rows="2"
                ></textarea>
              </div>
            </div>
          </div>
        </div>
      </div>
    </template>

    <div v-if="canWrite" class="d-flex justify-content-end gap-2 mt-3">
      <button class="btn btn-sm btn-muted" type="button" @click="close">
        {{ $t('business-resources.routes.itinerary.cancel') }}
      </button>
      <button
        class="btn btn-sm btn-primary"
        data-testid="route-itinerary-save"
        type="button"
        :disabled="saving || loading"
        @click="save"
      >
        {{ saving ? $t('business-resources.routes.itinerary.saving') : $t('business-resources.routes.itinerary.save') }}
      </button>
    </div>

    <Modal
      :footer="null"
      :open="importOpen"
      :title="$t('business-resources.routes.itinerary.importTitle')"
      :width="720"
      data-testid="route-itinerary-import-modal"
      @update:open="importOpen = $event"
    >
      <p class="text-muted small">
        {{ $t('business-resources.routes.itinerary.importHint') }}
      </p>
      <div class="d-flex flex-wrap align-items-center gap-2 mb-2">
        <InputSearch
          v-model:value="importKeywordInput"
          allow-clear
          class="w-60"
          :placeholder="$t('business-resources.routes.itinerary.importKeywordPlaceholder')"
          @search="searchImportRoutes"
        />
        <button
          class="btn btn-sm btn-primary"
          type="button"
          @click="searchImportRoutes"
        >
          {{ $t('business-resources.routes.itinerary.importSearch') }}
        </button>
      </div>
      <div v-if="importError" class="alert alert-danger py-2 small" role="alert">
        {{ importError }}
      </div>
      <div v-if="importLoading" class="text-muted small">…</div>
      <div v-else-if="importResults.length === 0" class="text-muted small">
        {{ $t('business-resources.routes.itinerary.importEmpty') }}
      </div>
      <div v-else class="list-group" style="max-height: 320px; overflow-y: auto">
        <label
          v-for="item in importResults"
          :key="item.id"
          class="list-group-item d-flex align-items-center gap-2"
        >
          <input
            v-model="importSelected"
            class="form-check-input mt-0"
            type="radio"
            :value="item.id"
          />
          <span>{{ item.name }}</span>
          <span class="text-muted small ms-auto">
            {{
              $t('business-resources.routes.itinerary.importDays', {
                days: item.itineraryDayCount ?? 0,
                items: item.itineraryItemCount ?? 0,
              })
            }}
          </span>
        </label>
      </div>
      <div class="d-flex justify-content-end gap-2 mt-3">
        <button class="btn btn-sm btn-muted" type="button" @click="importOpen = false">
          {{ $t('business-resources.routes.itinerary.cancel') }}
        </button>
        <button
          class="btn btn-sm btn-primary"
          data-testid="route-itinerary-import-confirm"
          type="button"
          :disabled="!importSelected || importBusy"
          @click="confirmImport"
        >
          {{
            importBusy
              ? $t('business-resources.routes.itinerary.importing')
              : $t('business-resources.routes.itinerary.importConfirm')
          }}
        </button>
      </div>
    </Modal>
  </Drawer>
</template>
