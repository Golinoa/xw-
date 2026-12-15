<script lang="ts" setup>
import type { Permission } from '@erp/contracts';

import type { RegionDisplayRow, RegionRecordRow } from './regions-display';

import { computed, onMounted, reactive, ref } from 'vue';

import { authorizationForRole, PERMISSIONS } from '@erp/contracts';
import { message, Modal, Popconfirm } from 'ant-design-vue';

import { ApiClientError } from '#/lib/api-client';
import { $t } from '#/locales';
import { useAuthStore } from '#/store';

import {
  flattenRegionRecords,
  regionNameTaken,
  regionParentChoices,
  regionSwapTarget,
} from './regions-display';

defineOptions({ name: 'BasicRegions' });

/**
 * 目标站 /regions 是「树形地区 + 关联订单 / 订单金额 / 排序」。
 *
 * 2026-12 起地区是真实主数据（public.regions + /api/regions 四端点），页面直接读写它：
 * - 树由服务端返回的 parentId / sortOrder 决定，页面只做「树序扁平化 + 折叠」；
 * - 新增 / 子地区 / 编辑 / 删除 / 批量删除 都是真写库，失败按错误码给不同动作提示；
 * - 「关联订单 / 订单金额」目标站在种子数据下恒为 0 / '-'，这里保持列位，
 *   线路数（真实统计）挂在名称列下方，不再编造订单字段。
 */
const authStore = useAuthStore();

const records = ref<RegionRecordRow[]>([]);
const loading = ref(true);
const loadFailed = ref('');
const busy = ref(false);

const keywordInput = ref('');
const keyword = ref('');
const collapsed = ref<Set<string>>(new Set());
const selected = ref<Set<string>>(new Set());

const formOpen = ref(false);
const formError = ref('');
const formMode = ref<'child' | 'create' | 'edit'>('create');
const form = reactive({ name: '', parentId: '', regionId: '', sortOrder: 0 });

const permissions = computed<readonly Permission[]>(() => {
  const role = authStore.currentOrganization?.role;
  return role ? authorizationForRole(role).permissions : [];
});
const canRead = computed(() => permissions.value.includes(PERMISSIONS.ROUTE_READ));
/** 隐藏入口只影响体验：服务端仍按 route.write 独立校验。 */
const canWrite = computed(() => permissions.value.includes(PERMISSIONS.ROUTE_WRITE));

const rows = computed<RegionDisplayRow[]>(() => flattenRegionRecords(records.value, collapsed.value));
const topLevel = computed(() => rows.value.filter((row) => row.level === 0));
const parentChoices = computed(() =>
  regionParentChoices(records.value, formMode.value === 'edit' ? form.regionId : undefined),
);
const allSelected = computed(
  () => rows.value.length > 0 && rows.value.every((row) => selected.value.has(row.key)),
);

function hasChildren(row: RegionDisplayRow): boolean {
  return row.childCount > 0;
}

function toggleCollapse(row: RegionDisplayRow) {
  const next = new Set(collapsed.value);
  if (next.has(row.key)) next.delete(row.key);
  else next.add(row.key);
  collapsed.value = next;
}

function toggleSelect(key: string) {
  const next = new Set(selected.value);
  if (next.has(key)) next.delete(key);
  else next.add(key);
  selected.value = next;
}

function toggleSelectAll() {
  selected.value = allSelected.value ? new Set() : new Set(rows.value.map((row) => row.key));
}

function clearSelection() {
  selected.value = new Set();
}

async function load() {
  if (!canRead.value) {
    records.value = [];
    loading.value = false;
    return;
  }
  loading.value = true;
  loadFailed.value = '';
  try {
    const result = await authStore.api.call('listRegions', {
      body: keyword.value ? { keyword: keyword.value } : {},
    });
    records.value = result.items;
    // 搜索后原选中项可能已经不在结果里；保留选中会让「批量删除」删到看不见的行。
    const visibleKeys = new Set(result.items.map((item) => item.id));
    selected.value = new Set([...selected.value].filter((key) => visibleKeys.has(key)));
  } catch (error) {
    records.value = [];
    // 失败不等于空树：必须让用户看到「没加载成功」而不是「一个地区都没有」。
    loadFailed.value =
      error instanceof ApiClientError ? error.message : $t('business-resources.regions.loadFailed');
  } finally {
    loading.value = false;
  }
}

function search() {
  keyword.value = keywordInput.value.trim();
  void load();
}

function resetSearch() {
  keywordInput.value = '';
  keyword.value = '';
  void load();
}

function openCreate() {
  formMode.value = 'create';
  Object.assign(form, { name: '', parentId: '', regionId: '', sortOrder: 0 });
  formError.value = '';
  formOpen.value = true;
}

