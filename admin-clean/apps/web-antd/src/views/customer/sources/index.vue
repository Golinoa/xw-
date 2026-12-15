<script lang="ts" setup>
import type { CustomerSource, Permission } from '@erp/contracts';

import { computed, onMounted, reactive, ref } from 'vue';

import { authorizationForRole, PERMISSIONS } from '@erp/contracts';
import { Checkbox, Input, InputNumber, message, Modal, Popconfirm, Select } from 'ant-design-vue';

import { ApiClientError } from '#/lib/api-client';
import { $t } from '#/locales';
import { useAuthStore } from '#/store';

defineOptions({ name: 'CustomerSources' });

/**
 * 客户来源渠道（目标站 /settings/customer-sources）。
 * 目标站表头只有 名称 / 排序 / 状态 / 操作 四列，每行三个动作：添加（在该行下建子渠道）/ 编辑 / 删除。
 * 层级不额外占一列，靠「顶级渠道在前、子渠道紧随其后」的排列表达。
 */
const authStore = useAuthStore();

const sources = ref<CustomerSource[]>([]);
const loading = ref(true);
const loadFailed = ref('');
const modalOpen = ref(false);
const saving = ref(false);
const formError = ref('');
const editing = ref<CustomerSource | null>(null);
const parentLock = ref<null | string>(null);

const form = reactive({
  isActive: true,
  name: '',
  parentId: undefined as string | undefined,
  sortOrder: 0,
});

const permissions = computed<readonly Permission[]>(() => {
  const role = authStore.currentOrganization?.role;
  return role ? authorizationForRole(role).permissions : [];
});
const canRead = computed(() => permissions.value.includes(PERMISSIONS.CUSTOMER_READ));
const canWrite = computed(() => permissions.value.includes(PERMISSIONS.CUSTOMER_WRITE));

/** 顶级渠道在前、其子渠道紧随，同级按 sortOrder 再按名称。 */
const orderedSources = computed(() => {
  const bySort = (left: CustomerSource, right: CustomerSource) =>
    left.sortOrder - right.sortOrder || left.name.localeCompare(right.name, 'zh-Hans-CN');
  const roots = sources.value.filter((item) => !item.parentId).toSorted(bySort);
  return roots.flatMap((root) => [
    root,
    ...sources.value.filter((item) => item.parentId === root.id).toSorted(bySort),
  ]);
});

const modalTitle = computed(() => {
  if (editing.value) return $t('business-resources.customerSources.editTitle');
  if (parentLock.value) {
    return $t('business-resources.customerSources.addChildTitle', { parent: parentLock.value });
  }
  return $t('business-resources.customerSources.addTitle');
});

/**
 * 有子渠道的来源不能改上级：来源只有两级，把父级挪到另一棵树下会造出第三级。
 * 服务端同样会拒（has_children），这里先让用户看见原因，而不是提交后才报错。
 */
const parentMoveLocked = computed(() => {
  const current = editing.value;
  if (!current) return false;
  return sources.value.some((item) => item.parentId === current.id);
});

const parentOptions = computed(() =>
  sources.value
    .filter((item) => !item.parentId && item.id !== editing.value?.id)
    .map((item) => ({ label: item.name, value: item.id })),
);

async function load() {
  if (!canRead.value) {
    sources.value = [];
    loading.value = false;
    return;
  }
  loading.value = true;
  loadFailed.value = '';
  try {
    // 必须显式要停用项：服务端默认只回启用的，缺了这个参数「停用」就等于删除。
    const result = await authStore.api.call('listCustomerSources', {
      body: { includeInactive: '1' },
    });
    sources.value = result.sources;
  } catch (error) {
    sources.value = [];
    loadFailed.value =
      error instanceof ApiClientError
        ? error.message
        : $t('business-resources.customerSources.loadFailed');
  } finally {
    loading.value = false;
  }
}

