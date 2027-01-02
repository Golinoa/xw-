<script lang="ts" setup>
import type {
  OrderAction,
  OrderDetail,
  OrderFinanceSummary,
  OrderModifyRequest,
  OrderPayable,
  OrderReceivable,
} from '@erp/contracts';

import type { ApplicationTarget } from '../../finance/finance-application-form-modal.vue';

import { computed, ref, watch } from 'vue';

import { Button, Drawer, Form, FormItem, Modal, Space, Textarea } from 'ant-design-vue';
import { message } from 'ant-design-vue';

import { ApiClientError } from '#/lib/api-client';
import { formatDateTime, formatMoney, formatRatio } from '#/lib/format';
import { $t } from '#/locales';
import { useAuthStore } from '#/store';

import AttachmentPanel from '../../finance/attachment-panel.vue';
import FinanceApplicationFormModal from '../../finance/finance-application-form-modal.vue';
import ShareLinkModal from '../share/share-link-modal.vue';
import { fetchAllPagesDetailed, lookupTruncatedMessageKey, partialItemsOf } from './lookup-options';
import {
  availableOrderActions,
  isEditable,
  ORDER_ACTION_EFFECT_KEYS,
  ORDER_ACTION_LABEL_KEYS,
  ORDER_LOG_EMPTY_KEY,
  ORDER_STATUS_LABEL_KEYS,
  ORDER_TYPE_LABEL_KEYS,
  orderLogActionLabel,
  orderTransitionErrorText,
  requiresReason,
} from './order-display';
import OrderItinerarySection from './order-itinerary-section.vue';
import OrderOwnershipModal from './order-ownership-modal.vue';
import ResourceArrangementModal from './resource-arrangement-modal.vue';
import TouristRosterSection from './tourist-roster-section.vue';

