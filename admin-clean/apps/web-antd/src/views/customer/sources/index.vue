<script lang="ts" setup>
import type { CustomerSource, Permission } from '@erp/contracts';

import { computed, onMounted, reactive, ref } from 'vue';

import { authorizationForRole, PERMISSIONS } from '@erp/contracts';
import {
  Alert,
  Form,
  FormItem,
  Input,
  InputNumber,
  message,
  Modal,
  Popconfirm,
  Select,
  SelectOption,
} from 'ant-design-vue';

import { ApiClientError } from '#/lib/api-client';
import { $t } from '#/locales';
import { useAuthStore } from '#/store';

defineOptions({ name: 'CustomerSources' });

const authStore = useAuthStore();

const sources = ref<CustomerSource[]>([]);
const loading = ref(true);
const loadFailed = ref('');
const modalOpen = ref(false);
const saving = ref(false);
const formError = ref('');
const editing = ref<CustomerSource | null>(null);

// `Select` 的 modelValue 不接受 null：未选中统一用 undefined，
// 提交时再分别映射成「不传」（新建）与契约里的 `null`（本页不允许改上级）。
const form = reactive({ name: '', parentId: undefined as string | undefined, sortOrder: 0 });

const permissions = computed<readonly Permission[]>(() => {
  const role = authStore.currentOrganization?.role;
  return role ? authorizationForRole(role).permissions : [];
});
const canRead = computed(() => permissions.value.includes(PERMISSIONS.CUSTOMER_READ));
const canWrite = computed(() => permissions.value.includes(PERMISSIONS.CUSTOMER_WRITE));

function parentName(id: null | string): string {
  if (!id) return '—';
  return sources.value.find((item) => item.id === id)?.name ?? '—';
}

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
      error instanceof ApiClientError ? error.message : $t('shell.customerSources.loadFailed');
  } finally {
    loading.value = false;
  }
}

function openCreate() {
  editing.value = null;
  form.name = '';
  form.parentId = undefined;
  form.sortOrder = 0;
  formError.value = '';
  modalOpen.value = true;
}

function openEdit(source: CustomerSource) {
  editing.value = source;
  form.name = source.name;
  form.parentId = source.parentId ?? undefined;
  form.sortOrder = source.sortOrder;
  formError.value = '';
  modalOpen.value = true;
}

async function submit() {
  if (saving.value) return;
  const name = form.name.trim();
  if (!name) {
    formError.value = $t('shell.customerSources.nameRequired');
    return;
  }
  saving.value = true;
  formError.value = '';
  try {
    if (editing.value) {
      // 契约刻意不许改上级：改层级要防环，删除重建更安全。
      await authStore.api.call('updateCustomerSource', {
        body: { name, sortOrder: form.sortOrder },
        params: { sourceId: editing.value.id },
      });
      message.success($t('shell.customerSources.updated'));
    } else {
      await authStore.api.call('createCustomerSource', {
        body: {
          name,
          sortOrder: form.sortOrder,
          ...(form.parentId ? { parentId: form.parentId } : {}),
        },
      });
      message.success($t('shell.customerSources.created'));
    }
    modalOpen.value = false;
    await load();
  } catch (error) {
    if (error instanceof ApiClientError) {
      formError.value =
        error.code === 'CONFLICT' ? $t('shell.customerSources.nameConflict') : error.message;
    } else {
      formError.value = $t('shell.customerSources.saveFailed');
    }
  } finally {
    saving.value = false;
  }
}

async function toggleActive(source: CustomerSource) {
  loadFailed.value = '';
  try {
    await authStore.api.call('updateCustomerSource', {
      body: { isActive: !source.isActive },
      params: { sourceId: source.id },
    });
    message.success(
      source.isActive ? $t('shell.customerSources.disabled') : $t('shell.customerSources.enabled'),
    );
    await load();
  } catch (error) {
    loadFailed.value =
      error instanceof ApiClientError ? error.message : $t('shell.customerSources.actionFailed');
  }
}

async function remove(source: CustomerSource) {
  loadFailed.value = '';
  try {
    await authStore.api.call('deleteCustomerSource', { params: { sourceId: source.id } });
    message.success($t('shell.customerSources.deleted'));
    await load();
  } catch (error) {
    loadFailed.value =
      error instanceof ApiClientError ? error.message : $t('shell.customerSources.deleteFailed');
  }
}

onMounted(load);
</script>

