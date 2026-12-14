<script lang="ts" setup>
import type { Guide, Permission } from '@erp/contracts';

import type { GuideQuery } from './guide-display';

import { computed, reactive, ref, watch } from 'vue';

import { authorizationForRole, GUIDE_STATUSES, PERMISSIONS } from '@erp/contracts';
import { Button, Drawer, Input, Pagination, Popconfirm, Select, Tag } from 'ant-design-vue';

import { ApiClientError } from '#/lib/api-client';
import { displayText } from '#/lib/format';
import { $t } from '#/locales';
import { useAuthStore } from '#/store';

import {
  formatLanguages,
  GUIDE_PAGE_SIZES,
  GUIDE_STATUS_LABEL_KEYS,
  GUIDE_STATUS_TAG_COLORS,
  guideQueryToParams,
  isGuideStatus,
} from './guide-display';
import GuideFormModal from './guide-form-modal.vue';

/**
 * 导游主数据抽屉（挂在「导游排期」页内，不新增侧栏项）。
 *
 * 只做三件事：查（keyword + status + 分页）、改（新增/编辑）、停用/启用/删除。
 * 任何写操作完成后 emit('changed')，让排期页重新拉一次 —— 停用导游会直接影响排期下拉。
 */
const props = defineProps<{ open: boolean }>();

const emit = defineEmits<{
  changed: [];
  'update:open': [value: boolean];
}>();

const authStore = useAuthStore();

const permissions = computed<readonly Permission[]>(() => {
  const role = authStore.currentOrganization?.role;
  return role ? authorizationForRole(role).permissions : [];
});
const canRead = computed(() => permissions.value.includes(PERMISSIONS.GUIDE_READ));
const canWrite = computed(() => permissions.value.includes(PERMISSIONS.GUIDE_WRITE));

const query = reactive<GuideQuery>({ keyword: '', page: 1, pageSize: 15, status: 'all' });
const guides = ref<Guide[]>([]);
const total = ref(0);
const loading = ref(false);
const loadFailed = ref('');
const forbidden = ref(false);
const formOpen = ref(false);
const editing = ref<Guide | null>(null);
const actionError = ref('');
let requestSeq = 0;

const statusOptions = computed(() => [
  { label: $t('business-resources.guides.statusAll'), value: 'all' },
  ...GUIDE_STATUSES.map((value) => ({ label: $t(GUIDE_STATUS_LABEL_KEYS[value]), value })),
]);

async function load() {
  if (!canRead.value) {
    forbidden.value = true;
    return;
  }
  forbidden.value = false;
  const seq = (requestSeq += 1);
  loading.value = true;
  loadFailed.value = '';
  try {
    const page = await authStore.api.call('listGuides', {
      body: guideQueryToParams(query),
    });
    if (seq !== requestSeq) return;
    guides.value = page.items;
    total.value = page.total;
  } catch (error_) {
    if (seq !== requestSeq) return;
    guides.value = [];
    total.value = 0;
    if (error_ instanceof ApiClientError && error_.status === 403) {
      forbidden.value = true;
    } else {
      loadFailed.value =
        error_ instanceof ApiClientError
          ? error_.message
          : $t('business-resources.guides.loadFailed');
    }
  } finally {
    if (seq === requestSeq) loading.value = false;
  }
}

watch(
  () => props.open,
  (open) => {
    if (!open) return;
    query.keyword = '';
    query.status = 'all';
    query.page = 1;
    editing.value = null;
    actionError.value = '';
    void load();
  },
);

function reloadFromFirstPage() {
  query.page = 1;
  void load();
}

function openCreate() {
  editing.value = null;
  formOpen.value = true;
}

function openEdit(guide: Guide) {
  editing.value = guide;
  formOpen.value = true;
}

function onSaved() {
  emit('changed');
  void load();
}

function statusLabel(value: unknown): string {
  return typeof value === 'string' && isGuideStatus(value)
    ? $t(GUIDE_STATUS_LABEL_KEYS[value])
    : displayText(typeof value === 'string' ? value : null);
}

function statusColor(value: unknown): string {
  return typeof value === 'string' && isGuideStatus(value)
    ? GUIDE_STATUS_TAG_COLORS[value]
    : 'default';
}

async function toggleStatus(guide: Guide) {
  actionError.value = '';
  try {
    await authStore.api.call('updateGuide', {
      body: { status: guide.status === 'active' ? 'inactive' : 'active' },
      params: { guideId: guide.id },
    });
    onSaved();
  } catch (error_) {
    actionError.value =
      error_ instanceof ApiClientError
        ? error_.message
        : $t('business-resources.guides.saveFailed');
  }
}

async function remove(guide: Guide) {
  actionError.value = '';
  try {
    await authStore.api.call('deleteGuide', { params: { guideId: guide.id } });
    onSaved();
  } catch (error_) {
    actionError.value =
      error_ instanceof ApiClientError
        ? error_.message
        : $t('business-resources.guides.deleteFailed');
  }
}

