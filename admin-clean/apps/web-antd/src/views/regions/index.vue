<script lang="ts" setup>
import type { Permission } from '@erp/contracts';

import type { RegionNode, RegionRouteRow } from './regions-display';

import { computed, onMounted, reactive, ref } from 'vue';

import { authorizationForRole, PERMISSIONS } from '@erp/contracts';
import { Modal, Popconfirm } from 'ant-design-vue';

import { ApiClientError } from '#/lib/api-client';
import { $t } from '#/locales';
import { useAuthStore } from '#/store';

import {
  buildRegionTree,
  REGION_MAX_PAGES,
  REGION_PAGE_SIZE,
  regionChildCountText,
  regionDisplayName,
  regionOrderCountText,
  visibleRegionNodes,
} from './regions-display';

defineOptions({ name: 'BasicRegions' });

/**
 * 目标站 /regions 是「树形地区 + 关联订单 / 订单金额 / 排序」。
 *
 * 契约里没有地区主数据接口（没有 /api/regions，也没有 region 表），所以本页的树由线路上的
 * `region` 自由文本推导（证据 pages/regions.json 表头：名称 / 子地区数 / 关联订单 / 订单金额 / 排序 / 操作）。
 * 新增 / 子地区 / 编辑 / 删除 / 批量删除 按目标站位置保留，点了会明确说明缺哪个接口，
 * 不假装成功，也不弹一个什么也不做的原生对话框。
 */
const authStore = useAuthStore();

const rows = ref<RegionRouteRow[]>([]);
const loading = ref(true);
const loadFailed = ref('');
const truncated = ref(false);

const collapsed = ref<Set<string>>(new Set());
const selected = ref<Set<string>>(new Set());

const formOpen = ref(false);
const gapOpen = ref(false);
const gapTitle = ref('');
const formError = ref('');
const formMode = ref<'child' | 'create' | 'edit'>('create');
const form = reactive({ key: '', name: '', parentKey: '', sortOrder: 0 });

/** 统计范围上限，页面说明里要如实写出来。 */
const routeLimit = REGION_MAX_PAGES * REGION_PAGE_SIZE;

const permissions = computed<readonly Permission[]>(() => {
  const role = authStore.currentOrganization?.role;
  return role ? authorizationForRole(role).permissions : [];
});
const canRead = computed(() => permissions.value.includes(PERMISSIONS.ROUTE_READ));
/** 隐藏入口只影响体验：服务端仍按 route.write 独立校验。 */
const canWrite = computed(() => permissions.value.includes(PERMISSIONS.ROUTE_WRITE));

const tree = computed(() => buildRegionTree(rows.value, '', { truncated: truncated.value }));
const visible = computed(() => visibleRegionNodes(tree.value, collapsed.value));
const topLevel = computed(() => tree.value.nodes.filter((node) => node.level === 0));
const allSelected = computed(
  () => visible.value.length > 0 && visible.value.every((node) => selected.value.has(node.key)),
);

function hasChildren(node: RegionNode): boolean {
  return node.childCount > 0;
}

function toggleCollapse(node: RegionNode) {
  const next = new Set(collapsed.value);
  if (next.has(node.key)) next.delete(node.key);
  else next.add(node.key);
  collapsed.value = next;
}

function toggleSelect(key: string) {
  const next = new Set(selected.value);
  if (next.has(key)) next.delete(key);
  else next.add(key);
  selected.value = next;
}

function toggleSelectAll() {
  selected.value = allSelected.value ? new Set() : new Set(visible.value.map((node) => node.key));
}

function clearSelection() {
  selected.value = new Set();
}