const props = defineProps<{
  /** 发起收付款申请需要 finance.write，与订单编辑是两回事。 */
  canApply: boolean;
  /** 封团后修改申请的审批权（老板）：settings.manage。 */
  canApproveModify: boolean;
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
const shareOpen = ref(false);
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
/** 确认出团 / 锁团前先查行程是否就绪，缺了就在弹窗里提前给黄色提示。 */
const itineraryMissing = ref(false);

/**
 * 封团后修改申请（客户确认稿 订单管理）：「封团后如需修改，要先提交申请，
 * 老板同意后才能改。」
 *
 * 已封团（completed）的订单才显示「申请修改」；提交后由老板（settings.manage）
 * 审批。批准后放行**一次**修改（改完即 consumed）。
 */
const modifyRequests = ref<OrderModifyRequest[]>([]);
const modifyOpen = ref(false);
const modifyReason = ref('');
const modifySaving = ref(false);
const modifyError = ref('');

/**
 * 供应商结算方式补查的非阻塞提示：结算方式只是附加信息（用来区分月结/单团结算），
 * 拉不全时不阻塞订单主体，但要显式告诉用户「可能缺失」而不是默默当没有。
 */
const settlementLookupNotice = ref('');

/** 最近一条申请（按时间倒序的第一条）。 */
const latestModifyRequest = computed(() => modifyRequests.value[0] ?? null);

async function loadModifyRequests() {
  if (!detail.value) return;
  try {
    const result = await authStore.api.call('listOrderModifyRequests', {
      params: { orderId: detail.value.id },
      body: {},
    });
    modifyRequests.value = result.items;
  } catch {
    modifyRequests.value = [];
  }
}

function openModify() {
  modifyReason.value = '';
  modifyError.value = '';
  modifyOpen.value = true;
}

async function submitModify() {
  if (!detail.value || modifySaving.value) return;
  const text = modifyReason.value.trim();
  if (!text) {
    modifyError.value = $t('shell.orders.modifyReasonRequired');
    return;
  }
  modifySaving.value = true;
  modifyError.value = '';
  try {
    await authStore.api.call('createOrderModifyRequest', {
      params: { orderId: detail.value.id },
      body: { orderId: detail.value.id, reason: text },
    });
    modifyOpen.value = false;
    await loadModifyRequests();
  } catch (error_) {
    modifyError.value =
      error_ instanceof ApiClientError ? error_.message : $t('shell.orders.modifySubmitFailed');
  } finally {
    modifySaving.value = false;
  }
}

async function decideModify(decision: 'approve' | 'reject') {
  if (!detail.value || !latestModifyRequest.value) return;
  try {
    await authStore.api.call('decideOrderModifyRequest', {
      params: { orderId: detail.value.id, requestId: latestModifyRequest.value.id },
      body: { decision },
    });
    await loadModifyRequests();
  } catch (error_) {
    message.error(
      error_ instanceof ApiClientError ? error_.message : $t('shell.orders.modifyDecideFailed')
    );
  }
}

/** 供应商结算方式只用于应付明细的备注列（目标站写「(基础成本)非月结」），取自供应商列表。 */
const settlementById = ref<Record<string, 'monthly' | 'per_trip'>>({});

/**
 * 订单操作日志：目标站四表之一。
 *
 * 数据来自 `audit_events`，由后端在创建 / 改单 / 状态迁移 / 删除 / 恢复时写入
 * （`apps/api/src/modules/orders/order-audit.ts`）。查询按 `entityType='order'` +
 * `entityId` 在服务端收窄；客户端过滤会在组织日志超过一页时静默漏行。
 * 仍然不造假行：没有记录就显示空态，不用 updatedAt 之类的近似值冒充操作历史。
 */
const logs = ref<
  {
    action: string;
    actorName: string;
    createdAt: string;
    detail: string;
    id: string;
  }[]
>([]);
const logsLoading = ref(false);
const logsError = ref('');

const applyPickerKind = ref<'' | 'payment' | 'receipt'>('');
const applyPickerLines = ref<{ availableAmount: number; id: string; name: string }[]>([]);

let requestSeq = 0;

async function loadFinance(orderId: string, seq: number) {
  try {
    const result = await authStore.api.call('getOrderFinance', {
      params: { orderId },
    });
    if (seq !== requestSeq) return;
    finance.value = result.finance;
  } catch {
    if (seq === requestSeq) finance.value = null;
  }
}

function settlementMapOf(
  items: ReadonlyArray<{ id: string; settlement: 'monthly' | 'per_trip' }>,
  supplierIds: ReadonlySet<string>,
): Record<string, 'monthly' | 'per_trip'> {
  const map: Record<string, 'monthly' | 'per_trip'> = {};
  for (const supplier of items) {
    if (supplierIds.has(supplier.id)) map[supplier.id] = supplier.settlement;
  }
  return map;
}

async function loadSettlements(order: OrderDetail, seq: number) {
  const supplierIds = new Set(order.payables.map((line) => line.supplierId));
  settlementLookupNotice.value = '';
  if (supplierIds.size === 0) {
    settlementById.value = {};
    return;
  }
  try {
    // 单页 100 是契约上限；只取第一页会让第 101 家及以后供应商的结算方式查不到。
    // 这里按订单里已有的 supplierId 匹配，不能传 activeOnly：已停用/软删供应商的历史单据仍要显示结算方式。
    const result = await fetchAllPagesDetailed((page, pageSize) =>
      authStore.api.call('listSuppliers', {
        body: { page, pageSize },
      }),
    );
    if (seq !== requestSeq) return;
    settlementById.value = settlementMapOf(result.items, supplierIds);
    if (result.truncated) {
      // 这里只做结算方式匹配（订单里出现过的 supplierId），不渲染下拉列表；
      // 但截断/分页异常必须显式消费，不能默默丢弃：挂一条非阻塞提示，便于排查
      // 「某个供应商的结算方式不显示」是数据没取全而不是没配置。
      // 分页异常（duplicate_page/total_mismatch）用「分页异常」文案，超过上限（page_limit）用「选项过多」文案。
      settlementLookupNotice.value =
        result.reason === 'duplicate_page' || result.reason === 'total_mismatch'
          ? $t('business-orders.detail.settlementLookupIncomplete', {
              count: result.items.length,
            })
          : $t(lookupTruncatedMessageKey(result) ?? 'shell.common.lookupTruncated', {
              count: result.items.length,
            });
    }
  } catch (error_) {
    // 中途失败也保留已成功页里能匹配到的结算方式；这只是备注附加信息，不影响订单主体。
    if (seq !== requestSeq) return;
    const partial = partialItemsOf<{ id: string; settlement: 'monthly' | 'per_trip' }>(error_);
    settlementById.value = settlementMapOf(partial, supplierIds);
    settlementLookupNotice.value = $t('shell.common.lookupPartialFailed', {
      count: partial.length,
    });
  }
}

async function loadLogs(orderId: string, seq: number) {
  logsLoading.value = true;
  logsError.value = '';
  try {
    const result = await authStore.api.call('listAuditEvents', {
      body: {
        entityType: 'order',
        entityId: orderId,
        order: 'desc',
        page: 1,
        pageSize: 100,
        sort: 'createdAt',
      },
    });
    if (seq !== requestSeq) return;
    // 服务端已按 entityId 收窄，这里不再二次过滤：客户端 filter 只会把
    // 「后端漏写一条」变成「抽屉里少一行但看起来一切正常」。
    logs.value = result.items.map((event) => ({
      action: event.action,
      actorName: event.actorName,
      createdAt: event.createdAt,
      detail: event.summary,
      id: event.id,
    }));
  } catch (error_) {
    if (seq !== requestSeq) return;
    logs.value = [];
    logsError.value =
      error_ instanceof ApiClientError ? error_.message : $t('business-orders.detail.logsFailed');
  } finally {
    if (seq === requestSeq) logsLoading.value = false;
  }
}

async function load(orderId: string) {
  const seq = ++requestSeq;
  loading.value = detail.value === null;
  error.value = '';
  // 切换/重新加载时先清掉上一单的结算方式提示与映射，避免在新 getOrder 返回前短暂显示旧提示（M2）。
  settlementLookupNotice.value = '';
  settlementById.value = {};
  try {
    const result = await authStore.api.call('getOrder', {
      params: { orderId },
    });
    if (seq !== requestSeq) return;
    detail.value = result.order;
    finance.value = null;
    void loadFinance(orderId, seq);
    void loadSettlements(result.order, seq);
    void loadLogs(orderId, seq);
    // 封团后修改申请：只有封团（completed）的订单才有必要查。
    if (result.order.status === 'completed') {
      void loadModifyRequests();
    } else {
      modifyRequests.value = [];
    }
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
      logs.value = [];
      logsError.value = '';
      applyPickerKind.value = '';
      // 关闭时清掉上一单的结算方式提示与数据，避免重开另一单时短暂显示旧提示（M2）。
      settlementLookupNotice.value = '';
      settlementById.value = {};
      return;
    }
    if (!orderId) return;
    const seed = props.seed;
    detail.value = seed && seed.id === orderId ? seed : null;
    if (detail.value) loading.value = false;
    void load(orderId);
  },
  { immediate: true }
);

