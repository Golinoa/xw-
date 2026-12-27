<script lang="ts" setup>
import type { Permission, ProductCategory } from '@erp/contracts';

import { computed, onMounted, reactive, ref } from 'vue';

import { authorizationForRole, PERMISSIONS } from '@erp/contracts';
import { Input, InputNumber, message, Modal, Popconfirm } from 'ant-design-vue';

import { ApiClientError } from '#/lib/api-client';
import { $t } from '#/locales';
import { useAuthStore } from '#/store';

defineOptions({ name: 'ProductCategories' });

/**
 * 产品类别（客户确认稿 §一（七）其他分类）。
 *
 * 「团号里用到的类别放进其他分类统一维护；类别代码按两位编号（示例 01）；
 * 类别代码可以修改；旧类别停用后，历史团号里的旧类别继续单独用一种颜色显示。」
 *
 * 代码进团号（如 1207-GB01-1 的 01 段），所以：代码生成后不可改——
 * 要换代码只能停用旧类别 + 新建（客户「旧类别停用后继续显示」与「代码可改」
 * 互斥，历史优先）。
 */
const authStore = useAuthStore();

const items = ref<ProductCategory[]>([]);
const loading = ref(true);
const loadFailed = ref('');
const modalOpen = ref(false);
const saving = ref(false);
const formError = ref('');
const editing = ref<null | ProductCategory>(null);

const form = reactive({
  code: '',
  isActive: true,
  name: '',
  sortOrder: 0,
});

const permissions = computed<readonly Permission[]>(() => {
  const role = authStore.currentOrganization?.role;
  return role ? authorizationForRole(role).permissions : [];
});
const canRead = computed(() => permissions.value.includes(PERMISSIONS.ROUTE_READ));
const canWrite = computed(() => permissions.value.includes(PERMISSIONS.ROUTE_WRITE));

const ordered = computed(() =>
  items.value.toSorted(
    (left, right) => left.sortOrder - right.sortOrder || left.code.localeCompare(right.code)
  )
);

const modalTitle = computed(() =>
  editing.value
    ? $t('business-resources.productCategories.editTitle')
    : $t('business-resources.productCategories.createTitle')
);

async function load() {
  loading.value = true;
  loadFailed.value = '';
  try {
    // includeInactive=true：管理页要看到停用项才能重新启用。
    const result = await authStore.api.call('listProductCategories', {
      body: { includeInactive: 'true' },
    });
    items.value = result.items;
  } catch (error) {
    loadFailed.value =
      error instanceof ApiClientError
        ? error.message
        : $t('business-resources.productCategories.loadFailed');
    items.value = [];
  } finally {
    loading.value = false;
  }
}

function openCreate() {
  editing.value = null;
  formError.value = '';
  form.code = '';
  form.name = '';
  form.sortOrder = items.value.length + 1;
  form.isActive = true;
  modalOpen.value = true;
}

function openEdit(item: ProductCategory) {
  editing.value = item;
  formError.value = '';
  form.code = item.code;
  form.name = item.name;
  form.sortOrder = item.sortOrder;
  form.isActive = item.isActive;
  modalOpen.value = true;
}

async function save() {
  if (saving.value) return;
  const name = form.name.trim();
  const code = form.code.trim();
  if (!editing.value && !/^[0-9]{2}$/.test(code)) {
    formError.value = $t('business-resources.productCategories.codeRule');
    return;
  }
  if (!name) {
    formError.value = $t('business-resources.productCategories.nameRequired');
    return;
  }
  saving.value = true;
  formError.value = '';
  try {
    if (editing.value) {
      // 代码不可改：契约的 update 形状里没有 code 字段。
      await authStore.api.call('updateProductCategory', {
        params: { categoryId: editing.value.id },
        body: { name, sortOrder: form.sortOrder, isActive: form.isActive },
      });
      message.success($t('business-resources.productCategories.updated'));
    } else {
      await authStore.api.call('createProductCategory', {
        body: { code, name, sortOrder: form.sortOrder, isActive: form.isActive },
      });
      message.success($t('business-resources.productCategories.created'));
    }
    modalOpen.value = false;
    await load();
  } catch (error) {
    if (error instanceof ApiClientError) {
      formError.value =
        error.code === 'CONFLICT'
          ? $t('business-resources.productCategories.codeConflict')
          : error.message;
    } else {
      formError.value = $t('business-resources.productCategories.saveFailed');
    }
  } finally {
    saving.value = false;
  }
}

async function toggleActive(item: ProductCategory) {
  loadFailed.value = '';
  try {
    await authStore.api.call('updateProductCategory', {
      params: { categoryId: item.id },
      body: { isActive: !item.isActive },
    });
    await load();
  } catch (error) {
    loadFailed.value =
      error instanceof ApiClientError
        ? error.message
        : $t('business-resources.productCategories.toggleFailed');
  }
}

async function remove(item: ProductCategory) {
  loadFailed.value = '';
  try {
    await authStore.api.call('deleteProductCategory', { params: { categoryId: item.id } });
    message.success($t('business-resources.productCategories.deleted'));
    await load();
  } catch (error) {
    // 被团号引用时服务端会拒删（409），把原文案给用户。
    loadFailed.value =
      error instanceof ApiClientError
        ? error.message
        : $t('business-resources.productCategories.deleteFailed');
  }
}