/** 线路最多翻 20 页；命中上限就明说统计到的范围，不静默截断。 */
async function load() {
  if (!canRead.value) {
    rows.value = [];
    loading.value = false;
    return;
  }
  loading.value = true;
  loadFailed.value = '';
  const collected: RegionRouteRow[] = [];
  let hitLimit = false;
  try {
    for (let index = 1; index <= REGION_MAX_PAGES; index += 1) {
      const result = await authStore.api.call('listRoutes', {
        body: { order: 'asc', page: index, pageSize: REGION_PAGE_SIZE, sort: 'name' },
      });
      collected.push(
        ...result.items.map((item) => ({ id: item.id, name: item.name, region: item.region })),
      );
      if (collected.length >= result.total) break;
      if (index === REGION_MAX_PAGES) hitLimit = true;
    }
    rows.value = collected;
    truncated.value = hitLimit;
  } catch (error) {
    rows.value = [];
    truncated.value = false;
    // 失败不等于空树：必须让用户看到「没加载成功」而不是「一个地区都没有」。
    loadFailed.value = error instanceof ApiClientError ? error.message : $t('business-resources.regions.loadFailed');
  } finally {
    loading.value = false;
  }
}

function openGap(title: string) {
  gapTitle.value = title;
  gapOpen.value = true;
}

function openCreate() {
  formMode.value = 'create';
  Object.assign(form, { key: '', name: '', parentKey: '', sortOrder: 0 });
  formError.value = '';
  formOpen.value = true;
}

function openEdit(node: RegionNode) {
  formMode.value = 'edit';
  Object.assign(form, {
    key: node.key,
    name: node.name,
    parentKey: node.parentKey ?? '',
    sortOrder: node.sortOrder,
  });
  formError.value = '';
  formOpen.value = true;
}

function openAddChild(node: RegionNode) {
  formMode.value = 'child';
  Object.assign(form, { key: '', name: '', parentKey: node.key, sortOrder: 0 });
  formError.value = '';
  formOpen.value = true;
}

/** 保存要等 /api/regions。先本地校验必填（目标站 name 是必填项），再如实说明接口缺失。 */
function submitForm() {
  if (!form.name.trim()) {
    formError.value = $t('business-resources.regions.nameRequired');
    return;
  }
  formOpen.value = false;
  openGap($t('business-resources.regions.gapActionTitle'));
}

function confirmDelete() {
  openGap($t('business-resources.regions.gapActionTitle'));
}