<template>
  <div class="target-page customer-sources-page">
    <div class="ov-page-title">
      <span class="ov-page-title-icon"><i class="bi bi-diagram-3"></i></span>
      <div>
        <h5 class="mb-0">{{ $t('shell.menu.customerSources') }}</h5>
        <p class="mb-0">{{ $t('shell.customerSources.description') }}</p>
      </div>
    </div>

    <div v-if="!canRead" class="alert alert-warning" data-testid="customer-sources-no-permission">
      <i class="bi bi-shield-lock me-2"></i>{{ $t('shell.customerSources.forbidden') }}
    </div>

    <template v-else>
      <div class="card oms-filter-card mb-3">
        <div class="card-body py-2 px-3 d-flex flex-wrap align-items-center gap-2">
          <p class="text-muted tx-sm mb-0 me-auto">{{ $t('shell.customerSources.note') }}</p>
          <span class="text-muted tx-sm">{{
            $t('shell.customerSources.total', { total: sources.length })
          }}</span>
          <button v-if="canWrite" class="btn btn-sm btn-primary" type="button" @click="openCreate">
            <i class="bi bi-plus-lg me-1"></i>{{ $t('shell.customerSources.create') }}
          </button>
        </div>
      </div>
      <p v-if="loadFailed" class="text-danger small" role="alert">{{ loadFailed }}</p>

      <div class="card oms-list-card">
        <div class="table-responsive oms-table-scroll">
          <table class="table oms-data-table table-hover align-middle mb-0">
            <thead>
              <tr>
                <th>{{ $t('shell.customerSources.colName') }}</th>
                <th style="width: 160px">{{ $t('shell.customerSources.colParent') }}</th>
                <th class="text-end" style="width: 80px">
                  {{ $t('shell.customerSources.colSort') }}
                </th>
                <th style="width: 90px">{{ $t('shell.customerSources.colStatus') }}</th>
                <th style="width: 210px">{{ $t('shell.customerSources.colAction') }}</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="source in sources" :key="source.id">
                <td>{{ source.name }}</td>
                <td>{{ parentName(source.parentId) }}</td>
                <td class="text-end">{{ source.sortOrder }}</td>
                <td>
                  <span class="badge" :class="source.isActive ? 'bg-success' : 'bg-secondary'">
                    {{
                      source.isActive
                        ? $t('shell.customerSources.statusActive')
                        : $t('shell.customerSources.statusDisabled')
                    }}
                  </span>
                </td>
                <td>
                  <div v-if="canWrite" class="d-flex flex-wrap gap-1">
                    <button class="btn btn-sm btn-light" type="button" @click="openEdit(source)">
                      {{ $t('shell.customerSources.edit') }}
                    </button>
                    <button
                      class="btn btn-sm btn-light"
                      type="button"
                      @click="toggleActive(source)"
                    >
                      {{
                        source.isActive
                          ? $t('shell.customerSources.disable')
                          : $t('shell.customerSources.enable')
                      }}
                    </button>
                    <Popconfirm
                      :ok-text="$t('shell.customerSources.delete')"
                      :title="$t('shell.customerSources.deleteConfirm')"
                      @confirm="remove(source)"
                    >
                      <button class="btn btn-sm btn-outline-danger" type="button">
                        {{ $t('shell.customerSources.delete') }}
                      </button>
                    </Popconfirm>
                  </div>
                  <span v-else class="text-muted">{{ $t('shell.customerSources.readOnly') }}</span>
                </td>
              </tr>
              <tr v-if="sources.length === 0 && !loading">
                <td colspan="5" class="text-center text-muted py-4">
                  {{
                    canWrite
                      ? $t('shell.customerSources.emptyWritable')
                      : $t('shell.customerSources.empty')
                  }}
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>
    </template>

    <Modal
      v-model:open="modalOpen"
      :cancel-text="$t('shell.customerSources.cancel')"
      :closable="!saving"
      :confirm-loading="saving"
      :mask-closable="!saving"
      :ok-text="$t('shell.customerSources.save')"
      :title="
        editing ? $t('shell.customerSources.editTitle') : $t('shell.customerSources.createTitle')
      "
      @ok="submit"
    >
      <Alert
        v-if="formError"
        class="mb-4"
        :message="formError"
        role="alert"
        show-icon
        type="error"
      />
      <Form layout="vertical" :model="form">
        <FormItem html-for="source-name" :label="$t('shell.customerSources.formName')" required>
          <Input id="source-name" v-model:value="form.name" :maxlength="30" />
        </FormItem>
        <FormItem html-for="source-parent" :label="$t('shell.customerSources.formParent')">
          <Select
            id="source-parent"
            v-model:value="form.parentId"
            allow-clear
            :disabled="Boolean(editing)"
            :placeholder="$t('shell.customerSources.formParentPlaceholder')"
          >
            <SelectOption v-for="item in sources" :key="item.id" :value="item.id">
              {{ item.name }}
            </SelectOption>
          </Select>
          <span v-if="editing" class="text-xs text-muted-foreground">
            {{ $t('shell.customerSources.parentLockedHint') }}
          </span>
        </FormItem>
        <FormItem html-for="source-sort" :label="$t('shell.customerSources.formSort')">
          <InputNumber id="source-sort" v-model:value="form.sortOrder" :max="9999" :min="0" />
        </FormItem>
      </Form>
    </Modal>
  </div>
</template>
