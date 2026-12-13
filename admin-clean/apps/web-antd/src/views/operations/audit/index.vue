<script lang="ts" setup>
import type { AuditEvent, Permission } from '@erp/contracts';

import { computed, onMounted, reactive, ref } from 'vue';

import {
  authorizationForRole,
  DEFAULT_PAGE_SIZE,
  PAGE_SIZE_OPTIONS,
  PERMISSIONS,
} from '@erp/contracts';
import { Button, DatePicker, Pagination, Select, SelectOption } from 'ant-design-vue';

import { ApiClientError } from '#/lib/api-client';
import { displayText, formatDateTime } from '#/lib/format';
import { $t } from '#/locales';
import { useAuthStore } from '#/store';

import {
  actionLabelOf,
  actorOf,
  auditCsvFilename,
  auditQueryOf,
  buildAuditCsv,
  entityLabelOf,
  exportPages,
  levelLabelKey,
  levelSourceOf,
  objectDisplayOf,
  objectOf,
} from './audit-display';

/**
 * 审计日志。
 *
 * 五列口径（REPLICATION_SPEC §7 第 19 条：时间 / 操作者 / 对象 / 动作 / 详情，已记录审批级次文案）：
 * - 时间、操作者、动作直接来自 auditEventSchema；
 * - 对象 = entityType + entityId，契约没有独立的对象名，只能用这两个字段拼；
 * - 级次 = summary 里的「A → B」迁移轨迹（服务端 summarize() 拼的），
 *   拿不到轨迹时用 action 分类的中文兜底 —— 契约没有结构化级次字段，这是已知缺口。
 * 筛选走 listAuditFacets 的真实 facets，CSV 导出把当前筛选的全部页拉全再拼。
 */
defineOptions({ name: 'OpsAudit' });

const authStore = useAuthStore();

const loading = ref(true);
const errorText = ref('');
const items = ref<AuditEvent[]>([]);
const total = ref(0);
const actions = ref<string[]>([]);
const entityTypes = ref<string[]>([]);
const facetsError = ref('');
const exporting = ref(false);

const filters = reactive({
  action: undefined as string | undefined,
  entityType: undefined as string | undefined,
  /** 起止日期（YYYY-MM-DD，本地日历日）；空串表示不限。 */
  from: '',
  page: 1,
  pageSize: DEFAULT_PAGE_SIZE,
  to: '',
});
const pageSizeOptions = PAGE_SIZE_OPTIONS.map(String);

/**
 * 日期选择器的绑定值：[起, 止]，value-format 已设为 YYYY-MM-DD，
 * 空串表示该端不限（筛选串里就不带 from/to）。
 */
const dateRange = computed<[string, string]>(() => [filters.from ?? '', filters.to ?? '']);

const permissions = computed<readonly Permission[]>(() => {
  const role = authStore.currentOrganization?.role;
  return role ? authorizationForRole(role).permissions : [];
});
const canRead = computed(() => permissions.value.includes(PERMISSIONS.AUDIT_READ));

const columns = computed(() => [
  { dataIndex: 'createdAt', key: 'createdAt', title: $t('audit.colTime'), width: 180 },
  { dataIndex: 'actorName', key: 'actorName', title: $t('audit.colActor'), width: 130 },
  { key: 'object', title: $t('audit.colObject'), width: 220 },
  { dataIndex: 'action', key: 'action', title: $t('audit.colAction'), width: 200 },
  { key: 'level', title: $t('audit.colStage'), width: 200 },
  { dataIndex: 'summary', key: 'summary', title: $t('audit.colSummary') },
]);

/** 当前筛选条件，作为分页/导出共用的入参。 */
function currentQuery(page: number, pageSize: number) {
  return auditQueryOf({
    action: filters.action ?? '',
    actorMode: 'all',
    entityType: filters.entityType ?? '',
    from: filters.from,
    page,
    pageSize,
    to: filters.to,
  });
}

let requestSeq = 0;