function confirmBatchDelete() {
  openGap($t('business-resources.regions.gapActionTitle'));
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
        <button v-if="canWrite" class="btn btn-primary btn-sm" type="button" @click="openCreate">
          <i class="bi bi-plus-lg me-1"></i>{{ $t('business-resources.regions.add') }}
        </button>
        <template v-if="selected.size > 0">
          <span class="text-muted small">
            {{ $t('business-resources.regions.selectedCount', { count: selected.size }) }}
          </span>
          <Popconfirm :ok-text="$t('business-resources.regions.batchDelete')" :title="$t('business-resources.regions.batchConfirm')" @confirm="confirmBatchDelete">
            <button class="btn btn-sm btn-ored" type="button">{{ $t('business-resources.regions.batchDelete') }}</button>
          </Popconfirm>
          <button class="btn btn-sm btn-outline-secondary ms-auto" type="button" @click="clearSelection">
            {{ $t('business-resources.regions.cancelSelection') }}
          </button>
        </template>
      </div>

      <div class="alert alert-info py-2 small" data-testid="regions-gap-notice">
        <i class="bi bi-info-circle me-1"></i>{{ $t('business-resources.regions.gapNotice') }}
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
                  <input :checked="allSelected" class="form-check-input" type="checkbox" @change="toggleSelectAll" />
                </th>
                <th>{{ $t('business-resources.regions.colName') }}</th>
                <th style="width: 110px">{{ $t('business-resources.regions.colChildren') }}</th>
                <th style="width: 110px">{{ $t('business-resources.regions.colOrders') }}</th>
                <th style="width: 120px">{{ $t('business-resources.regions.colOrderAmount') }}</th>
                <th style="width: 90px">{{ $t('business-resources.regions.colSort') }}</th>
                <th style="width: 230px">{{ $t('business-resources.regions.colAction') }}</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="node in visible" :key="node.key">
                <td>
                  <input
                    :checked="selected.has(node.key)"
                    class="form-check-input"
                    type="checkbox"
                    @change="toggleSelect(node.key)"
                  />
                </td>
                <td>
                  <span :style="{ paddingLeft: `${node.level * 18 }px` }">
                    <button
                      v-if="hasChildren(node)"
                      class="btn btn-sm btn-link p-0 me-1"
                      type="button"
                      :aria-label="collapsed.has(node.key) ? $t('business-resources.regions.expand') : $t('business-resources.regions.collapse')"
                      @click="toggleCollapse(node)"
                    >
                      <i :class="collapsed.has(node.key) ? 'bi bi-caret-right-fill' : 'bi bi-caret-down-fill'"></i>
                    </button>
                    <span>{{ regionDisplayName(node, $t) }}</span>
                  </span>
                </td>
                <td>{{ regionChildCountText(node) }}</td>
                <td>{{ regionOrderCountText(node) }}</td>
                <td>-</td>
                <td>{{ node.sortOrder }}</td>
                <td>
                  <div v-if="canWrite" class="d-flex flex-wrap gap-1">
                    <button class="btn btn-sm btn-light" type="button" @click="openEdit(node)">
                      {{ $t('business-resources.regions.edit') }}
                    </button>
                    <button class="btn btn-sm btn-light" type="button" @click="openAddChild(node)">
                      {{ $t('business-resources.regions.addChild') }}
                    </button>
                    <Popconfirm :ok-text="$t('business-resources.regions.delete')" :title="$t('business-resources.regions.deleteConfirm', { name: regionDisplayName(node, $t) })" @confirm="confirmDelete()">
                      <button class="btn btn-sm btn-outline-danger" type="button">
                        {{ $t('business-resources.regions.delete') }}
                      </button>
                    </Popconfirm>
                  </div>
                  <span v-else class="text-muted">-</span>
                </td>
              </tr>
              <tr v-if="!loading && visible.length === 0">
                <td class="text-center text-muted py-4" colspan="7">{{ $t('business-resources.regions.empty') }}</td>
              </tr>
              <tr v-if="loading">
                <td class="text-center text-muted py-4" colspan="7">…</td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>

      <p v-if="truncated" class="text-muted small mt-2">
        {{ $t('business-resources.regions.footNote', { limit: routeLimit }) }}
      </p>

      <p class="text-muted small mt-1">{{ $t('business-resources.regions.total', { total: tree.total }) }}</p>
    </template>

    <Modal :footer="null" :open="formOpen" :title="formMode === 'edit' ? $t('business-resources.regions.editTitle') : $t('business-resources.regions.addTitle')" @update:open="formOpen = $event">
      <div class="mb-3">
        <label class="form-label">{{ $t('business-resources.regions.formParent') }}</label>
        <select v-model="form.parentKey" class="form-select" :disabled="formMode === 'edit'">
          <option value="">{{ $t('business-resources.regions.formParentTop') }}</option>
          <option v-for="node in topLevel" :key="node.key" :value="node.key">
            {{ regionDisplayName(node, $t) }}
          </option>
        </select>
      </div>
      <div class="mb-3">
        <label class="form-label">{{ $t('business-resources.regions.formName') }} <span class="text-danger">*</span></label>
        <input v-model="form.name" class="form-control" type="text" />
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
        <button class="btn btn-sm btn-primary" type="button" @click="submitForm">
          {{ $t('business-resources.regions.save') }}
        </button>
      </div>
    </Modal>

    <Modal :footer="null" :open="gapOpen" :title="gapTitle" @update:open="gapOpen = $event">
      <p class="mb-0 small">{{ $t('business-resources.regions.gapNotice') }}</p>
      <div class="d-flex justify-content-end mt-3">
        <button class="btn btn-sm btn-muted" type="button" @click="gapOpen = false">
          {{ $t('business-resources.regions.cancel') }}
        </button>
      </div>
    </Modal>
  </div>
</template>