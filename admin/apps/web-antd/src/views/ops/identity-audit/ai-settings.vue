<script lang="ts" setup>
/**
 * AI 模型接入与租户积分（R-ORDER-AI-02）。
 *
 * 两块内容：
 * 1. 平台模型接入：录入/更新/清除 API Key，测试连接，配置单次解析扣分；
 *    key 只写不读，保存后只显示末四位。
 * 2. 租户积分：查看各租户余额、充值/扣减调整（必填原因、幂等键）、查看流水。
 *    每次调整都写审计与积分流水，可按租户对账。
 */
import type {
  OpsAiCreditLedgerEntry,
  OpsAiCreditTenant,
  OpsAiProvider,
} from '#/api/ops/ai';

import { computed, onMounted, reactive, ref } from 'vue';

import {
  Alert,
  Button,
  Card,
  Descriptions,
  Input,
  InputNumber,
  message,
  Modal,
  Space,
  Switch,
  Table,
  Tag,
} from 'ant-design-vue';

import {
  createAiIdempotencyKey,
  fetchOpsAiCreditLedger,
  fetchOpsAiCredits,
  fetchOpsAiProvider,
  grantOpsAiCredits,
  testOpsAiProvider,
  updateOpsAiProvider,
} from '#/api/ops/ai';
import { OPS_PERMISSION } from '#/constants/permissions';
import { useOpsPermission } from '#/views/ops/_shared/use-ops-permission';
import OpsPermissionDenied from '#/views/ops/customer/components/ops-permission-denied.vue';

defineOptions({ name: 'GovernanceAi' });

const { hasPermission } = useOpsPermission();
const canManage = computed(() => hasPermission(OPS_PERMISSION.SETTINGS_MANAGE));

/* ---------------------------- 模型接入 ---------------------------- */

const provider = ref<null | OpsAiProvider>(null);
const providerLoading = ref(false);
const providerSaving = ref(false);
const providerTesting = ref(false);
const providerError = ref('');
const testResult = ref<null | { message: string; ok: boolean }>(null);

const providerForm = reactive({
  enabled: false,
  baseUrl: 'https://api.openai.com/v1',
  model: 'gpt-4o-mini',
  pointsPerParse: 10,
  apiKey: '',
  clearKey: false,
});

function fillProvider(view: OpsAiProvider) {
  provider.value = view;
  providerForm.enabled = view.enabled;
  providerForm.baseUrl = view.baseUrl;
  providerForm.model = view.model;
  providerForm.pointsPerParse = view.pointsPerParse;
  providerForm.apiKey = '';
  providerForm.clearKey = false;
}

function providerPayload() {
  return {
    enabled: providerForm.enabled,
    baseUrl: providerForm.baseUrl.trim(),
    model: providerForm.model.trim(),
    pointsPerParse: Number(providerForm.pointsPerParse),
    clearKey: providerForm.clearKey,
    ...(providerForm.apiKey.trim() === ''
      ? {}
      : { apiKey: providerForm.apiKey.trim() }),
  };
}

async function loadProvider() {
  providerLoading.value = true;
  providerError.value = '';
  try {
    fillProvider(await fetchOpsAiProvider());
  } catch (error) {
    providerError.value = error instanceof Error ? error.message : '加载失败';
  } finally {
    providerLoading.value = false;
  }
}

async function saveProvider() {
  if (providerSaving.value) return;
  providerSaving.value = true;
  providerError.value = '';
  try {
    fillProvider(await updateOpsAiProvider(providerPayload()));
    testResult.value = null;
    message.success('模型配置已保存');
  } catch (error) {
    providerError.value = error instanceof Error ? error.message : '保存失败';
  } finally {
    providerSaving.value = false;
  }
}

async function testProvider() {
  if (providerTesting.value) return;
  providerTesting.value = true;
  testResult.value = null;
  try {
    const result = await testOpsAiProvider(providerPayload());
    testResult.value = { ok: result.ok, message: result.message };
  } catch (error) {
    testResult.value = {
      ok: false,
      message: error instanceof Error ? error.message : '测试失败',
    };
  } finally {
    providerTesting.value = false;
  }
}

