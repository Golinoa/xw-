<script lang="ts" setup>
import type { OrderAction, OrderDetail, OrderFinanceSummary, OrderPayable } from '@erp/contracts';

import type { ApplicationTarget } from '../../finance/finance-application-form-modal.vue';

import { computed, ref, watch } from 'vue';

import { Button, Drawer, Form, FormItem, Modal, Skeleton, Space, Textarea } from 'ant-design-vue';

import { ApiClientError } from '#/lib/api-client';
import { formatDateTime, formatMoney, formatRatio } from '#/lib/format';
import { $t } from '#/locales';
import { useAuthStore } from '#/store';

import AttachmentPanel from '../../finance/attachment-panel.vue';
import FinanceApplicationFormModal from '../../finance/finance-application-form-modal.vue';
import {
  availableOrderActions,
  isEditable,
  ORDER_ACTION_EFFECT_KEYS,
  ORDER_ACTION_LABEL_KEYS,
  ORDER_STATUS_LABEL_KEYS,
  ORDER_TYPE_LABEL_KEYS,
  requiresReason,
} from './order-display';
import OrderItinerarySection from './order-itinerary-section.vue';
import OrderOwnershipModal from './order-ownership-modal.vue';
import ResourceArrangementModal from './resource-arrangement-modal.vue';
import TouristRosterSection from './tourist-roster-section.vue';

const props = defineProps<{
  /** 发起收付款申请需要 finance.write，与订单编辑是两回事。 */
  canApply: boolean;
  /** 仅控制操作入口；服务端独立校验 order.write。 */
  canWrite: boolean;
  open: boolean;
  orderId: null | string;
  /** 保存/状态迁移响应里的服务端订单：先展示，再后台回读最新版本。 */
  seed: null | OrderDetail;
}>();

const emit = defineEmits<{
  changed: [order: OrderDetail];
  edit: [order: OrderDetail];
  'update:open': [value: boolean];
}>();

const authStore = useAuthStore();
const ownershipOpen = ref(false);
const arrangementOpen = ref(false);
const arrangementPayable = ref<null | OrderPayable>(null);
const detail = ref<null | OrderDetail>(null);
/** 财务摘要由服务端算，前端只展示，不自己再除一遍。 */
const finance = ref<null | OrderFinanceSummary>(null);
const loading = ref(false);
const error = ref('');

const pendingAction = ref<null | OrderAction>(null);
const reason = ref('');
const transitionError = ref('');
const transitioning = ref(false);

let requestSeq = 0;

/** 财务摘要单独取，失败静默降级为「不显示」：用户至少要能看到订单主体。 */
async function loadFinance(orderId: string, seq: number) {
  try {
    const result = await authStore.api.call('getOrderFinance', { params: { orderId } });
    if (seq !== requestSeq) return;
    finance.value = result.finance;
  } catch {
    if (seq === requestSeq) finance.value = null;
  }
}

async function load(orderId: string) {
  const seq = ++requestSeq;
  loading.value = detail.value === null;
  error.value = '';
  try {
    const result = await authStore.api.call('getOrder', { params: { orderId } });
    if (seq !== requestSeq) return;
    detail.value = result.order;
    finance.value = null;
    void loadFinance(orderId, seq);
  } catch (error_) {
    if (seq !== requestSeq) return;
    const text =
      error_ instanceof ApiClientError ? error_.message : $t('shell.orders.detailLoadFailed');
    if (detail.value) {
      // 已有内容时只是刷新失败，不把整页变成错误态。
      return;
    }
    error.value = text;
  } finally {
    if (seq === requestSeq) loading.value = false;
  }
}

watch(
  () => [props.open, props.orderId] as const,
  ([open, orderId]) => {
    if (!open) {
      detail.value = null;
      finance.value = null;
      error.value = '';
      pendingAction.value = null;
      transitionError.value = '';
      reason.value = '';
      return;
    }
    if (!orderId) return;
    const seed = props.seed;
    detail.value = seed && seed.id === orderId ? seed : null;
    if (detail.value) loading.value = false;
    void load(orderId);
  },
  { immediate: true },
);

const actions = computed<readonly OrderAction[]>(() =>
  detail.value ? availableOrderActions(detail.value.status) : [],
);
const editable = computed(() => (detail.value ? isEditable(detail.value.status) : false));

/** 已取消不再产生资金流动；已锁团仍可收款（尾款出团后结是常态），锁团约束的是改价。 */
const canApplyHere = computed(() => props.canApply && detail.value?.status !== 'cancelled');

