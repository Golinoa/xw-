<script lang="ts" setup>
import type { AuditEvent, Permission } from '@erp/contracts';

import { computed, onMounted, reactive, ref } from 'vue';

import { Page } from '@vben/common-ui';

import { authorizationForRole, DEFAULT_PAGE_SIZE, PAGE_SIZE_OPTIONS, PERMISSIONS } from '@erp/contracts';
import { Alert, Button, Card, Pagination, Select, SelectOption, Table, Tag, Tooltip } from 'ant-design-vue';

import { ApiClientError } from '#/lib/api-client';
import { displayText, formatDateTime } from '#/lib/format';
import { $t } from '#/locales';
import { useAuthStore } from '#/store';

import {
  actorOf,
  auditCsvFilename,
  auditQueryOf,
  buildAuditCsv,
  exportPages,
  levelLabelKey,
  levelSourceOf,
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
  page: 1,
  pageSize: DEFAULT_PAGE_SIZE,
});
const pageSizeOptions = PAGE_SIZE_OPTIONS.map(String);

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
    page,
    pageSize,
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

function onPageChange(page: number, pageSize: number) {
  filters.page = pageSize === filters.pageSize ? page : 1;
  filters.pageSize = pageSize;
  void load();
}

function levelTextOf(event: AuditEvent): string {
  const source = levelSourceOf(event);
  return source.text !== '' ? source.text : $t(levelLabelKey(source.kind));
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
        level: source.text !== '' ? source.text : $t(levelLabelKey(source.kind)),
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
  <Page :description="$t('audit.description')" :title="$t('shell.menu.audit')">
    <Card>
      <Alert
        v-if="!canRead"
        class="mb-4"
        data-testid="audit-no-permission"
        show-icon
        type="warning"
        :message="$t('audit.noPermission')"
      />
      <template v-else>
        <p class="mb-4 text-sm text-muted-foreground">{{ $t('audit.note') }}</p>
        <Alert
          v-if="errorText"
          class="mb-4"
          data-testid="audit-error"
          show-icon
          type="warning"
          :message="errorText"
        >
          <template #action>
            <Button size="small" @click="load">{{ $t('common.reload') }}</Button>
          </template>
        </Alert>
        <Alert
          v-if="facetsError"
          class="mb-4"
          data-testid="audit-facets-error"
          show-icon
          type="info"
          :message="facetsError"
        />

        <div class="mb-4 flex flex-wrap items-center gap-3">
          <Select
            v-model:value="filters.action"
            allow-clear
            aria-label="audit-action-filter"
            class="w-[240px]"
            :placeholder="$t('audit.actionPlaceholder')"
            @change="applyFilters"
          >
            <SelectOption v-for="action in actions" :key="action" :value="action">
              {{ action }}
            </SelectOption>
          </Select>
          <Select
            v-model:value="filters.entityType"
            allow-clear
            aria-label="audit-entity-filter"
            class="w-[200px]"
            :placeholder="$t('audit.entityPlaceholder')"
            @change="applyFilters"
          >
            <SelectOption v-for="type in entityTypes" :key="type" :value="type">
              {{ type }}
            </SelectOption>
          </Select>
          <Button
            :disabled="total === 0"
            :loading="exporting"
            data-testid="audit-export"
            @click="exportCsv"
          >
            {{ $t('audit.export') }}
          </Button>
          <span class="ml-auto text-sm text-muted-foreground">
            {{ $t('audit.total', { total }) }}
          </span>
        </div>

        <Table
          :columns="columns"
          :data-source="items"
          :loading="loading"
          :locale="{ emptyText: $t('audit.empty') }"
          :pagination="false"
          row-key="id"
          size="small"
        >
          <template #bodyCell="{ column, record }">
            <template v-if="column.key === 'createdAt'">
              {{ formatDateTime((record as AuditEvent).createdAt) }}
            </template>
            <template v-else-if="column.key === 'actorName'">
              {{ displayText(actorOf(record as AuditEvent)) }}
            </template>
            <template v-else-if="column.key === 'object'">
              <span v-if="objectOf(record as AuditEvent)">
                {{ objectOf(record as AuditEvent) }}
              </span>
              <span v-else class="text-muted-foreground">{{ $t('audit.objectEmpty') }}</span>
            </template>
            <template v-else-if="column.key === 'action'">
              <Tooltip :title="(record as AuditEvent).action ?? ''">
                <code class="text-sm">{{ displayText((record as AuditEvent).action) }}</code>
              </Tooltip>
            </template>
            <template v-else-if="column.key === 'level'">
              <Tag>{{ levelTextOf(record as AuditEvent) }}</Tag>
            </template>
            <template v-else-if="column.key === 'summary'">
              <span v-if="(record as AuditEvent).summary">
                {{ (record as AuditEvent).summary }}
              </span>
              <span v-else class="text-muted-foreground">{{ $t('audit.unknownAction') }}</span>
            </template>
          </template>
        </Table>

        <div v-if="total > 0" class="mt-4 flex justify-end">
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
    </Card>
  </Page>
</template>