function clearKey() {
  providerForm.clearKey = true;
  providerForm.apiKey = '';
  providerForm.enabled = false;
}

/* ---------------------------- 租户积分 ---------------------------- */

const credits = ref<OpsAiCreditTenant[]>([]);
const creditsLoading = ref(false);
const creditsError = ref('');
const creditsTotal = ref(0);
const creditsPage = ref(1);
const creditsPageSize = ref(20);
const keyword = ref('');

async function loadCredits() {
  if (!canManage.value) return;
  creditsLoading.value = true;
  creditsError.value = '';
  try {
    const result = await fetchOpsAiCredits({
      keyword: keyword.value.trim() || undefined,
      page: creditsPage.value,
      pageSize: creditsPageSize.value,
    });
    credits.value = result.items;
    creditsTotal.value = result.total;
  } catch (error) {
    creditsError.value = error instanceof Error ? error.message : '加载失败';
  } finally {
    creditsLoading.value = false;
  }
}

function searchCredits() {
  creditsPage.value = 1;
  void loadCredits();
}

const grantOpen = ref(false);
const grantSaving = ref(false);
const grantTarget = ref<null | OpsAiCreditTenant>(null);
const grantForm = reactive({ points: 100, reason: '' });
const grantError = ref('');
let grantIdempotencyKey = createAiIdempotencyKey();

function openGrant(row: OpsAiCreditTenant) {
  grantTarget.value = row;
  grantForm.points = 100;
  grantForm.reason = '';
  grantError.value = '';
  grantIdempotencyKey = createAiIdempotencyKey();
  grantOpen.value = true;
}

async function submitGrant() {
  if (!grantTarget.value || grantSaving.value) return;
  if (!grantForm.reason.trim()) {
    grantError.value = '请填写调整原因';
    return;
  }
  grantSaving.value = true;
  grantError.value = '';
  try {
    const result = await grantOpsAiCredits(
      grantTarget.value.organizationId,
      { points: Number(grantForm.points), reason: grantForm.reason.trim() },
      grantIdempotencyKey,
    );
    message.success(
      `已调整 ${result.points} 分，当前余额 ${result.balance} 分`,
    );
    grantOpen.value = false;
    grantIdempotencyKey = createAiIdempotencyKey();
    await loadCredits();
  } catch (error) {
    grantError.value = error instanceof Error ? error.message : '调整失败';
  } finally {
    grantSaving.value = false;
  }
}

const ledgerOpen = ref(false);
const ledgerLoading = ref(false);
const ledgerError = ref('');
const ledgerTarget = ref<null | OpsAiCreditTenant>(null);
const ledgerItems = ref<OpsAiCreditLedgerEntry[]>([]);
const ledgerTotal = ref(0);
const ledgerPage = ref(1);

async function loadLedger() {
  if (!ledgerTarget.value) return;
  ledgerLoading.value = true;
  ledgerError.value = '';
  try {
    const result = await fetchOpsAiCreditLedger(
      ledgerTarget.value.organizationId,
      { page: ledgerPage.value, pageSize: 20 },
    );
    ledgerItems.value = result.items;
    ledgerTotal.value = result.total;
  } catch (error) {
    ledgerError.value = error instanceof Error ? error.message : '加载失败';
  } finally {
    ledgerLoading.value = false;
  }
}

function openLedger(row: OpsAiCreditTenant) {
  ledgerTarget.value = row;
  ledgerItems.value = [];
  ledgerTotal.value = 0;
  ledgerPage.value = 1;
  ledgerOpen.value = true;
  void loadLedger();
}

const creditColumns = [
  { dataIndex: 'organizationName', key: 'organizationName', title: '租户' },
  { dataIndex: 'balance', key: 'balance', title: '当前余额' },
  { dataIndex: 'costPerParse', key: 'costPerParse', title: '单次扣分' },
  { dataIndex: 'updatedAt', key: 'updatedAt', title: '最近变动' },
  { key: 'actions', title: '操作', width: 180 },
];