const applicationTarget = ref<ApplicationTarget | null>(null);
const applicationOpen = ref(false);

function startArrangement(record: OrderPayable) {
  arrangementPayable.value = record;
  arrangementOpen.value = true;
}

function startApplication(
  kind: 'payment' | 'receipt',
  line: { availableAmount: number; id: string; name: string },
) {
  const order = detail.value;
  if (!order) return;
  applicationTarget.value = {
    availableAmount: line.availableAmount,
    kind,
    lineId: line.id,
    lineName: line.name,
    orderId: order.id,
    orderNumber: order.orderNumber,
  };
  applicationOpen.value = true;
}

/** 申请后在途金额变了，回读订单与摘要；只改本地数字会让上限停在旧值。 */
async function onApplicationCreated() {
  if (props.orderId) await load(props.orderId);
}

function close() {
  emit('update:open', false);
}

function retry() {
  if (props.orderId) void load(props.orderId);
}

function startEdit() {
  if (detail.value) emit('edit', detail.value);
}

function startAction(action: OrderAction) {
  pendingAction.value = action;
  reason.value = '';
  transitionError.value = '';
}

function closeAction() {
  if (transitioning.value) return;
  pendingAction.value = null;
}

async function confirmAction() {
  const action = pendingAction.value;
  const order = detail.value;
  if (!action || !order || transitioning.value) return;

  const trimmed = reason.value.trim();
  if (requiresReason(action) && !trimmed) {
    transitionError.value = $t('shell.orders.reasonRequired');
    return;
  }

  transitioning.value = true;
  transitionError.value = '';
  try {
    const result = await authStore.api.call('transitionOrder', {
      body: { action, version: order.version, ...(trimmed ? { reason: trimmed } : {}) },
      params: { orderId: order.id },
    });
    detail.value = result.order;
    pendingAction.value = null;
    emit('changed', result.order);
  } catch (error_) {
    if (
      error_ instanceof ApiClientError &&
      (error_.code === 'ORDER_STATE_CONFLICT' || error_.code === 'CONFLICT')
    ) {
      // 状态被别人改过：回读最新版本，避免继续展示可点但必然失败的按钮。
      pendingAction.value = null;
      if (props.orderId) await load(props.orderId);
      return;
    }
    transitionError.value =
      error_ instanceof ApiClientError ? error_.message : $t('shell.orders.actionFailed');
  } finally {
    transitioning.value = false;
  }
}

function actionLabel(action: OrderAction): string {
  return $t(ORDER_ACTION_LABEL_KEYS[action]);
}

/** 状态徽标走 OMS 的 .badge-status 色板，机器值直接当 class 后缀。 */
function statusBadgeClass(status: string): string {
  return `badge badge-status badge-${status}`;
}
</script>