function openEdit(row: RegionDisplayRow) {
  const record = records.value.find((item) => item.id === row.key);
  formMode.value = 'edit';
  Object.assign(form, {
    name: record?.name ?? row.name,
    parentId: record?.parentId ?? '',
    regionId: row.key,
    sortOrder: record?.sortOrder ?? row.sortOrder,
  });
  formError.value = '';
  formOpen.value = true;
}

function openAddChild(row: RegionDisplayRow) {
  formMode.value = 'child';
  Object.assign(form, { name: '', parentId: row.key, regionId: '', sortOrder: row.childCount });
  formError.value = '';
  formOpen.value = true;
}

function describeError(error: unknown, fallbackKey: string): string {
  return error instanceof ApiClientError ? error.message : $t(fallbackKey);
}

async function submitForm() {
  if (busy.value) return;
  formError.value = '';
  const name = form.name.trim();
  if (!name) {
    formError.value = $t('business-resources.regions.nameRequired');
    return;
  }
  const parentId = form.parentId || null;
  if (regionNameTaken(records.value, name, parentId, form.regionId || undefined)) {
    formError.value = $t('business-resources.regions.nameDuplicate', { name });
    return;
  }

  busy.value = true;
  try {
    if (formMode.value === 'edit') {
      await authStore.api.call('updateRegion', {
        body: { name, parentId, sortOrder: form.sortOrder },
        params: { regionId: form.regionId },
      });
      message.success($t('business-resources.regions.updateDone', { name }));
    } else {
      await authStore.api.call('createRegion', {
        body: { name, sortOrder: form.sortOrder, ...(parentId ? { parentId } : {}) },
      });
      message.success($t('business-resources.regions.createDone', { name }));
    }
    formOpen.value = false;
    await load();
  } catch (error) {
    formError.value = error instanceof ApiClientError && error.code === 'REGION_NAME_CONFLICT' ? $t('business-resources.regions.nameDuplicate', { name }) : describeError(error, 'business-resources.regions.saveFailed');
  } finally {
    busy.value = false;
  }
}

/**
 * 删除的两种失败语义必须分开说：REGION_REFERENCED（还有子地区或线路挂着）
 * 与其它错误。前者要把引用数报出来，用户才知道该先删哪个。
 */
function describeDeleteError(error: unknown, name: string): string {
  if (error instanceof ApiClientError) {
    if (error.code === 'REGION_REFERENCED') {
      const details = (error.details ?? {}) as { childCount?: number; routeCount?: number };
      return $t('business-resources.regions.deleteReferenced', {
        childCount: details.childCount ?? 0,
        name,
        routeCount: details.routeCount ?? 0,
      });
    }
    return error.message;
  }
  return $t('business-resources.regions.deleteFailed', { name });
}

async function confirmDelete(row: RegionDisplayRow) {
  if (busy.value) return;
  busy.value = true;
  try {
    await authStore.api.call('deleteRegion', { params: { regionId: row.key } });
    message.success($t('business-resources.regions.deleteDone', { name: row.name }));
    selected.value.delete(row.key);
    await load();
  } catch (error) {
    message.error(describeDeleteError(error, row.name));
  } finally {
    busy.value = false;
  }
}

/** 批量删除逐条走，被引用的不删也不中断：一次操作给出「成功 N / 跳过 M」两个数。 */
async function confirmBatchDelete() {
  if (busy.value) return;
  busy.value = true;
  let done = 0;
  let blocked = 0;
  try {
    for (const regionId of selected.value) {
      const row = records.value.find((item) => item.id === regionId);
      try {
        await authStore.api.call('deleteRegion', { params: { regionId } });
        done += 1;
      } catch {
        blocked += 1;
      }
      if (row) selected.value.delete(regionId);
    }
    if (blocked > 0) {
      message.warning(
        $t('business-resources.regions.batchDeletePartial', { blocked, done }),
      );
    } else {
      message.success($t('business-resources.regions.batchDeleteDone', { count: done }));
    }
    await load();
  } finally {
    busy.value = false;
  }
}

/**
 * 同级上移/下移 = 交换 sortOrder。
 *
 * 目标站靠拖拽，我们不做拖拽（HTML5 拖放在表格行里误触太多），但排序是真实字段，
 * 两个 update 就能落库；相邻两条 sortOrder 相同时用 ±1 拉开，否则交换会「点了没反应」。
 */