const ledgerColumns = [
  { dataIndex: 'createdAt', key: 'createdAt', title: '时间' },
  { dataIndex: 'entryType', key: 'entryType', title: '类型' },
  { dataIndex: 'status', key: 'status', title: '状态' },
  { dataIndex: 'points', key: 'points', title: '积分变动' },
  { dataIndex: 'balanceAfter', key: 'balanceAfter', title: '变动后余额' },
  { dataIndex: 'requestId', key: 'requestId', title: '请求 ID' },
  { dataIndex: 'note', key: 'note', title: '备注/原因' },
];

const ENTRY_LABELS: Record<string, string> = {
  adjust: '扣减调整',
  consume: '解析扣分',
  grant: '充值/分配',
  refund: '失败退回',
};
const STATUS_LABELS: Record<string, string> = {
  completed: '已完成',
  refunded: '已退回',
  reserved: '预扣中',
};

onMounted(() => {
  if (!canManage.value) return;
  void loadProvider();
  void loadCredits();
});
</script>

<template>
  <div class="p-4">
    <OpsPermissionDenied
      v-if="!canManage"
      :permissions="[OPS_PERMISSION.SETTINGS_MANAGE]"
      title="AI 接入与租户积分"
    />
    <template v-else>
      <Card class="mb-4" title="平台 AI 模型接入">
        <Alert
          v-if="providerError"
          class="mb-3"
          show-icon
          type="error"
          :message="providerError"
        />
        <Alert
          v-if="provider"
          class="mb-3"
          show-icon
          type="info"
          :message="`当前密钥：${provider.hasKey ? provider.apiKeyHint : '未配置'}（密钥只写不读，保存后仅显示末四位）`"
        />
        <Space direction="vertical" size="middle" style="width: 100%">
          <div>
            <span>启用 AI 智能填写：</span>
            <Switch v-model:checked="providerForm.enabled" />
            <span class="ml-2 text-gray-500">
              未配置 API Key 时不允许启用；租户未自配模型时统一使用这里的平台模型。
            </span>
          </div>
          <div>
            <span>Base URL：</span>
            <Input
              v-model:value="providerForm.baseUrl"
              placeholder="https://api.openai.com/v1"
              style="max-width: 420px"
            />
          </div>
          <div>
            <span>模型名：</span>
            <Input
              v-model:value="providerForm.model"
              placeholder="gpt-4o-mini"
              style="max-width: 260px"
            />
          </div>
          <div>
            <span>单次解析扣分：</span>
            <InputNumber
              v-model:value="providerForm.pointsPerParse"
              :max="1000"
              :min="1"
              :precision="0"
            />
            <span class="ml-2 text-gray-500">仅在模型解析成功时扣除；失败/退回不扣分。</span>
          </div>
          <div>
            <span>API Key：</span>
            <Input.Password
              v-model:value="providerForm.apiKey"
              :disabled="providerForm.clearKey"
              :placeholder="
                provider?.hasKey && !providerForm.clearKey
                  ? `已保存 ${provider.apiKeyHint}，留空表示不修改`
                  : '请输入 API Key'
              "
              style="max-width: 420px"
            />
            <Tag v-if="providerForm.clearKey" color="orange" class="ml-2">
              保存后清除密钥
            </Tag>
          </div>
          <Space>
            <Button
              :disabled="providerLoading || providerForm.clearKey"
              :loading="providerTesting"
              @click="testProvider"
            >
              测试连接
            </Button>
            <Button
              :loading="providerSaving"
              type="primary"
              @click="saveProvider"
            >
              保存配置
            </Button>
            <Button danger :disabled="!provider?.hasKey" @click="clearKey">
              清除密钥
            </Button>
          </Space>
          <Alert
            v-if="testResult"
            show-icon
            :message="testResult.message"
            :type="testResult.ok ? 'success' : 'error'"
          />
          <Descriptions v-if="provider" :column="3" bordered size="small">
            <Descriptions.Item label="最近更新">
              {{ provider.updatedAt ?? '—' }}
            </Descriptions.Item>
            <Descriptions.Item label="密钥状态">
              {{ provider.hasKey ? provider.apiKeyHint : '未配置' }}
            </Descriptions.Item>
            <Descriptions.Item label="单次扣分">
              {{ provider.pointsPerParse }} 分
            </Descriptions.Item>
          </Descriptions>
        </Space>
      </Card>

      <Card title="租户 AI 积分">
        <Alert
          v-if="creditsError"
          class="mb-3"
          show-icon
          type="error"
          :message="creditsError"
        />
        <Space class="mb-3">
          <Input
            v-model:value="keyword"
            allow-clear
            placeholder="按租户名称搜索"
            style="width: 240px"
            @press-enter="searchCredits"
          />
          <Button @click="searchCredits">查询</Button>
          <Button @click="loadCredits">刷新</Button>
        </Space>
        <Table
          :columns="creditColumns"
          :data-source="credits"
          :loading="creditsLoading"
          :pagination="{
            current: creditsPage,
            pageSize: creditsPageSize,
            total: creditsTotal,
            onChange: (page: number) => {
              creditsPage = page;
              void loadCredits();
            },
          }"
          row-key="organizationId"
          size="small"
        >
          <template #bodyCell="{ column, record }">
            <template v-if="column.key === 'balance'">
              <strong>{{ (record as OpsAiCreditTenant).balance }}</strong> 分
            </template>
            <template v-else-if="column.key === 'costPerParse'">
              {{ (record as OpsAiCreditTenant).costPerParse }} 分/次
            </template>
            <template v-else-if="column.key === 'actions'">
              <Space>
                <Button
                  size="small"
                  type="link"
                  @click="openGrant(record as OpsAiCreditTenant)"
                >
                  充值/调整
                </Button>
                <Button
                  size="small"
                  type="link"
                  @click="openLedger(record as OpsAiCreditTenant)"
                >
                  积分流水
                </Button>
              </Space>
            </template>
          </template>
        </Table>
      </Card>

      <Modal
        v-model:open="grantOpen"
        :confirm-loading="grantSaving"
        :title="`调整积分 · ${grantTarget?.organizationName ?? ''}`"
        ok-text="确认调整"
        @ok="submitGrant"
      >
        <Alert
          v-if="grantError"
          class="mb-3"
          show-icon
          type="error"
          :message="grantError"
        />
        <p class="mb-2">
          当前余额：{{ grantTarget?.balance ?? 0 }} 分；正数为充值/分配，负数为扣减。
        </p>
        <div class="mb-2">
          <span>积分数：</span>
          <InputNumber
            v-model:value="grantForm.points"
            :max="100000"
            :min="-100000"
            :precision="0"
          />
        </div>
        <div>
          <span>原因（必填）：</span>
          <Input
            v-model:value="grantForm.reason"
            :maxlength="200"
            placeholder="例如：新客户赠送 500 分"
          />
        </div>
      </Modal>

      <Modal
        v-model:open="ledgerOpen"
        :footer="null"
        :title="`积分流水 · ${ledgerTarget?.organizationName ?? ''}`"
        width="900px"
      >
        <Alert
          v-if="ledgerError"
          class="mb-3"
          show-icon
          type="error"
          :message="ledgerError"
        />
        <Table
          :columns="ledgerColumns"
          :data-source="ledgerItems"
          :loading="ledgerLoading"
          :pagination="{
            current: ledgerPage,
            pageSize: 20,
            total: ledgerTotal,
            onChange: (page: number) => {
              ledgerPage = page;
              void loadLedger();
            },
          }"
          row-key="id"
          size="small"
        >
          <template #bodyCell="{ column, record }">
            <template v-if="column.key === 'entryType'">
              {{ ENTRY_LABELS[(record as OpsAiCreditLedgerEntry).entryType] ?? (record as OpsAiCreditLedgerEntry).entryType }}
            </template>
            <template v-else-if="column.key === 'status'">
              {{ STATUS_LABELS[(record as OpsAiCreditLedgerEntry).status] ?? (record as OpsAiCreditLedgerEntry).status }}
            </template>
            <template v-else-if="column.key === 'points'">
              {{ (record as OpsAiCreditLedgerEntry).points > 0 ? '+' : '' }}{{ (record as OpsAiCreditLedgerEntry).points }}
            </template>
          </template>
        </Table>
      </Modal>
    </template>
  </div>
</template>