onMounted(load);
</script>
<template>
  <div class="target-page product-categories-page">
    <div class="ov-page-title">
      <span class="ov-page-title-icon"><i class="bi bi-tags"></i></span>
      <div>
        <h5>{{ $t('business-resources.productCategories.title') }}</h5>
        <p>{{ $t('business-resources.productCategories.description') }}</p>
      </div>
    </div>

    <div v-if="!canRead" class="alert alert-warning" data-testid="product-categories-no-permission">
      <i class="bi bi-shield-lock me-2"></i
      >{{ $t('business-resources.productCategories.forbidden') }}
    </div>

    <template v-else>
      <div class="d-flex flex-wrap align-items-center gap-2 mb-3">
        <span class="text-muted tx-sm">
          {{ $t('business-resources.productCategories.total', { total: items.length }) }}
        </span>
        <button
          v-if="canWrite"
          class="btn btn-sm btn-primary ms-auto"
          type="button"
          @click="openCreate"
        >
          <i class="bi bi-plus-lg me-1"></i>{{ $t('business-resources.productCategories.add') }}
        </button>
      </div>

      <div v-if="loadFailed" class="alert alert-danger" role="alert">
        {{ loadFailed }}
        <button class="btn btn-sm btn-light mt-2" type="button" @click="load">
          {{ $t('business-resources.productCategories.retry') }}
        </button>
      </div>

      <div class="card oms-list-card">
        <div class="table-responsive oms-table-scroll">
          <table class="table oms-data-table table-hover align-middle mb-0">
            <thead>
              <tr>
                <th style="width: 100px">
                  {{ $t('business-resources.productCategories.colCode') }}
                </th>
                <th>{{ $t('business-resources.productCategories.colName') }}</th>
                <th class="text-end" style="width: 100px">
                  {{ $t('business-resources.productCategories.colSort') }}
                </th>
                <th style="width: 100px">
                  {{ $t('business-resources.productCategories.colStatus') }}
                </th>
                <th style="width: 220px">
                  {{ $t('business-resources.productCategories.colAction') }}
                </th>
              </tr>
            </thead>
            <tbody>
              <tr v-if="loading">
                <td class="py-4 text-center" colspan="5">{{ $t('common.loading') }}</td>
              </tr>
              <tr v-else-if="ordered.length === 0">
                <td class="py-4 text-center text-muted" colspan="5">
                  {{ $t('business-resources.productCategories.empty') }}
                </td>
              </tr>
              <tr
                v-for="item in ordered"
                v-else
                :key="item.id"
                :data-testid="`category-${item.id}`"
              >
                <td>
                  <span class="badge bg-light text-dark">{{ item.code }}</span>
                </td>
                <td>{{ item.name }}</td>
                <td class="text-end">{{ item.sortOrder }}</td>
                <td>
                  <span :class="item.isActive ? 'badge bg-success' : 'badge bg-secondary'">
                    {{
                      item.isActive
                        ? $t('business-resources.productCategories.active')
                        : $t('business-resources.productCategories.inactive')
                    }}
                  </span>
                </td>
                <td>
                  <div v-if="canWrite" class="d-flex flex-wrap gap-1">
                    <button class="btn btn-sm btn-light" type="button" @click="openEdit(item)">
                      {{ $t('business-resources.productCategories.edit') }}
                    </button>
                    <button class="btn btn-sm btn-light" type="button" @click="toggleActive(item)">
                      {{
                        item.isActive
                          ? $t('business-resources.productCategories.disable')
                          : $t('business-resources.productCategories.enable')
                      }}
                    </button>
                    <Popconfirm
                      :cancel-text="$t('common.cancel')"
                      :ok-text="$t('business-resources.productCategories.confirmDelete')"
                      :title="$t('business-resources.productCategories.deleteConfirm')"
                      @confirm="remove(item)"
                    >
                      <button class="btn btn-sm btn-outline-danger" type="button">
                        {{ $t('business-resources.productCategories.remove') }}
                      </button>
                    </Popconfirm>
                  </div>
                  <span v-else class="text-muted">—</span>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>
    </template>

    <Modal
      v-model:open="modalOpen"
      :confirm-loading="saving"
      :ok-text="$t('common.save')"
      :title="modalTitle"
      @cancel="modalOpen = false"
      @ok="save"
    >
      <div v-if="formError" class="alert alert-danger" role="alert">{{ formError }}</div>
      <div class="mb-3">
        <label class="form-label" for="category-code">
          {{ $t('business-resources.productCategories.colCode') }}
        </label>
        <Input
          id="category-code"
          v-model:value="form.code"
          :disabled="Boolean(editing)"
          :maxlength="2"
          :placeholder="$t('business-resources.productCategories.codePlaceholder')"
        />
        <div v-if="editing" class="form-text">
          {{ $t('business-resources.productCategories.codeImmutable') }}
        </div>
      </div>
      <div class="mb-3">
        <label class="form-label" for="category-name">
          {{ $t('business-resources.productCategories.colName') }}
        </label>
        <Input
          id="category-name"
          v-model:value="form.name"
          :maxlength="40"
          :placeholder="$t('business-resources.productCategories.namePlaceholder')"
        />
      </div>
      <div class="mb-3">
        <label class="form-label" for="category-sort">
          {{ $t('business-resources.productCategories.colSort') }}
        </label>
        <InputNumber id="category-sort" v-model:value="form.sortOrder" :min="0" :max="100000" />
      </div>
    </Modal>
  </div>
</template>