async function move(row: RegionDisplayRow, direction: 'down' | 'up') {
  if (busy.value) return;
  const swap = regionSwapTarget(records.value, row.key, direction);
  if (!swap) return;
  const current = records.value.find((item) => item.id === swap.regionId);
  const sibling = records.value.find((item) => item.id === swap.siblingId);
  if (!current || !sibling) return;

  busy.value = true;
  try {
    if (current.sortOrder === sibling.sortOrder) {
      const nextSort = direction === 'up' ? sibling.sortOrder - 1 : sibling.sortOrder + 1;
      await authStore.api.call('updateRegion', {
        body: { sortOrder: nextSort },
        params: { regionId: current.id },
      });
    } else {
      await authStore.api.call('updateRegion', {
        body: { sortOrder: sibling.sortOrder },
        params: { regionId: current.id },
      });
      await authStore.api.call('updateRegion', {
        body: { sortOrder: current.sortOrder },
        params: { regionId: sibling.id },
      });
    }
    await load();
  } catch (error) {
    message.error(describeError(error, 'business-resources.regions.saveFailed'));
  } finally {
    busy.value = false;
  }
}

onMounted(load);
</script>

<template>
  <div class="target-page regions-page">
    <div class="ov-page-title">
      <span class="ov-page-title-icon"><i class="bi bi-geo-alt"></i></span>
      <div>
        <h5>{{ $t('business-resources.regions.title') }}</h5>
        <p>{{ $t('business-resources.regions.description') }}</p>
      </div>
    </div>

    <div v-if="!canRead" class="alert alert-warning" data-testid="regions-no-permission">
      <i class="bi bi-shield-lock me-2"></i>{{ $t('business-resources.regions.forbidden') }}
    </div>

    <template v-else>
      <div class="d-flex flex-wrap align-items-center gap-2 mb-3">
        <button
          v-if="canWrite"
          class="btn btn-primary btn-sm"
          data-testid="regions-add"
          type="button"
          @click="openCreate"
        >
          <i class="bi bi-plus-lg me-1"></i>{{ $t('business-resources.regions.add') }}
        </button>
        <input
          v-model="keywordInput"
          class="form-control form-control-sm ov-filter-field"
          data-testid="regions-search"
          :placeholder="$t('business-resources.regions.keywordPlaceholder')"
          type="text"
          @keyup.enter="search"
        />
        <button class="btn btn-sm btn-outline-secondary" type="button" @click="search">
          {{ $t('business-resources.regions.search') }}
        </button>
        <button class="btn btn-sm btn-outline-secondary" type="button" @click="resetSearch">
          {{ $t('business-resources.regions.reset') }}
        </button>
        <template v-if="selected.size > 0">
          <span class="text-muted small">
            {{ $t('business-resources.regions.selectedCount', { count: selected.size }) }}
          </span>
          <Popconfirm
            :ok-text="$t('business-resources.regions.batchDelete')"
            :title="$t('business-resources.regions.batchConfirm', { count: selected.size })"
            @confirm="confirmBatchDelete"
          >
            <button class="btn btn-sm btn-ored" data-testid="regions-batch-delete" type="button">
              {{ $t('business-resources.regions.batchDelete') }}
            </button>
          </Popconfirm>
          <button class="btn btn-sm btn-outline-secondary ms-auto" type="button" @click="clearSelection">
            {{ $t('business-resources.regions.cancelSelection') }}
          </button>
        </template>
      </div>

      <div v-if="loadFailed" class="alert alert-danger" role="alert">
        {{ loadFailed }}
        <button class="btn btn-sm btn-light ms-2" type="button" @click="load">
          {{ $t('business-resources.regions.retry') }}
        </button>
      </div>

      <div class="card oms-list-card">
        <div class="table-responsive oms-table-scroll">
          <table class="table oms-data-table table-hover align-middle mb-0">
            <thead>
              <tr>
                <th style="width: 44px">
                  <input
                    :checked="allSelected"
                    class="form-check-input"
                    type="checkbox"
                    @change="toggleSelectAll"
                  />
                </th>
                <th>{{ $t('business-resources.regions.colName') }}</th>
                <th style="width: 110px">{{ $t('business-resources.regions.colChildren') }}</th>
                <th style="width: 110px">{{ $t('business-resources.regions.colOrders') }}</th>
                <th style="width: 120px">{{ $t('business-resources.regions.colOrderAmount') }}</th>
                <th style="width: 90px">{{ $t('business-resources.regions.colSort') }}</th>
                <th style="width: 300px">{{ $t('business-resources.regions.colAction') }}</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="row in rows" :key="row.key" :data-testid="`regions-row-${ row.name}`">
                <td>
                  <input
                    :checked="selected.has(row.key)"
                    class="form-check-input"
                    type="checkbox"
                    @change="toggleSelect(row.key)"
                  />
                </td>
                <td>
                  <span :style="{ paddingLeft: `${row.level * 18 }px` }">
                    <button
                      v-if="hasChildren(row)"
                      class="btn btn-sm btn-link p-0 me-1"
                      type="button"
                      :aria-label="
                        collapsed.has(row.key)
                          ? $t('business-resources.regions.expand')
                          : $t('business-resources.regions.collapse')
                      "
                      @click="toggleCollapse(row)"
                    >
                      <i
                        :class="
                          collapsed.has(row.key) ? 'bi bi-caret-right-fill' : 'bi bi-caret-down-fill'
                        "
                      ></i>
                    </button>
                    <span>{{ row.name }}</span>
                  </span>
                  <small class="d-block text-muted">
                    {{ $t('business-resources.regions.routeCount', { count: row.routeCount }) }}
                  </small>
                </td>
                <td>{{ row.childCount }}</td>
                <td>0</td>
                <td>-</td>
                <td>{{ row.sortOrder }}</td>
                <td>
                  <div v-if="canWrite" class="d-flex flex-wrap gap-1">
                    <button class="btn btn-sm btn-light" type="button" @click="openEdit(row)">
                      {{ $t('business-resources.regions.edit') }}
                    </button>
                    <button class="btn btn-sm btn-light" type="button" @click="openAddChild(row)">
                      {{ $t('business-resources.regions.addChild') }}
                    </button>
                    <button
                      class="btn btn-sm btn-light"
                      :disabled="busy || rows[0]?.key === row.key"
                      type="button"
                      :aria-label="$t('business-resources.regions.moveUp')"
                      @click="move(row, 'up')"
                    >
                      <i class="bi bi-arrow-up"></i>
                    </button>
                    <button
                      class="btn btn-sm btn-light"
                      :disabled="busy || rows[rows.length - 1]?.key === row.key"
                      type="button"
                      :aria-label="$t('business-resources.regions.moveDown')"
                      @click="move(row, 'down')"
                    >
                      <i class="bi bi-arrow-down"></i>
                    </button>
                    <Popconfirm
                      :ok-text="$t('business-resources.regions.delete')"
                      :title="$t('business-resources.regions.deleteConfirm', { name: row.name })"
                      @confirm="confirmDelete(row)"
                    >
                      <button class="btn btn-sm btn-outline-danger" type="button">
                        {{ $t('business-resources.regions.delete') }}
                      </button>
                    </Popconfirm>
                  </div>
                  <span v-else class="text-muted">-</span>
                </td>
              </tr>
              <tr v-if="!loading && rows.length === 0">
                <td class="text-center text-muted py-4" colspan="7">
                  {{ keyword ? $t('business-resources.regions.emptyNoMatch') : $t('business-resources.regions.empty') }}
                </td>
              </tr>
              <tr v-if="loading">
                <td class="text-center text-muted py-4" colspan="7">…</td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>

      <p class="text-muted small mt-2">{{ $t('business-resources.regions.footNote') }}</p>
      <p class="text-muted small mt-1">
        {{ $t('business-resources.regions.total', { total: topLevel.length }) }}
      </p>
    </template>

    <Modal
      :footer="null"
      :open="formOpen"
      :title="
        formMode === 'edit'
          ? $t('business-resources.regions.editTitle')
          : $t('business-resources.regions.addTitle')
      "
      @update:open="formOpen = $event"
    >
      <div class="mb-3">
        <label class="form-label">{{ $t('business-resources.regions.formParent') }}</label>
        <select v-model="form.parentId" class="form-select" data-testid="regions-form-parent">
          <option value="">{{ $t('business-resources.regions.formParentTop') }}</option>
          <option v-for="choice in parentChoices" :key="choice.value" :value="choice.value">
            {{ '\u00a0'.repeat(choice.level * 2) }}{{ choice.label }}
          </option>
        </select>
      </div>
      <div class="mb-3">
        <label class="form-label">
          {{ $t('business-resources.regions.formName') }} <span class="text-danger">*</span>
        </label>
        <input v-model="form.name" class="form-control" data-testid="regions-form-name" type="text" />
      </div>
      <div class="mb-3">
        <label class="form-label">{{ $t('business-resources.regions.formSort') }}</label>
        <input v-model.number="form.sortOrder" class="form-control" type="number" />
      </div>
      <p v-if="formError" class="text-danger small mb-0" role="alert">{{ formError }}</p>
      <div class="d-flex justify-content-end gap-2 mt-3">
        <button class="btn btn-sm btn-muted" type="button" @click="formOpen = false">
          {{ $t('business-resources.regions.cancel') }}
        </button>
        <button
          class="btn btn-sm btn-primary"
          :disabled="busy"
          type="button"
          @click="submitForm"
        >
          {{ $t('business-resources.regions.save') }}
        </button>
      </div>
    </Modal>
  </div>
</template>