async function load() {
  if (!canRead.value) {
    items.value = [];
    total.value = 0;
    loading.value = false;
    return;
  }
  const seq = ++requestSeq;
  loading.value = true;
  errorText.value = '';
  try {
    const result = await authStore.api.call('listAuditEvents', {
      body: currentQuery(filters.page, filters.pageSize),
    });
    if (seq !== requestSeq) return;
    items.value = result.items;
    total.value = result.total;
  } catch (error) {
    if (seq !== requestSeq) return;
    items.value = [];
    total.value = 0;
    errorText.value = error instanceof ApiClientError ? error.message : $t('audit.loadFailed');
  } finally {
    if (seq === requestSeq) loading.value = false;
  }
}

async function loadFacets() {
  // 没有 audit.read 就不该向审计端点发任何请求：服务端会拒，客户端不该先问。
  if (!canRead.value) return;
  try {
    const result = await authStore.api.call('listAuditFacets');
    actions.value = result.actions;
    entityTypes.value = result.entityTypes;
    facetsError.value = '';
  } catch (error) {
    actions.value = [];
    entityTypes.value = [];
    facetsError.value = error instanceof ApiClientError ? error.message : $t('audit.facetsFailed');
  }
}

function applyFilters() {
  filters.page = 1;
  void load();
}

/**
 * 清空全部筛选条件并回到第一页。
 *
 * 清 dateRange 会触发下面的 watch（它自己会调 applyFilters），所以只有本来没选日期时
 * 才在这里补一次请求，避免同一个筛选条件连发两次。
 */
function resetFilters(): void {
  filters.action = undefined;
  filters.entityType = undefined;
  filters.from = '';
  filters.to = '';
  applyFilters();
}

/** 区间变更：两端都选了才带日期筛选；清空即回到「不限时间」。 */
function onDateChange(value: unknown): void {
  const picked = Array.isArray(value) ? value : [];
  const from = picked[0];
  const to = picked[1];
  filters.from = typeof from === 'string' ? from : '';
  filters.to = typeof to === 'string' ? to : '';
  applyFilters();
}

function onPageChange(page: number, pageSize: number) {
  filters.page = pageSize === filters.pageSize ? page : 1;
  filters.pageSize = pageSize;
  void load();
}

function levelTextOf(event: AuditEvent): string {
  const source = levelSourceOf(event);
  return source.text === '' ? $t(levelLabelKey(source.kind)) : source.text;
}

/**
 * 导出当前筛选的全部记录。
 * 一页一页拉（最多 MAX_EXPORT_PAGES 页），每页都是同一份筛选条件，
 * 拿齐后按表格列序拼 CSV；单页失败就停在那页并提示，不写半份文件。
 */
const MAX_EXPORT_PAGES = 20;

async function exportCsv() {
  if (!canRead.value || total.value === 0) {
    return;
  }
  exporting.value = true;
  try {
    const pages = exportPages(total.value, filters.pageSize, MAX_EXPORT_PAGES);
    const collected: AuditEvent[] = [];
    for (const page of pages) {
      const result = await authStore.api.call('listAuditEvents', {
        body: currentQuery(page, filters.pageSize),
      });
      collected.push(...result.items);
    }
    const headers: [string, string, string, string, string, string] = [
      $t('audit.colTime'),
      $t('audit.colActor'),
      $t('audit.colObject'),
      $t('audit.colAction'),
      $t('audit.colStage'),
      $t('audit.colSummary'),
    ];
    const rows = collected.map((event) => {
      const source = levelSourceOf(event);
      return {
        action: (event.action ?? '').trim(),
        actor: actorOf(event),
        level: source.text === '' ? $t(levelLabelKey(source.kind)) : source.text,
        object: objectOf(event),
        summary: (event.summary ?? '').trim(),
        time: Number.isNaN(Date.parse(event.createdAt))
          ? event.createdAt
          : new Date(event.createdAt).toLocaleString('zh-CN'),
      };
    });
    const csv = buildAuditCsv(rows, headers);
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = auditCsvFilename();
    anchor.click();
    URL.revokeObjectURL(url);
  } catch (error) {
    errorText.value = error instanceof ApiClientError ? error.message : $t('audit.exportFailed');
  } finally {
    exporting.value = false;
  }
}

onMounted(() => {
  void loadFacets();
  void load();
});
</script>

