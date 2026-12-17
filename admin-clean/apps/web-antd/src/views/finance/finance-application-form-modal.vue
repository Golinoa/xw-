<script lang="ts" setup>
import type {
  FinanceApplicationItem,
  FinanceApplicationKind,
  PaymentMethod,
} from '@erp/contracts';

import { computed, reactive, ref, watch } from 'vue';

import { Alert, Button, DatePicker, Form, FormItem, Input, InputNumber, message, Modal, Select, Textarea, Upload } from 'ant-design-vue';

import { ApiClientError } from '#/lib/api-client';
import { formatMoney } from '#/lib/format';
import { uploadToSignedUrl } from '#/lib/upload-signed';
import { $t } from '#/locales';
import { useAuthStore } from '#/store';

import {
  APPLICATION_KIND_LABEL_KEYS,
  PAYMENT_METHOD_LABEL_KEYS,
  PAYMENT_METHODS_ORDER,
} from './finance-application-display';
import {
  formatVoucherSize,
  VOUCHER_ACCEPT,
  VOUCHER_MAX_BYTES,
  VOUCHER_MAX_PER_ENTITY,
  type VoucherContentType,
  voucherContentType,
  voucherRejection,
} from './voucher-options';

/**
 * 入口在订单详情里，按金额行打开：订单、行 id、可申请余额都由调用方传入，
 * 不再让用户重选一次。额度上限只做提交前提示，真正判定在服务端行锁里。
 *
 * 凭证图（银行回单/转账截图）只能挂到已存在的申请单上，所以顺序是「先建单、再传图」：
 * 卡在弹框里等附件会让「提交申请」变成两步操作，用户以为没提交成功就会重复提交。
 */
export interface ApplicationTarget {
  orderId: string;
  orderNumber: string;
  kind: FinanceApplicationKind;
  lineId: string;
  lineName: string;
  availableAmount: number;
}

interface PickedVoucher {
  file: File;
  key: string;
}

const props = defineProps<{ open: boolean; target: ApplicationTarget | null }>();

const emit = defineEmits<{
  created: [application: FinanceApplicationItem];
  'update:open': [value: boolean];
}>();

const authStore = useAuthStore();
const submitting = ref(false);
const error = ref('');
const voucherError = ref('');

/** 按本地日历日取，toISOString 在东八区凌晨会给昨天，财务记的是「哪天收到钱」。 */
function todayIso(): string {
  const now = new Date();
  const local = new Date(now.getTime() - now.getTimezoneOffset() * 60_000);
  return local.toISOString().slice(0, 10);
}

const paymentDetails = ref<Array<{ key: string; label: string; value: string }>>([]);

const form = reactive({
  amount: undefined as number | undefined,
  method: 'bank' as PaymentMethod,
  occurredOn: todayIso(),
  referenceNo: '',
  remark: '',
});

/**
 * 选中的凭证只在浏览器内存里：提交前删掉文件不该在服务端留下 pending 行，
 * 所以 createTenantAttachment 一律等申请单建好之后再调。
 */
const vouchers = ref<PickedVoucher[]>([]);
let voucherSeq = 0;

watch(
  () => [props.open, props.target] as const,
  ([open]) => {
    if (!open) return;
    form.amount = undefined;
    form.method = 'bank';
    form.occurredOn = todayIso();
    form.referenceNo = '';
    form.remark = '';
    paymentDetails.value = [];
    vouchers.value = [];
    voucherError.value = '';
    error.value = '';
    submitting.value = false;
    void loadPaymentDetails();
  },
  { immediate: true },
);

const kindLabel = computed(() =>
  props.target ? $t(APPLICATION_KIND_LABEL_KEYS[props.target.kind]) : $t('finance-pages.applications.kindGeneric'),
);
const maxAmount = computed(() => props.target?.availableAmount ?? 0);
const methodOptions = computed(() =>
  PAYMENT_METHODS_ORDER.map((method) => ({
    value: method,
    label: $t(PAYMENT_METHOD_LABEL_KEYS[method]),
  })),
);

function close() {
  if (submitting.value) return;
  emit('update:open', false);
}

async function loadPaymentDetails() {
  try {
    const settings = await authStore.api.call('getCompanySettings');
    const method = (settings.data.paymentMethods ?? []).find(
      (item) => item.key === form.method,
    );
    paymentDetails.value = method?.customFields ?? [];
  } catch {
    paymentDetails.value = [];
  }
}