function onPageChange(page: number, pageSize: number) {
  query.page = pageSize === query.pageSize ? page : 1;
  query.pageSize = pageSize;
  void load();
}
</script>

<template>
  <Drawer
    :open="open"
    :title="$t('business-resources.guides.manageTitle')"
    width="960"
    @update:open="emit('update:open', $event)"
  >
    <div v-if="!canRead || forbidden" class="alert alert-warning" role="alert">
      <i class="bi bi-exclamation-triangle me-2"></i
      >{{ $t('business-resources.guides.forbidden') }}
    </div>

    <template v-else>
      <p class="text-muted small">{{ $t('business-resources.guides.manageDescription') }}</p>

      <div v-if="loadFailed" class="alert alert-danger" role="alert">
        <i class="bi bi-x-circle me-2"></i>{{ loadFailed }}
      </div>
      <div v-if="actionError" class="alert alert-danger" role="alert">
        <i class="bi bi-x-circle me-2"></i>{{ actionError }}
      </div>

      <div class="card oms-card oms-filter-card">
        <div class="card-body d-flex flex-wrap align-items-center gap-2">
          <Input
            v-model:value="query.keyword"
            :placeholder="$t('business-resources.guides.searchPlaceholder')"
            allow-clear
            style="width: 220px"
            @press-enter="reloadFromFirstPage"
          />
          <Button @click="reloadFromFirstPage">
            {{ $t('business-resources.guides.search') }}
          </Button>
          <Select
            :options="statusOptions"
            :value="query.status"
            style="width: 150px"
            @change="
              (value: unknown) => {
                query.status = typeof value === 'string' && isGuideStatus(value) ? value : 'all';
                reloadFromFirstPage();
              }
            "
          />
          <Button v-if="canWrite" type="primary" class="ms-auto" @click="openCreate">
            {{ $t('business-resources.guides.create') }}
          </Button>
        </div>
      </div>

      <div class="card oms-card oms-list-card">
        <div class="card-body p-0">
          <div class="oms-table-scroll">
            <table class="table table-hover oms-data-table mb-0">
              <thead>
                <tr>
                  <th style="width: 140px">{{ $t('business-resources.guides.colName') }}</th>
                  <th style="width: 140px">{{ $t('business-resources.guides.colPhone') }}</th>
                  <th style="width: 180px">{{ $t('business-resources.guides.colIdCard') }}</th>
                  <th>{{ $t('business-resources.guides.colLanguages') }}</th>
                  <th style="width: 100px">{{ $t('business-resources.guides.colStatus') }}</th>
                  <th style="width: 160px">{{ $t('business-resources.guides.colRemark') }}</th>
                  <th v-if="canWrite" style="width: 200px">
                    {{ $t('business-resources.guides.colAction') }}
                  </th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="guide in guides" :key="guide.id">
                  <td class="fw-semibold">{{ displayText(guide.name) }}</td>
                  <td>{{ displayText(guide.phone) }}</td>
                  <td><code class="small">{{ displayText(guide.idCardMasked) }}</code></td>
                  <td>{{ displayText(formatLanguages(guide.languages)) }}</td>
                  <td>
                    <Tag :color="statusColor(guide.status)">{{ statusLabel(guide.status) }}</Tag>
                  </td>
                  <td>{{ displayText(guide.remark) }}</td>
                  <td v-if="canWrite">
                    <Button type="link" size="small" @click="openEdit(guide)">
                      {{ $t('business-resources.guides.editTitle') }}
                    </Button>
                    <Button type="link" size="small" @click="toggleStatus(guide)">
                      {{
                        guide.status === 'active'
                          ? $t('business-resources.guides.deactivate')
                          : $t('business-resources.guides.activate')
                      }}
                    </Button>
                    <Popconfirm
                      :title="$t('business-resources.guides.deleteConfirm', { name: guide.name })"
                      @confirm="remove(guide)"
                    >
                      <Button type="link" size="small" danger>
                        {{ $t('business-resources.guides.delete') }}
                      </Button>
                    </Popconfirm>
                  </td>
                </tr>
                <tr v-if="guides.length === 0">
                  <td class="text-center text-muted py-5" :colspan="canWrite ? 7 : 6">
                    {{ loading ? $t('common.loading') : $t('business-resources.guides.empty') }}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>

          <div v-if="total > 0" class="d-flex justify-content-end p-3">
            <Pagination
              :current="query.page"
              :page-size="query.pageSize"
              :page-size-options="GUIDE_PAGE_SIZES.map(String)"
              :show-total="(count: number) => $t('business-resources.guides.total', { total: count })"
              :total="total"
              show-quick-jumper
              show-size-changer
              @change="onPageChange"
            />
          </div>
        </div>
      </div>

      <GuideFormModal v-model:open="formOpen" :guide="editing" @saved="onSaved" />
    </template>
  </Drawer>
</template>