<template>
  <Drawer :open="open" :title="$t('shell.orders.detailTitle')" :width="760" @close="close">
    <template #extra>
      <Space v-if="detail && canWrite" wrap>
        <Button :disabled="!editable" @click="startEdit">{{ $t('shell.orders.edit') }}</Button>
        <Button @click="ownershipOpen = true">{{ $t('shell.orders.assignTitle') }}</Button>
        <Button
          v-for="action in actions"
          :key="action"
          :danger="action === 'cancel'"
          :type="action === 'confirm' ? 'primary' : 'default'"
          @click="startAction(action)"
        >
          {{ actionLabel(action) }}
        </Button>
      </Space>
    </template>

    <div v-if="loading" class="py-5 text-center text-muted" role="status">
      {{ $t('shell.orders.detailLoading') }}
    </div>
    <div v-else-if="error" class="alert alert-danger" role="alert">
      <div class="fw-semibold">{{ error }}</div>
      <div class="small">{{ $t('shell.orders.detailErrorHint') }}</div>
      <button class="btn btn-sm btn-outline-secondary mt-2" type="button" @click="retry">
        {{ $t('shell.common.retry') }}
      </button>
    </div>
    <template v-else-if="detail">
      <div v-if="canWrite && !editable" class="alert alert-info" role="status">
        <div class="fw-semibold">{{ $t('shell.orders.notEditable') }}</div>
        <div class="small">
          {{
            detail.status === 'completed'
              ? $t('shell.orders.lockedHint')
              : $t('shell.orders.cancelledHint')
          }}
        </div>
      </div>

      <div class="oms-table-scroll">
        <table class="table table-sm table-bordered oms-detail-table mb-0">
          <tbody>
            <tr>
              <th class="oms-detail-label">{{ $t('shell.orders.colOrderNumber') }}</th>
              <td>{{ detail.orderNumber }}</td>
              <th class="oms-detail-label">{{ $t('shell.orders.colStatus') }}</th>
              <td>
                <span :class="statusBadgeClass(detail.status)">
                  {{ $t(ORDER_STATUS_LABEL_KEYS[detail.status]) }}
                </span>
              </td>
            </tr>
            <tr>
              <th class="oms-detail-label">{{ $t('shell.orders.colType') }}</th>
              <td>{{ $t(ORDER_TYPE_LABEL_KEYS[detail.orderType]) }}</td>
              <th class="oms-detail-label">{{ $t('shell.orders.colCustomer') }}</th>
              <td>{{ detail.customerName }}</td>
            </tr>
            <tr>
              <th class="oms-detail-label">{{ $t('shell.orders.colRoute') }}</th>
              <td>{{ detail.routeName ?? '—' }}</td>
              <th class="oms-detail-label">{{ $t('shell.orders.colDates') }}</th>
              <td>{{ detail.departureDate ?? '—' }} → {{ detail.returnDate ?? '—' }}</td>
            </tr>
            <tr>
              <th class="oms-detail-label">{{ $t('shell.orders.colPeople') }}</th>
              <td>{{ detail.adultCount }} / {{ detail.childCount }} / {{ detail.personCount }}</td>
              <th class="oms-detail-label">{{ $t('shell.orders.colReceivableTotal') }}</th>
              <td>{{ formatMoney(detail.receivableTotal) }}</td>
            </tr>
            <tr>
              <th class="oms-detail-label">{{ $t('shell.orders.colPayableTotal') }}</th>
              <td>{{ formatMoney(detail.payableTotal) }}</td>
              <th class="oms-detail-label">{{ $t('shell.orders.colProfit') }}</th>
              <td :class="detail.profit < 0 ? 'text-danger' : 'text-success'">
                {{ formatMoney(detail.profit) }}
              </td>
            </tr>
            <tr>
              <th class="oms-detail-label">{{ $t('shell.orders.colCreatedAt') }}</th>
              <td>{{ formatDateTime(detail.createdAt) }}</td>
              <th class="oms-detail-label">{{ $t('shell.orders.colUpdatedAt') }}</th>
              <td>{{ formatDateTime(detail.updatedAt) }}</td>
            </tr>
            <tr>
              <th class="oms-detail-label">{{ $t('shell.orders.colRemark') }}</th>
              <td colspan="3" class="text-break" style="white-space: pre-wrap">
                {{ detail.remark ?? '—' }}
              </td>
            </tr>
            <tr>
              <th class="oms-detail-label">{{ $t('shell.orders.colStatusReason') }}</th>
              <td colspan="3">{{ detail.statusReason ?? '—' }}</td>
            </tr>
            <tr>
              <th class="oms-detail-label">{{ $t('shell.orders.colVersion') }}</th>
              <td colspan="3">{{ detail.version }}</td>
            </tr>
          </tbody>
        </table>
      </div>

      <h4 class="oms-section-title">{{ $t('shell.orders.financeSection') }}</h4>
      <div v-if="finance" class="oms-table-scroll">
        <table class="table table-sm table-bordered oms-detail-table mb-0">
          <tbody>
            <tr>
              <th class="oms-detail-label">{{ $t('shell.orders.finReceivedUncollected') }}</th>
              <td>
                {{ formatMoney(finance.confirmedReceivable) }} /
                {{ formatMoney(finance.uncollectedAmount) }}
              </td>
              <th class="oms-detail-label">{{ $t('shell.orders.finPaidUnpaid') }}</th>
              <td>
                {{ formatMoney(finance.confirmedPayable) }} /
                {{ formatMoney(finance.unpaidAmount) }}
              </td>
            </tr>
            <tr>
              <th class="oms-detail-label">{{ $t('shell.orders.finCollectionProgress') }}</th>
              <td>{{ formatRatio(finance.collectionProgress) }}</td>
              <th class="oms-detail-label">{{ $t('shell.orders.finPaymentProgress') }}</th>
              <td>{{ formatRatio(finance.paymentProgress) }}</td>
            </tr>
            <tr>
              <th class="oms-detail-label">{{ $t('shell.orders.finPendingReceivable') }}</th>
              <td>{{ formatMoney(finance.pendingReceivable) }}</td>
              <th class="oms-detail-label">{{ $t('shell.orders.finPendingPayable') }}</th>
              <td>{{ formatMoney(finance.pendingPayable) }}</td>
            </tr>
            <tr>
              <th class="oms-detail-label">{{ $t('shell.orders.finApplicableReceivable') }}</th>
              <td>{{ formatMoney(finance.applicableReceivable) }}</td>
              <th class="oms-detail-label">{{ $t('shell.orders.finApplicablePayable') }}</th>
              <td>{{ formatMoney(finance.applicablePayable) }}</td>
            </tr>
            <tr>
              <th class="oms-detail-label">{{ $t('shell.orders.finGrossMargin') }}</th>
              <td :class="(finance.grossMargin ?? 0) < 0 ? 'text-danger' : 'text-success'">
                {{ formatRatio(finance.grossMargin) }}
              </td>
              <th class="oms-detail-label">{{ $t('shell.orders.finRevenuePerPerson') }}</th>
              <td>{{ formatMoney(finance.revenuePerPerson) }}</td>
            </tr>
            <tr>
              <th class="oms-detail-label">{{ $t('shell.orders.finNetCashflow') }}</th>
              <td :class="finance.netCashflow < 0 ? 'text-danger' : 'text-success'">
                {{ formatMoney(finance.netCashflow) }}
              </td>
              <th class="oms-detail-label">{{ $t('shell.orders.finPersonCount') }}</th>
              <td>{{ finance.personCount }}</td>
            </tr>
          </tbody>
        </table>
      </div>
      <Skeleton v-else active :paragraph="{ rows: 2 }" />

      <h4 class="oms-section-title">{{ $t('shell.orders.receivablesSection') }}</h4>
      <div class="oms-table-scroll">
        <table class="table table-hover oms-data-table mb-0">
          <thead>
            <tr>
              <th>{{ $t('shell.orders.colName') }}</th>
              <th class="text-end" style="width: 130px">{{ $t('shell.orders.colAmount') }}</th>
              <th class="text-end" style="width: 130px">{{ $t('shell.orders.colConfirmed') }}</th>
              <th class="text-end" style="width: 130px">{{ $t('shell.orders.colPending') }}</th>
              <th class="text-end" style="width: 140px">{{ $t('shell.orders.colApplicable') }}</th>
              <th style="width: 110px">{{ $t('shell.orders.colAction') }}</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="line in detail.receivables" :key="line.id">
              <td>{{ line.name }}</td>
              <td class="text-end">{{ formatMoney(line.amount) }}</td>
              <td class="text-end">{{ formatMoney(line.confirmedAmount) }}</td>
              <td class="text-end">{{ formatMoney(line.pendingAmount) }}</td>
              <td class="text-end">{{ formatMoney(line.availableAmount) }}</td>
              <td>
                <button
                  v-if="canApplyHere && line.availableAmount > 0"
                  class="btn btn-link btn-sm p-0 text-decoration-none"
                  type="button"
                  @click="startApplication('receipt', line)"
                >
                  {{ $t('shell.orders.applyReceipt') }}
                </button>
                <span v-else class="small text-muted">
                  {{ line.availableAmount > 0 ? '—' : $t('shell.orders.fullAmount') }}
                </span>
              </td>
            </tr>
            <tr v-if="detail.receivables.length === 0">
              <td class="py-3 text-center text-muted" colspan="6">
                {{ $t('shell.orders.noReceivables') }}
              </td>
            </tr>
          </tbody>
        </table>
      </div>

      <div class="mt-4">
        <h4 class="oms-section-title">{{ $t('shell.orders.invoicesSection') }}</h4>
        <AttachmentPanel :can-write="canApply" :entity-id="detail.id" entity-type="order_invoice" />
      </div>

      <h4 class="oms-section-title">{{ $t('shell.orders.payablesSection') }}</h4>
      <div class="oms-table-scroll">
        <table class="table table-hover oms-data-table mb-0">
          <thead>
            <tr>
              <th style="width: 160px">{{ $t('shell.orders.colSupplier') }}</th>
              <th>{{ $t('shell.orders.colName') }}</th>
              <th class="text-end" style="width: 140px">{{ $t('shell.orders.colAmount') }}</th>
              <th class="text-end" style="width: 140px">{{ $t('shell.orders.colApplicable') }}</th>
              <th style="width: 110px">{{ $t('shell.orders.colAction') }}</th>
              <th style="width: 130px">{{ $t('shell.orders.colArrangement') }}</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="line in detail.payables" :key="line.id">
              <td>{{ line.supplierName }}</td>
              <td>{{ line.name }}</td>
              <td class="text-end">{{ formatMoney(line.amount) }}</td>
              <td class="text-end">{{ formatMoney(line.availableAmount) }}</td>
              <td>
                <button
                  v-if="canApplyHere && line.availableAmount > 0"
                  class="btn btn-link btn-sm p-0 text-decoration-none"
                  type="button"
                  @click="startApplication('payment', line)"
                >
                  {{ $t('shell.orders.applyPayment') }}
                </button>
                <span v-else class="small text-muted">
                  {{ line.availableAmount > 0 ? '—' : $t('shell.orders.fullAmount') }}
                </span>
              </td>
              <td>
                <button
                  class="btn btn-link btn-sm p-0 text-decoration-none"
                  type="button"
                  @click="startArrangement(line as OrderPayable)"
                >
                  {{
                    line.arrangement
                      ? $t(
                          `shell.orders.arrange${line.arrangement.status.charAt(0).toUpperCase()}${line.arrangement.status.slice(1)}`,
                        )
                      : $t('shell.orders.editArrangement')
                  }}
                </button>
              </td>
            </tr>
            <tr v-if="detail.payables.length === 0">
              <td class="py-3 text-center text-muted" colspan="6">
                {{ $t('shell.orders.noPayables') }}
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      <p class="mt-2 small text-muted">{{ $t('shell.orders.availableNote') }}</p>

      <div class="mt-4">
        <OrderItinerarySection
          :can-write="canWrite"
          :order-id="detail.id"
          @changed="() => emit('changed', detail!)"
        />
      </div>

      <div class="mt-4">
        <TouristRosterSection
          :can-write="canWrite"
          :order-id="detail.id"
          @changed="() => emit('changed', detail!)"
        />
      </div>
    </template>
  </Drawer>

  <OrderOwnershipModal
    :open="ownershipOpen"
    :order="detail"
    @changed="emit('changed', $event)"
    @update:open="ownershipOpen = $event"
  />

  <ResourceArrangementModal
    :open="arrangementOpen"
    :order="detail"
    :payable="arrangementPayable"
    @changed="emit('changed', $event)"
    @update:open="arrangementOpen = $event"
  />

  <Modal
    :cancel-text="$t('shell.common.cancel')"
    :closable="!transitioning"
    :confirm-loading="transitioning"
    :mask-closable="!transitioning"
    :ok-button-props="{ danger: pendingAction === 'cancel' }"
    :ok-text="pendingAction ? actionLabel(pendingAction) : $t('shell.common.confirm')"
    :open="pendingAction !== null"
    :title="pendingAction ? actionLabel(pendingAction) : ''"
    @cancel="closeAction"
    @ok="confirmAction"
  >
    <template v-if="pendingAction">
      <p class="mb-3">{{ $t(ORDER_ACTION_EFFECT_KEYS[pendingAction]) }}</p>
      <Form layout="vertical">
        <FormItem
          :label="
            requiresReason(pendingAction)
              ? $t('shell.orders.reasonRequiredLabel')
              : $t('shell.orders.reasonOptionalLabel')
          "
          :required="requiresReason(pendingAction)"
        >
          <Textarea
            v-model:value="reason"
            :maxlength="500"
            :placeholder="
              requiresReason(pendingAction)
                ? $t('shell.orders.reasonPlaceholder')
                : $t('shell.orders.reasonOptionalPlaceholder')
            "
            :rows="3"
            show-count
          />
        </FormItem>
      </Form>
      <div v-if="transitionError" class="alert alert-danger mb-0" role="alert">
        {{ transitionError }}
      </div>
    </template>
  </Modal>

  <FinanceApplicationFormModal
    v-model:open="applicationOpen"
    :target="applicationTarget"
    @created="onApplicationCreated"
  />
</template>

<style scoped>
/** 详情抽屉里的小标题：与业务页 .ov-page-title 的下级标题同一套节奏。 */
.oms-section-title {
  margin: 22px 0 10px;
  color: #1f2937;
  font-size: 14px;
  font-weight: 600;
  line-height: 1.5;
}

/** 键值表头列：固定浅灰底，宽度收窄，避免长文案把值列挤没。 */
.oms-detail-label {
  width: 132px;
  color: #4b5563;
  font-weight: 500;
  background: #f8fafc;
}
</style>