function describeVoucherRejection(file: File): string {
  const rejection = voucherRejection(file);
  if (rejection === 'too_large') {
    return $t('finance-pages.applications.voucherTooLarge', {
      size: formatVoucherSize(VOUCHER_MAX_BYTES),
    });
  }
  if (rejection === 'unsupported') return $t('finance-pages.applications.voucherTypeRejected');
  return '';
}

/**
 * 走 antd Upload 的 beforeUpload 而不是它的默认上传：返回 false 拦下组件自己的请求，
 * 真正的四步上传（建 pending → 签名 → 直传 → complete）在提交后统一做。
 */
function beforeVoucherUpload(file: File): boolean {
  if (vouchers.value.length >= VOUCHER_MAX_PER_ENTITY) {
    voucherError.value = $t('finance-pages.applications.voucherLimit', {
      count: VOUCHER_MAX_PER_ENTITY,
    });
    return false;
  }
  const rejection = describeVoucherRejection(file);
  if (rejection) {
    voucherError.value = rejection;
    return false;
  }
  voucherError.value = '';
  voucherSeq += 1;
  vouchers.value.push({ file, key: `voucher-${voucherSeq}` });
  return false;
}

function removeVoucher(key: string) {
  if (submitting.value) return;
  vouchers.value = vouchers.value.filter((item) => item.key !== key);
  voucherError.value = '';
}

/**
 * 逐个上传，单张失败不影响其它张、更不影响申请单本身。
 *
 * 申请单已经建成，把这批拆成「提交成功、凭证失败」两个结果反而对：审核人在详情页
 * 看得到附件面板，可以让申请人补传，不必为了一个 20MB 的 PDF 重新走一遍申请。
 */
async function uploadVouchers(applicationId: string): Promise<{ failed: number; total: number }> {
  const picked = vouchers.value;
  let failed = 0;
  for (const item of picked) {
    try {
      const created = await authStore.api.call('createTenantAttachment', {
        body: {
          byteSize: item.file.size,
          contentType: voucherContentType(item.file) as VoucherContentType,
          entityId: applicationId,
          entityType: 'finance_voucher',
          fileName: item.file.name,
        },
      });
      const response = await uploadToSignedUrl(created, item.file);
      if (!response.ok) throw new Error('upload rejected');
      await authStore.api.call('completeTenantAttachment', {
        body: { attachmentId: created.attachmentId },
        params: { attachmentId: created.attachmentId },
      });
    } catch {
      failed += 1;
    }
  }
  return { failed, total: picked.length };
}

async function submit() {
  const target = props.target;
  if (!target || submitting.value) return;

  const amount = form.amount ?? 0;
  if (!Number.isFinite(amount) || amount <= 0) {
    error.value = $t('finance-pages.applications.amountRequired');
    return;
  }
  // 两位小数是契约硬约束，先拦住，避免看着「提交成功」再被 400 退回。
  if (Math.abs(amount * 100 - Math.round(amount * 100)) > 1e-6) {
    error.value = $t('finance-pages.applications.amountPrecision');
    return;
  }
  if (amount > maxAmount.value) {
    error.value = $t('finance-pages.applications.amountExceeds', { max: formatMoney(maxAmount.value) });
    return;
  }
  if (!form.occurredOn) {
    error.value = $t('finance-pages.applications.occurredOnRequired');
    return;
  }

  submitting.value = true;
  error.value = '';
  try {
    const result = await authStore.api.call('createFinanceApplication', {
      body: {
        amount,
        kind: target.kind,
        lineId: target.lineId,
        method: form.method,
        occurredOn: form.occurredOn,
        orderId: target.orderId,
        ...(form.referenceNo.trim() ? { referenceNo: form.referenceNo.trim() } : {}),
        ...(form.remark.trim() ? { remark: form.remark.trim() } : {}),
      },
    });
    if (vouchers.value.length > 0) {
      const { failed, total } = await uploadVouchers(result.application.id);
      if (failed === 0) {
        message.success($t('finance-pages.applications.voucherUploaded', { count: total }));
      } else {
        message.warning($t('finance-pages.applications.voucherUploadFailed', { count: failed }));
      }
    }
    emit('created', result.application);
    emit('update:open', false);
  } catch (error_) {
    error.value = error_ instanceof ApiClientError ? error_.message : $t('finance-pages.applications.actionFailed');
  } finally {
    submitting.value = false;
  }
}
</script>

