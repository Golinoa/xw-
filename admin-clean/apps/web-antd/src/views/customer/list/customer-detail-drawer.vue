<script lang="ts" setup>
import type { CustomerDetail, CustomerTag } from '@erp/contracts';

import { computed, ref, watch } from 'vue';

import { Button, Drawer, Modal, Space, Spin } from 'ant-design-vue';

import { ApiClientError } from '#/lib/api-client';
import { displayText, formatDateTime } from '#/lib/format';
import { $t } from '#/locales';
import { useAuthStore } from '#/store';
import AttachmentPanel from '#/views/finance/attachment-panel.vue';

import { CUSTOMER_ID_TYPE_LABEL_KEYS } from '../display';
import { customerGenderLabel } from './customer-row-display';

/**
 * 详情抽屉。原值只由服务端按权限决定是否下发，前端不按角色自行拼接或推断。
 *
 * 「删除」按钮的文案必须说实话：B2 之后删除是**软删除**，数据进回收站、
 * 有 `customer.restore` 的同事可以还原。旧页面写「暂不支持自助恢复」是过期口径。
 */
const props = defineProps<{
  canWrite: boolean;
  customerId: null | string;
  open: boolean;
}>();

const emit = defineEmits<{
  deleted: [];
  edit: [customer: CustomerDetail];
  'update:open': [value: boolean];
}>();

const authStore = useAuthStore();
const detail = ref<CustomerDetail | null>(null);
const loading = ref(false);
const error = ref('');
const deleteOpen = ref(false);
const deleting = ref(false);
const deleteError = ref('');

let requestSeq = 0;

async function load(customerId: string) {
  const seq = ++requestSeq;
  loading.value = true;
  error.value = '';
  try {
    const result = await authStore.api.call('getCustomer', { params: { customerId } });
    // 快速切换客户时丢弃过期响应，避免详情串号。
    if (seq !== requestSeq) return;
    detail.value = result.customer;
  } catch (error_) {
    if (seq !== requestSeq) return;
    detail.value = null;
    error.value =
      error_ instanceof ApiClientError ? error_.message : $t('shell.customers.detailLoadFailed');
  } finally {
    if (seq === requestSeq) loading.value = false;
  }
}

watch(
  () => [props.open, props.customerId] as const,
  ([open, customerId]) => {
    if (!open) {
      requestSeq += 1;
      detail.value = null;
      error.value = '';
      deleteError.value = '';
      deleteOpen.value = false;
      loading.value = false;
      return;
    }
    if (customerId) void load(customerId);
  },
  { immediate: true },
);

/** 有原值就显示原值，否则退回掩码并标注「掩码」，绝不让掩码冒充原值。 */
function sensitiveText(original?: string, masked?: string): string {
  if (original) return original;
  if (masked) return `${masked}${$t('shell.customers.maskedSuffix')}`;
  return '—';
}

const phoneText = computed(() => {
  const customer = detail.value;
  return customer ? sensitiveText(customer.phone, customer.phoneMasked) : '—';
});

const emailText = computed(() => {
  const customer = detail.value;
  if (!customer) return '—';
  return sensitiveText(customer.email, customer.emailMasked);
});

const idNumberText = computed(() => {
  const customer = detail.value;
  return customer ? sensitiveText(customer.idNumber, customer.idNumberMasked) : '—';
});

const idTypeText = computed(() => {
  const value = detail.value?.idType;
  return value ? $t(CUSTOMER_ID_TYPE_LABEL_KEYS[value]) : '—';
});

const genderText = computed(() => customerGenderLabel(detail.value?.gender, $t));

const tags = computed<readonly CustomerTag[]>(() => detail.value?.tags ?? []);

function close() {
  emit('update:open', false);
}

function retry() {
  if (props.customerId) void load(props.customerId);
}

function startEdit() {
  if (!detail.value) return;
  emit('edit', detail.value);
}

async function confirmDelete() {
  if (!props.customerId || deleting.value) return;
  deleting.value = true;
  deleteError.value = '';
  try {
    await authStore.api.call('deleteCustomer', { params: { customerId: props.customerId } });
    deleteOpen.value = false;
    emit('deleted');
    emit('update:open', false);
  } catch (error_) {
    deleteError.value =
      error_ instanceof ApiClientError ? error_.message : $t('shell.customers.deleteFailed');
  } finally {
    deleting.value = false;
  }
}
</script>