<template>
  <div class="target-page audit-page">
    <div class="ov-page-title">
      <span class="ov-page-title-icon"><i class="bi bi-shield-check"></i></span>
      <div>
        <h5>{{ $t('shell.menu.audit') }}</h5>
        <p>{{ $t('audit.description') }}</p>
      </div>
    </div>

    <div class="card oms-card">
      <div class="card-body">
        <div
          v-if="!canRead"
          class="alert alert-warning"
          role="alert"
          data-testid="audit-no-permission"
        >
          {{ $t('audit.noPermission') }}
        </div>
        <template v-else>
          <p class="mb-3 text-muted small">{{ $t('audit.note') }}</p>
          <div
            v-if="errorText"
            class="alert alert-warning d-flex justify-content-between align-items-center"
            role="alert"
            data-testid="audit-error"
          >
            <span>{{ errorText }}</span>
            <button type="button" class="btn btn-sm btn-outline-secondary" @click="load">
              {{ $t('common.reload') }}
            </button>
          </div>
          <div
            v-if="facetsError"
            class="alert alert-info"
            role="alert"
            data-testid="audit-facets-error"
          >
            {{ facetsError }}
          </div>

          <div class="d-flex flex-wrap align-items-center gap-3 mb-3">
            <Select
              v-model:value="filters.action"
              allow-clear
              aria-label="audit-action-filter"
              class="w-60"
              :placeholder="$t('audit.actionPlaceholder')"
              @change="applyFilters"
            >
              <SelectOption v-for="action in actions" :key="action" :value="action">
{{
                actionLabelOf(action)
              }}
</SelectOption>
            </Select>
            <Select
              v-model:value="filters.entityType"
              allow-clear
              aria-label="audit-entity-filter"
              class="w-48"
              :placeholder="$t('audit.entityPlaceholder')"
              @change="applyFilters"
            >
              <SelectOption v-for="type in entityTypes" :key="type" :value="type">
{{
                entityLabelOf(type)
              }}
</SelectOption>
            </Select>
            <DatePicker.RangePicker
              aria-label="audit-date-filter"
              :placeholder="[$t('audit.dateFrom'), $t('audit.dateTo')]"
              :value="dateRange"
              value-format="YYYY-MM-DD"
              @change="onDateChange"
            />
            <Button size="small" data-testid="audit-reset" @click="resetFilters">
              {{ $t('common.reset') }}
            </Button>
            <button
              type="button"
              class="btn btn-sm btn-primary"
              :disabled="total === 0"
              :class="{ disabled: exporting }"
              data-testid="audit-export"
              @click="exportCsv"
            >
              {{ $t('audit.export') }}
            </button>
            <span class="ms-auto text-muted small" data-testid="audit-total">{{ $t('audit.total', { total }) }}</span>
          </div>

          <div class="oms-table-scroll">
            <table class="table table-hover oms-data-table">
              <thead>
                <tr>
                  <th v-for="column in columns" :key="column.key">{{ column.title }}</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="event in items" :key="event.id">
                  <td>{{ formatDateTime(event.createdAt) }}</td>
                  <td>{{ displayText(actorOf(event)) }}</td>
                  <td>
                    <span v-if="objectOf(event)" :title="objectOf(event)">{{
                      objectDisplayOf(event)
                    }}</span>
                    <span v-else class="text-muted">{{ $t('audit.objectEmpty') }}</span>
                  </td>
                  <td>
                    <span :title="event.action ?? ''">{{ actionLabelOf(event.action) }}</span>
                  </td>
                  <td>
                    <span class="badge bg-light text-dark border">{{ levelTextOf(event) }}</span>
                  </td>
                  <td>
                    <span v-if="event.summary">{{ event.summary }}</span>
                    <span v-else class="text-muted">{{ $t('audit.unknownAction') }}</span>
                  </td>
                </tr>
                <tr v-if="loading">
                  <td :colspan="columns.length" class="text-center text-muted py-4">
                    {{ $t('common.loading') }}
                  </td>
                </tr>
                <tr v-else-if="items.length === 0">
                  <td :colspan="columns.length" class="text-center text-muted">
                    {{ $t('audit.empty') }}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>

          <div v-if="total > 0" class="d-flex justify-content-end mt-3">
            <Pagination
              :current="filters.page"
              :page-size="filters.pageSize"
              :page-size-options="pageSizeOptions"
              :total="total"
              show-size-changer
              @change="onPageChange"
            />
          </div>
        </template>
      </div>
    </div>
  </div>
</template>