function openCreate(parent?: CustomerSource) {
  editing.value = null;
  parentLock.value = parent?.name ?? null;
  form.name = '';
  form.parentId = parent?.id;
  form.sortOrder = 0;
  form.isActive = true;
  formError.value = '';
  modalOpen.value = true;
}

function openEdit(source: CustomerSource) {
  editing.value = source;
  parentLock.value = null;
  form.name = source.name;
  form.parentId = source.parentId ?? undefined;
  form.sortOrder = source.sortOrder;
  form.isActive = source.isActive;
  formError.value = '';
  modalOpen.value = true;
}

async function submit() {
  if (saving.value) return;
  const name = form.name.trim();
  if (!name) {
    formError.value = $t('business-resources.customerSources.nameRequired');
    return;
  }
  saving.value = true;
  formError.value = '';
  try {
    if (editing.value) {
      // 上级现在可以改（移动层级）；环与两级结构的校验在服务端（validateSourceMove），
      // 前端只负责把「本级锁住」的情况说清楚。
      await authStore.api.call('updateCustomerSource', {
        body: {
          isActive: form.isActive,
          name,
          parentId: form.parentId ?? null,
          sortOrder: form.sortOrder,
        },
        params: { sourceId: editing.value.id },
      });
      message.success($t('business-resources.customerSources.updated'));
    } else {
      await authStore.api.call('createCustomerSource', {
        body: {
          name,
          sortOrder: form.sortOrder,
          ...(form.parentId ? { parentId: form.parentId } : {}),
        },
      });
      message.success($t('business-resources.customerSources.created'));
    }
    modalOpen.value = false;
    await load();
  } catch (error) {
    if (error instanceof ApiClientError) {
      formError.value =
        error.code === 'CONFLICT'
          ? $t('business-resources.customerSources.nameConflict')
          : error.message;
    } else {
      formError.value = $t('business-resources.customerSources.saveFailed');
    }
  } finally {
    saving.value = false;
  }
}

async function remove(source: CustomerSource) {
  loadFailed.value = '';
  try {
    await authStore.api.call('deleteCustomerSource', { params: { sourceId: source.id } });
    message.success($t('business-resources.customerSources.deleted'));
    await load();
  } catch (error) {
    // 服务端在有子渠道/被客户引用时会拒删，把原文案给用户，别自己编原因。
    loadFailed.value =
      error instanceof ApiClientError
        ? error.message
        : $t('business-resources.customerSources.deleteFailed');
  }
}