<template>
  <Drawer :open="open" :title="$t('shell.customers.detailTitle')" :width="520" @close="close">
    <div
      v-if="loading"
      class="d-flex align-items-center justify-content-center gap-2 py-5 text-muted"
    >
      <Spin />
      <span class="small">{{ $t('shell.customers.detailLoading') }}</span>
    </div>

    <div v-else-if="error" class="alert alert-danger" role="alert">
      <div class="fw-semibold">{{ error }}</div>
      <div class="small mb-2">{{ $t('shell.customers.detailErrorHint') }}</div>
      <Button size="small" @click="retry">{{ $t('shell.customers.retry') }}</Button>
    </div>

    <template v-else-if="detail">
      <div class="oms-table-scroll">
        <table class="table table-sm table-bordered oms-detail-table mb-0">
          <tbody>
            <tr>
              <th class="oms-detail-label">{{ $t('shell.customers.labelName') }}</th>
              <td>{{ detail.name }}</td>
            </tr>
            <tr>
              <th class="oms-detail-label">{{ $t('shell.customers.labelPhone') }}</th>
              <td>{{ phoneText }}</td>
            </tr>
            <tr>
              <th class="oms-detail-label">{{ $t('shell.customers.labelEmail') }}</th>
              <td>{{ emailText }}</td>
            </tr>
            <tr>
              <th class="oms-detail-label">{{ $t('shell.customers.labelIdType') }}</th>
              <td>{{ idTypeText }}</td>
            </tr>
            <tr>
              <th class="oms-detail-label">{{ $t('shell.customers.labelIdNumber') }}</th>
              <td>{{ idNumberText }}</td>
            </tr>
            <tr>
              <th class="oms-detail-label">{{ $t('shell.customers.labelBirthday') }}</th>
              <td>{{ displayText(detail.birthday) }}</td>
            </tr>
            <tr>
              <th class="oms-detail-label">{{ $t('business-resources.customers.colGender') }}</th>
              <td>{{ genderText }}</td>
            </tr>
            <tr>
              <th class="oms-detail-label">{{ $t('shell.customers.labelSource') }}</th>
              <td>{{ displayText(detail.sourceName) }}</td>
            </tr>
            <tr>
              <th class="oms-detail-label">{{ $t('shell.customers.labelTags') }}</th>
              <td>
                <template v-if="tags.length > 0">
                  <span
                    v-for="tag in tags"
                    :key="tag.id"
                    class="badge me-1"
                    :style="{
                      backgroundColor: tag.color ? `${tag.color}1a` : '#eef2f7',
                      color: tag.color ?? '#4b5563',
                    }"
                  >
                    {{ tag.name }}
                  </span>
                </template>
                <span v-else class="text-muted">—</span>
              </td>
            </tr>
            <tr>
              <th class="oms-detail-label">{{ $t('shell.customers.labelRemark') }}</th>
              <td class="text-break" style="white-space: pre-wrap">
                {{ displayText(detail.remark) }}
              </td>
            </tr>
            <tr>
              <th class="oms-detail-label">{{ $t('shell.customers.labelCreatedAt') }}</th>
              <td>{{ formatDateTime(detail.createdAt) }}</td>
            </tr>
            <tr>
              <th class="oms-detail-label">{{ $t('shell.customers.labelUpdatedAt') }}</th>
              <td>{{ formatDateTime(detail.updatedAt) }}</td>
            </tr>
            <tr>
              <th class="oms-detail-label">{{ $t('shell.customers.labelVersion') }}</th>
              <td>{{ detail.version }}</td>
            </tr>
          </tbody>
        </table>
      </div>

      <!-- 客户附件：复用订单侧的附件面板，宿主类型换成本域。 -->
      <div class="mt-4">
        <h6 class="mb-2">{{ $t('business-resources.customers.attachmentsTitle') }}</h6>
        <AttachmentPanel
          :can-write="canWrite"
          :entity-id="customerId"
          entity-type="customer"
        />
      </div>

      <div v-if="canWrite && deleteError" class="alert alert-danger mt-3" role="alert">
        {{ deleteError }}
      </div>
    </template>

    <template #extra>
      <Space v-if="detail && canWrite">
        <Button @click="startEdit">{{ $t('shell.customers.edit') }}</Button>
        <Button danger @click="deleteOpen = true">{{ $t('shell.customers.delete') }}</Button>
      </Space>
    </template>
  </Drawer>

  <Modal
    :cancel-text="$t('shell.customers.cancel')"
    :closable="!deleting"
    :confirm-loading="deleting"
    :mask-closable="!deleting"
    :ok-button-props="{ danger: true }"
    :ok-text="$t('shell.customers.deleteConfirm')"
    :open="deleteOpen"
    :title="$t('shell.customers.deleteTitle')"
    @cancel="deleteOpen = false"
    @ok="confirmDelete"
  >
    <p>{{ $t('shell.customers.deleteBody', { name: detail?.name ?? '' }) }}</p>
    <p class="mb-0 small text-muted">{{ $t('shell.customers.deleteRecycleHint') }}</p>
  </Modal>
</template>

<style scoped>
/** 抽屉里的键值表：标签列窄、浅灰底，和订单详情抽屉保持同一套观感。 */
.oms-detail-label {
  width: 132px;
  color: #4b5563;
  font-weight: 500;
  background: #f8fafc;
}
</style>