<template>
  <Modal
    :confirm-loading="submitting"
    :mask-closable="!submitting"
    :ok-text="$t('finance-pages.applications.submitApply')"
    :cancel-text="$t('finance-pages.common.cancel')"
    :open="open"
    :title="$t('finance-pages.applications.applyTitle', { kind: kindLabel })"
    destroy-on-close
    @cancel="close"
    @ok="submit"
  >
    <Alert
      v-if="target"
      class="mb-4"
      show-icon
      type="info"
      :message="`${target.orderNumber} · ${target.lineName}`"
      :description="$t('finance-pages.applications.availableHint', { amount: formatMoney(target.availableAmount) })"
    />

    <Form layout="vertical">
      <FormItem html-for="app-amount" :label="$t('finance-pages.applications.formAmount')" required>
        <InputNumber
          id="app-amount"
          v-model:value="form.amount"
          class="w-full"
          :max="maxAmount"
          :min="0.01"
          :precision="2"
          :step="100"
          :placeholder="$t('finance-pages.applications.amountPlaceholder')"
        />
        <Button size="small" type="link" :disabled="maxAmount <= 0" @click="form.amount = maxAmount">{{ $t('finance-pages.applications.fillRemaining') }}</Button>
      </FormItem>
      <FormItem html-for="app-method" :label="$t('finance-pages.applications.formMethod')" required>
        <Select id="app-method" v-model:value="form.method" :options="methodOptions" />
      </FormItem>
      <FormItem html-for="app-date" :label="$t('finance-pages.applications.formOccurredOn')" required>
        <DatePicker
          id="app-date"
          v-model:value="form.occurredOn"
          class="w-full"
          value-format="YYYY-MM-DD"
          :placeholder="$t('finance-pages.applications.datePlaceholder')"
        />
      </FormItem>
      <FormItem html-for="app-ref" :label="$t('finance-pages.applications.formReferenceNo')">
        <Input
          id="app-ref"
          v-model:value="form.referenceNo"
          :maxlength="64"
          :placeholder="$t('finance-pages.applications.referencePlaceholder')"
        />
      </FormItem>
      <FormItem html-for="app-voucher" :label="$t('finance-pages.applications.formVoucher')">
        <div class="w-full space-y-2">
          <Upload
            :accept="VOUCHER_ACCEPT"
            :before-upload="beforeVoucherUpload"
            :disabled="submitting"
            multiple
            :show-upload-list="false"
          >
            <Button id="app-voucher" size="small">{{ $t('finance-pages.applications.voucherPick') }}</Button>
          </Upload>
          <p class="text-xs text-muted-foreground">
            {{
              $t('finance-pages.applications.voucherHint', {
                count: VOUCHER_MAX_PER_ENTITY,
                size: formatVoucherSize(VOUCHER_MAX_BYTES),
              })
            }}
          </p>
          <ul v-if="vouchers.length > 0" class="space-y-1">
            <li
              v-for="item in vouchers"
              :key="item.key"
              class="flex items-center gap-2 text-sm"
            >
              <span class="truncate">{{ item.file.name }}</span>
              <span class="text-xs text-muted-foreground">{{ formatVoucherSize(item.file.size) }}</span>
              <Button size="small" type="link" danger :disabled="submitting" @click="removeVoucher(item.key)">
                {{ $t('finance-pages.applications.voucherRemove') }}
              </Button>
            </li>
          </ul>
          <p v-else class="text-xs text-muted-foreground">
            {{ $t('finance-pages.applications.voucherEmpty') }}
          </p>
          <Alert v-if="voucherError" show-icon type="warning" :message="voucherError" />
        </div>
      </FormItem>
      <FormItem html-for="app-remark" :label="$t('finance-pages.applications.formRemark')">
        <Textarea id="app-remark" v-model:value="form.remark" :maxlength="500" :rows="2" show-count />
      </FormItem>
    </Form>

    <Alert v-if="error" show-icon type="error" :message="error" role="alert" />
    <p class="mt-3 text-xs text-muted-foreground">{{ $t('finance-pages.applications.modalNote') }}</p>
  </Modal>
</template>