const actions = computed<readonly OrderAction[]>(() =>
  detail.value ? availableOrderActions(detail.value.status) : []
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
  line: { availableAmount: number; id: string; name: string }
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

/** 申请入口是订单级的（对齐目标站顶部按钮）；具体挂到哪一行由这里选。 */
function openApplyPicker(kind: 'payment' | 'receipt') {
  const order = detail.value;
  if (!order) return;
  const rows = (kind === 'receipt' ? order.receivables : order.payables).filter(
    (line) => line.availableAmount > 0
  );
  if (rows.length === 0) {
    applyPickerLines.value = [];
    applyPickerKind.value = '';
    message.warning(
      $t(
        kind === 'receipt'
          ? 'business-orders.detail.noApplicableReceivable'
          : 'business-orders.detail.noApplicablePayable'
      )
    );
    return;
  }
  if (rows.length === 1) {
    const only = rows[0]!;
    startApplication(kind, only);
    return;
  }
  applyPickerKind.value = kind;
  applyPickerLines.value = rows.map((line) => ({
    availableAmount: line.availableAmount,
    id: line.id,
    name: line.name,
  }));
}

function applyPickerTitle(): string {
  return applyPickerKind.value === 'receipt'
    ? $t('business-orders.detail.pickReceivable')
    : $t('business-orders.detail.pickPayable');
}

function pickApplyLine(line: { availableAmount: number; id: string; name: string }) {
  const kind = applyPickerKind.value;
  if (kind !== 'receipt' && kind !== 'payment') return;
  applyPickerKind.value = '';
  startApplication(kind, line);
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

async function checkItinerary(orderId: string, action: OrderAction) {
  try {
    const [itinerary, attachments] = await Promise.all([
      authStore.api.call('listOrderItinerary', { params: { orderId } }),
      authStore.api.call('listTenantAttachments', {
        body: { entityType: 'order_itinerary', entityId: orderId },
      }),
    ]);
    if (pendingAction.value !== action) return;
    const hasDay = itinerary.days.length > 0;
    const hasStored = attachments.items.some((item) => item.status === 'stored');
    itineraryMissing.value = !(hasDay && hasStored);
  } catch {
    // 预检只是提前提示；查不到就交给服务端在提交时判定。
    if (pendingAction.value !== action) return;
    itineraryMissing.value = false;
  }
}

function startAction(action: OrderAction) {
  pendingAction.value = action;
  reason.value = '';
  transitionError.value = '';
  itineraryMissing.value = false;
  if ((action === 'confirm' || action === 'lock') && detail.value) {
    void checkItinerary(detail.value.id, action);
  }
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
      body: {
        action,
        version: order.version,
        ...(trimmed ? { reason: trimmed } : {}),
      },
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
      error_ instanceof ApiClientError
        ? orderTransitionErrorText(error_, $t, action)
        : $t('shell.orders.actionFailed');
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

/* ---------------------------------------------------------------- 四表口径 */

const receivableTotal = computed(() =>
  (detail.value?.receivables ?? []).reduce((sum, line) => sum + line.amount, 0)
);
const payableTotal = computed(() =>
  (detail.value?.payables ?? []).reduce((sum, line) => sum + line.amount, 0)
);

/** 目标站「应收项目（¥7,500.00）」——标题里带合计，不另起一列。 */
const receivableTitle = computed(() =>
  $t('business-orders.detail.receivableTitle', {
    amount: formatMoney(receivableTotal.value),
  })
);
const payableTitle = computed(() =>
  $t('business-orders.detail.payableTitle', {
    amount: formatMoney(payableTotal.value),
  })
);

/** 费用类型只用于备注列；历史行可能为 null，明确显示「未分类」而不是猜一个类型。 */
const FEE_CATEGORY_KEYS: Record<string, string> = {
  other: 'shell.orders.feeCategoryOther',
  ticket: 'shell.orders.feeCategoryTicket',
  total: 'shell.orders.feeCategoryTotal',
  vehicle: 'shell.orders.feeCategoryVehicle',
};

function feeCategoryText(line: OrderReceivable): string {
  if (!line.feeCategory) return $t('business-orders.detail.uncategorized');
  const key = FEE_CATEGORY_KEYS[line.feeCategory];
  return key ? $t(key) : $t('business-orders.detail.uncategorized');
}

/** 应付备注照目标站写「供应商名(费用类型)结算方式」。 */
function payableRemark(line: OrderPayable): string {
  const settlement = settlementById.value[line.supplierId];
  let settlementText = '';
  if (settlement === 'monthly') {
    settlementText = $t('business-orders.detail.settlementMonthly');
  } else if (settlement === 'per_trip') {
    settlementText = $t('business-orders.detail.settlementPerTrip');
  }
  return `${line.supplierName}(${feeCategoryText(line)})${settlementText}`;
}

/**
 * 名单模板下载：目标站给的是一份 CSV 模板（/templates/tourist_import_template.csv）。
 * 这里用同一套列名就地生成——列名与导入向导读的列一一对应，不需要后端出文件。
 */
const TEMPLATE_COLUMNS = [
  '姓名',
  '证件类型',
  '证件号',
  '手机',
  '类型',
  '年龄',
  '性别',
  '备注',
] as const;

function downloadTemplate() {
  const csv = '\uFEFF' + TEMPLATE_COLUMNS.join(',') + '\r\n';
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = 'tourist_import_template.csv';
  link.click();
  URL.revokeObjectURL(url);
}

const financeRows = computed(() => {
  const value = finance.value;
  if (!value) return [];
  return [
    {
      label: $t('shell.orders.finReceivedUncollected'),
      value: `${formatMoney(value.confirmedReceivable)} / ${formatMoney(value.uncollectedAmount)}`,
    },
    {
      label: $t('shell.orders.finPaidUnpaid'),
      value: `${formatMoney(value.confirmedPayable)} / ${formatMoney(value.unpaidAmount)}`,
    },
    {
      label: $t('shell.orders.finCollectionProgress'),
      value: formatRatio(value.collectionProgress),
    },
    {
      label: $t('shell.orders.finPaymentProgress'),
      value: formatRatio(value.paymentProgress),
    },
    {
      label: $t('shell.orders.finApplicableReceivable'),
      value: formatMoney(value.applicableReceivable),
    },
    {
      label: $t('shell.orders.finApplicablePayable'),
      value: formatMoney(value.applicablePayable),
    },
    {
      label: $t('shell.orders.finGrossMargin'),
      value: formatRatio(value.grossMargin),
    },
    {
      label: $t('shell.orders.finNetCashflow'),
      value: formatMoney(value.netCashflow),
    },
  ];
});
</script>

<template>
  <Drawer
    :open="open"
    :title="$t('shell.orders.detailTitle')"
    :width="920"
    data-testid="order-detail-drawer"
    root-class-name="oms-order-detail-drawer"
    @close="close"
  >
    <template #extra>
      <Space v-if="detail" wrap>
        <Button
          v-if="canWrite && detail.status !== 'cancelled'"
          data-testid="detail-share-button"
          @click="shareOpen = true"
        >
          {{ $t('business-resources.share.orderTitle') }}
        </Button>
        <Button
          v-if="canWrite"
          :disabled="!editable"
          data-testid="detail-edit-button"
          @click="startEdit"
        >
          {{ $t('shell.orders.edit') }}
        </Button>
        <Button
          v-if="canApplyHere"
          data-testid="detail-apply-receipt"
          @click="openApplyPicker('receipt')"
        >
          {{ $t('shell.orders.applyReceipt') }}
        </Button>
        <Button
          v-if="canApplyHere"
          data-testid="detail-apply-payment"
          @click="openApplyPicker('payment')"
        >
          {{ $t('shell.orders.applyPayment') }}
        </Button>
        <!-- 封团后修改：先提交申请，老板同意后才能改。 -->
        <Button
          v-if="canWrite && detail.status === 'completed'"
          data-testid="detail-modify-request"
          @click="openModify"
        >
          {{ $t('shell.orders.modifyRequest') }}
        </Button>
        <template
          v-if="
            detail.status === 'completed' &&
            latestModifyRequest?.status === 'pending' &&
            canApproveModify
          "
        >
          <Button
            data-testid="detail-modify-approve"
            type="primary"
            @click="decideModify('approve')"
          >
            {{ $t('shell.orders.modifyApprove') }}
          </Button>
          <Button data-testid="detail-modify-reject" danger @click="decideModify('reject')">
            {{ $t('shell.orders.modifyReject') }}
          </Button>
        </template>
        <Button
          v-for="action in actions"
          :key="action"
          :danger="action === 'cancel'"
          :data-testid="`detail-action-${action}`"
          :type="action === 'confirm' ? 'primary' : 'default'"
          @click="startAction(action)"
        >
          {{ actionLabel(action) }}
        </Button>
        <Button v-if="canWrite" @click="ownershipOpen = true">
          {{ $t('shell.orders.assignTitle') }}
        </Button>
        <Button data-testid="detail-download-template" @click="downloadTemplate">
          {{ $t('business-orders.detail.downloadTemplate') }}
        </Button>
        <Button type="link" @click="close">
          {{ $t('business-orders.detail.backToList') }}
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

      <section data-testid="detail-basic-info">
        <h4 class="oms-section-title">
          {{ $t('business-orders.detail.basicTitle') }}
        </h4>
        <div class="oms-table-scroll">
          <table class="table table-sm table-bordered oms-detail-table mb-0">
            <tbody>
              <tr>
                <th class="oms-detail-label">
                  {{ $t('shell.orders.colOrderNumber') }}
                </th>
                <td>{{ detail.orderNumber }}</td>
                <th class="oms-detail-label">
                  {{ $t('shell.orders.colStatus') }}
                </th>
                <td>
                  <span :class="statusBadgeClass(detail.status)">
                    {{ $t(ORDER_STATUS_LABEL_KEYS[detail.status]) }}
                  </span>
                </td>
              </tr>
              <tr>
                <th class="oms-detail-label">
                  {{ $t('shell.orders.colType') }}
                </th>
                <td>{{ $t(ORDER_TYPE_LABEL_KEYS[detail.orderType]) }}</td>
                <th class="oms-detail-label">
                  {{ $t('shell.orders.colCustomer') }}
                </th>
                <td>{{ detail.customerName }}</td>
              </tr>
              <tr>
                <th class="oms-detail-label">
                  {{ $t('business-resources.guideFundRecords.formGuide') }}
                </th>
                <td colspan="3">
                  <span v-if="detail.guideName">{{ detail.guideName }}</span>
                  <span v-else class="text-muted">
                    {{ $t('business-resources.guideSchedule.guideUnassigned') }}
                  </span>
                </td>
              </tr>
              <tr>
                <th class="oms-detail-label">
                  {{ $t('shell.orders.colRoute') }}
                </th>
                <td>{{ detail.routeName ?? '—' }}</td>
                <th class="oms-detail-label">
                  {{ $t('shell.orders.colDates') }}
                </th>
                <td>
                  {{ detail.departureDate ?? '—' }} →
                  {{ detail.returnDate ?? '—' }}
                </td>
              </tr>
              <tr>
                <th class="oms-detail-label">
                  {{ $t('shell.orders.colPeople') }}
                </th>
                <td>
                  {{ detail.adultCount }} / {{ detail.childCount }} /
                  {{ detail.personCount }}
                </td>
                <th class="oms-detail-label">
                  {{ $t('shell.orders.colReceivableTotal') }}
                </th>
                <td>{{ formatMoney(detail.receivableTotal) }}</td>
              </tr>
              <tr>
                <th class="oms-detail-label">
                  {{ $t('shell.orders.colPayableTotal') }}
                </th>
                <td>{{ formatMoney(detail.payableTotal) }}</td>
                <th class="oms-detail-label">
                  {{ $t('shell.orders.colProfit') }}
                </th>
                <td :class="detail.profit < 0 ? 'text-danger' : 'text-success'">
                  {{ formatMoney(detail.profit) }}
                </td>
              </tr>
              <tr>
                <th class="oms-detail-label">
                  {{ $t('shell.orders.colCreatedAt') }}
                </th>
                <td>{{ formatDateTime(detail.createdAt) }}</td>
                <th class="oms-detail-label">
                  {{ $t('shell.orders.colUpdatedAt') }}
                </th>
                <td>{{ formatDateTime(detail.updatedAt) }}</td>
              </tr>
              <tr>
                <th class="oms-detail-label">
                  {{ $t('shell.orders.colStatusReason') }}
                </th>
                <td>{{ detail.statusReason ?? '—' }}</td>
                <th class="oms-detail-label">
                  {{ $t('shell.orders.colVersion') }}
                </th>
                <td>{{ detail.version }}</td>
              </tr>
              <tr>
                <th class="oms-detail-label">
                  {{ $t('shell.orders.colRemark') }}
                </th>
                <td colspan="3" class="text-break" style="white-space: pre-wrap">
                  {{ detail.remark ?? '—' }}
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>

      <section v-if="financeRows.length > 0" data-testid="detail-finance-strip">
        <h4 class="oms-section-title">
          {{ $t('shell.orders.financeSection') }}
        </h4>
        <dl class="oms-finance-strip">
          <div v-for="row in financeRows" :key="row.label" class="oms-finance-item">
            <dt>{{ row.label }}</dt>
            <dd>{{ row.value }}</dd>
          </div>
        </dl>
      </section>

      <section data-testid="detail-receivables">
        <h4 class="oms-section-title">{{ receivableTitle }}</h4>
        <div class="oms-table-scroll">
          <table class="table table-hover oms-data-table mb-0">
            <thead>
              <tr>
                <th style="width: 52px">
                  {{ $t('business-orders.detail.colIndex') }}
                </th>
                <th>{{ $t('business-orders.detail.colReceivableItem') }}</th>
                <th class="text-end" style="width: 140px">
                  {{ $t('shell.orders.colAmount') }}
                </th>
                <th>{{ $t('shell.orders.colRemark') }}</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="(line, index) in detail.receivables" :key="line.id">
                <td>{{ index + 1 }}</td>
                <td>{{ line.name }}</td>
                <td class="text-end">{{ formatMoney(line.amount) }}</td>
                <td class="text-muted">{{ feeCategoryText(line) }}</td>
              </tr>
              <tr v-if="detail.receivables.length === 0">
                <td class="py-3 text-center text-muted" colspan="4">
                  {{ $t('shell.orders.noReceivables') }}
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>

      <section data-testid="detail-payables">
        <h4 class="oms-section-title">{{ payableTitle }}</h4>
        <p
          v-if="settlementLookupNotice"
          class="text-warning small mb-2"
          data-testid="detail-settlement-lookup-notice"
        >
          {{ settlementLookupNotice }}
        </p>
        <div class="oms-table-scroll">
          <table class="table table-hover oms-data-table mb-0">
            <thead>
              <tr>
                <th style="width: 52px">
                  {{ $t('business-orders.detail.colIndex') }}
                </th>
                <th>{{ $t('business-orders.detail.colPayableItem') }}</th>
                <th class="text-end" style="width: 140px">
                  {{ $t('shell.orders.colAmount') }}
                </th>
                <th>{{ $t('shell.orders.colRemark') }}</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="(line, index) in detail.payables" :key="line.id">
                <td>{{ index + 1 }}</td>
                <td>{{ line.name }}</td>
                <td class="text-end">{{ formatMoney(line.amount) }}</td>
                <td class="text-muted">
                  <span>{{ payableRemark(line as OrderPayable) }}</span>
                  <button
                    class="btn btn-link btn-sm p-0 ms-2 text-decoration-none"
                    type="button"
                    @click="startArrangement(line as OrderPayable)"
                  >
                    {{
                      line.arrangement
                        ? $t(
                            `shell.orders.arrange${line.arrangement.status
                              .charAt(0)
                              .toUpperCase()}${line.arrangement.status.slice(1)}`
                          )
                        : $t('shell.orders.editArrangement')
                    }}
                  </button>
                </td>
              </tr>
              <tr v-if="detail.payables.length === 0">
                <td class="py-3 text-center text-muted" colspan="4">
                  {{ $t('shell.orders.noPayables') }}
                </td>
              </tr>
            </tbody>
          </table>
        </div>
        <p class="mt-2 small text-muted">
          {{ $t('shell.orders.availableNote') }}
        </p>
      </section>

      <section data-testid="detail-logs">
        <h4 class="oms-section-title">
          {{ $t('business-orders.detail.logTitle') }}
        </h4>
        <div class="oms-table-scroll">
          <table class="table table-hover oms-data-table mb-0">
            <thead>
              <tr>
                <th style="width: 170px">
                  {{ $t('business-orders.detail.colLogTime') }}
                </th>
                <th style="width: 140px">
                  {{ $t('business-orders.detail.colLogActor') }}
                </th>
                <th style="width: 160px">
                  {{ $t('business-orders.detail.colLogAction') }}
                </th>
                <th>{{ $t('business-orders.detail.colLogDetail') }}</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="row in logs" :key="row.id">
                <td>{{ formatDateTime(row.createdAt) }}</td>
                <td>{{ row.actorName }}</td>
                <td>{{ orderLogActionLabel(row.action, $t) }}</td>
                <td class="text-muted">{{ row.detail }}</td>
              </tr>
              <tr v-if="logs.length === 0">
                <td class="py-3 text-center text-muted" colspan="4">
                  <div v-if="logsLoading">{{ $t('shell.common.loading') }}</div>
                  <template v-else>
                    <div>{{ logsError || $t(ORDER_LOG_EMPTY_KEY) }}</div>
                  </template>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>

      <section data-testid="detail-tourists">
        <TouristRosterSection
          :can-write="canWrite"
          :order-id="detail.id"
          @changed="() => emit('changed', detail!)"
        />
      </section>

      <div class="mt-4">
        <OrderItinerarySection
          :can-write="canWrite"
          :order-id="detail.id"
          @changed="() => emit('changed', detail!)"
        />
      </div>

      <div class="mt-4">
        <h4 class="oms-section-title">
          {{ $t('shell.orders.invoicesSection') }}
        </h4>
        <AttachmentPanel :can-write="canApply" :entity-id="detail.id" entity-type="order_invoice" />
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

  <!-- 封团后修改申请：填原因提交，由老板审批。 -->
  <Modal
    :cancel-text="$t('shell.common.cancel')"
    :confirm-loading="modifySaving"
    :ok-text="$t('shell.orders.modifySubmit')"
    :open="modifyOpen"
    :title="$t('shell.orders.modifyRequestTitle')"
    @cancel="modifyOpen = false"
    @ok="submitModify"
  >
    <div v-if="modifyError" class="alert alert-danger" role="alert">
      {{ modifyError }}
    </div>
    <Form layout="vertical">
      <FormItem :label="$t('shell.orders.modifyReason')" required>
        <Textarea
          v-model:value="modifyReason"
          :maxlength="1000"
          :rows="3"
          :placeholder="$t('shell.orders.modifyReasonPlaceholder')"
          show-count
        />
      </FormItem>
    </Form>
  </Modal>

  <Modal
    :footer="null"
    :open="applyPickerKind !== ''"
    :title="applyPickerTitle()"
    @cancel="applyPickerKind = ''"
  >
    <ul class="oms-pick-list">
      <li v-for="line in applyPickerLines" :key="line.id">
        <button
          class="btn btn-link p-0 text-decoration-none"
          type="button"
          @click="pickApplyLine(line)"
        >
          {{ line.name }}
        </button>
        <span class="small text-muted ms-2">{{ formatMoney(line.availableAmount) }}</span>
      </li>
    </ul>
  </Modal>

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
      <div
        v-if="itineraryMissing"
        class="alert alert-warning mb-3"
        data-testid="itinerary-missing-hint"
        role="status"
      >
        {{ $t('shell.orders.itineraryMissingHint') }}
      </div>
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

  <ShareLinkModal
    v-model:open="shareOpen"
    :entity-id="detail?.id ?? ''"
    :entity-name="detail?.routeName"
    entity-type="order"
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

/** 财务摘要条：8 个数字一排，比一张双列键值表省一半竖向空间。 */
.oms-finance-strip {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
  gap: 10px 18px;
  margin: 0;
  padding: 14px 16px;
  border: 1px solid #e5e7eb;
  border-radius: 8px;
  background: #fbfcfd;
}

.oms-finance-item dt {
  color: #6b7280;
  font-size: 12px;
  line-height: 1.5;
}

.oms-finance-item dd {
  margin: 2px 0 0;
  color: #111827;
  font-size: 14px;
  font-weight: 600;
}

/** 选行弹窗：应收/应付多行时挑一行挂申请。 */
.oms-pick-list {
  margin: 0;
  padding: 0;
  list-style: none;
}

.oms-pick-list li + li {
  margin-top: 8px;
}
</style>

<style>
/**
 * 订单详情抽屉头部操作很多（M5 又加了「分享给客户」）。antd 默认把 extra 设成
 * flex:none，按钮总宽超出抽屉宽度时不会换行，会挤瘪标题区并盖住左侧关闭按钮，
 * 导致 .ant-drawer-close 被拦截点不到。这里让 extra 占剩余宽度并在自身内换行，
 * 标题区与关闭按钮保持原宽不被挤压。
 */
.oms-order-detail-drawer .ant-drawer-header {
  gap: 12px;
}

.oms-order-detail-drawer .ant-drawer-header-title {
  flex: 0 0 auto;
}

.oms-order-detail-drawer .ant-drawer-extra {
  flex: 1 1 0;
  min-width: 0;
}

.oms-order-detail-drawer .ant-drawer-extra > .ant-space {
  display: flex;
  width: 100%;
  justify-content: flex-end;
}
</style>