onMounted(load);
</script>
<template>
  <div class="target-page customer-sources-page">
    <div class="ov-page-title">
      <span class="ov-page-title-icon"><i class="bi bi-diagram-3"></i></span>
      <div>
        <h5>{{ $t('business-resources.customerSources.title') }}</h5>
        <p>{{ $t('business-resources.customerSources.description') }}</p>
      </div>
    </div>

    <div v-if="!canRead" class="alert alert-warning" data-testid="customer-sources-no-permission">
      <i class="bi bi-shield-lock me-2"></i>{{ $t('business-resources.customerSources.forbidden') }}
    </div>

    <template v-else>
      <div class="d-flex flex-wrap align-items-center gap-2 mb-3">
        <span class="text-muted tx-sm">
          {{ $t('business-resources.customerSources.total', { total: sources.length }) }}
        </span>
        <button
          v-if="canWrite"
          class="btn btn-sm btn-primary ms-auto"
          type="button"
          @click="openCreate()"
        >
          <i class="bi bi-plus-lg me-1"></i>{{ $t('business-resources.customerSources.add') }}
        </button>
      </div>

      <div v-if="loadFailed" class="alert alert-danger" role="alert">
        {{ loadFailed }}
        <button class="btn btn-sm btn-light mt-2" type="button" @click="load">
          {{ $t('business-resources.customerSources.retry') }}
        </button>
      </div>

      <div class="card oms-list-card">
        <div class="table-responsive oms-table-scroll">
          <table class="table oms-data-table table-hover align-middle mb-0">
            <thead>
              <tr>
                <th>{{ $t('business-resources.customerSources.colName') }}</th>
                <th class="text-end" style="width: 100px">
                  {{ $t('business-resources.customerSources.colSort') }}
                </th>
                <th style="width: 100px">{{ $t('business-resources.customerSources.colStatus') }}</th>
                <th style="width: 220px">{{ $t('business-resources.customerSources.colAction') }}</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="source in orderedSources" :key="source.id">
                <td>
                  <span v-if="source.parentId" class="text-muted me-1">└</span>
                  {{ source.name }}
                </td>
                <td class="text-end">{{ source.sortOrder }}</td>
                <td>
                  <span :class="source.isActive ? 'text-success' : 'text-muted'">
                    {{
                      source.isActive
                        ? $t('business-resources.customerSources.statusActive')
                        : $t('business-resources.customerSources.statusInactive')
                    }}
                  </span>
                </td>
                <td>
                  <div v-if="canWrite" class="d-flex flex-wrap gap-1">
                    <button
                      v-if="!source.parentId"
                      class="btn btn-sm btn-light"
                      type="button"
                      @click="openCreate(source)"
                    >
                      {{ $t('business-resources.customerSources.addChild') }}
                    </button>
                    <button class="btn btn-sm btn-light" type="button" @click="openEdit(source)">
                      {{ $t('business-resources.customerSources.edit') }}
                    </button>
                    <Popconfirm
                      :ok-text="$t('business-resources.customerSources.delete')"
                      :title="
                        $t('business-resources.customerSources.deleteConfirm', { name: source.name })
                      "
                      @confirm="remove(source)"
                    >
                      <button class="btn btn-sm btn-outline-danger" type="button">
                        {{ $t('business-resources.customerSources.delete') }}
                      </button>
                    </Popconfirm>
                  </div>
                  <span v-else class="text-muted">-</span>
                </td>
              </tr>
              <tr v-if="loading">
                <td class="text-center text-muted py-4" colspan="4">…</td>
              </tr>
              <tr v-else-if="orderedSources.length === 0">
                <td class="text-center text-muted py-4" colspan="4">
                  {{ $t('business-resources.customerSources.empty') }}
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>
</template>

    <Modal
      :cancel-text="$t('business-resources.customerSources.cancel')"
      :closable="!saving"
      :confirm-loading="saving"
      :mask-closable="!saving"
      :ok-text="$t('business-resources.customerSources.save')"
      :open="modalOpen"
      :title="modalTitle"
      @cancel="modalOpen = false"
      @ok="submit"
    >
      <div v-if="formError" class="alert alert-danger" role="alert">{{ formError }}</div>
      <div class="mb-3">
        <label class="form-label" for="source-name">
          {{ $t('business-resources.customerSources.formName') }}
          <span class="text-danger">*</span>
        </label>
        <Input
          id="source-name"
          v-model:value="form.name"
          :maxlength="30"
          :placeholder="$t('business-resources.customerSources.formNamePlaceholder')"
        />
      </div>
      <div class="mb-3">
        <label class="form-label" for="source-parent">
          {{ $t('business-resources.customerSources.formParent') }}
        </label>
        <Select
          id="source-parent"
          v-model:value="form.parentId"
          allow-clear
          :disabled="parentMoveLocked"
          :options="parentOptions"
          :placeholder="$t('business-resources.customerSources.formParentNone')"
        />
        <span v-if="parentMoveLocked" class="text-xs text-muted">
          {{ $t('business-resources.customerSources.parentLockedHint') }}
        </span>
      </div>
      <div class="mb-3">
        <label class="form-label" for="source-sort">
          {{ $t('business-resources.customerSources.formSort') }}
        </label>
        <InputNumber id="source-sort" v-model:value="form.sortOrder" :max="9999" :min="0" />
      </div>
      <div v-if="editing">
        <Checkbox v-model:checked="form.isActive">
          {{ $t('business-resources.customerSources.formActive') }}
        </Checkbox>
      </div>
    </Modal>
  </div>
</template>
