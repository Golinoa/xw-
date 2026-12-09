<script lang="ts" setup>
import type { TouristImportMode, TouristImportPreview } from '@erp/contracts';

import { computed, ref, watch } from 'vue';

import { Button, Modal, Radio, RadioGroup, Upload } from 'ant-design-vue';

import { ApiClientError } from '#/lib/api-client';
import { $t } from '#/locales';
import { useAuthStore } from '#/store';

import {
  deltaParts,
  hasDelta,
  labelKeyOf,
  rosterDelta,
  TOURIST_DOCUMENT_TYPE_LABEL_KEYS,
  TOURIST_GENDER_LABEL_KEYS,
  TOURIST_PERSON_TYPE_LABEL_KEYS,
} from './tourist-display';

const props = defineProps<{ open: boolean; orderId: string }>();

const emit = defineEmits<{
  imported: [];
  'update:open': [value: boolean];
}>();

const authStore = useAuthStore();
const csv = ref('');
const filename = ref('');
const mode = ref<TouristImportMode>('append');
const preview = ref<null | TouristImportPreview>(null);
const reading = ref(false);
const importing = ref(false);
const error = ref('');

const blocked = computed(
  () => !preview.value || preview.value.errors.length > 0 || preview.value.validRows === 0,
);
const delta = computed(() => (preview.value ? rosterDelta(preview.value.summary) : null));

function formatDelta(d: { adult: number; child: number }): string {
  const parts = deltaParts(d);
  const pieces: string[] = [];
  if (parts.adultCount) {
    pieces.push(
      $t('shell.tourists.deltaAdult', {
        count: parts.adultCount,
        direction: parts.adultMore
          ? $t('shell.tourists.deltaMore')
          : $t('shell.tourists.deltaLess'),
      }),
    );
  }
  if (parts.childCount) {
    pieces.push(
      $t('shell.tourists.deltaChild', {
        count: parts.childCount,
        direction: parts.childMore
          ? $t('shell.tourists.deltaMore')
          : $t('shell.tourists.deltaLess'),
      }),
    );
  }
  return pieces.join($t('shell.tourists.deltaJoin'));
}

watch(
  () => props.open,
  (open) => {
    if (!open) return;
    csv.value = '';
    filename.value = '';
    mode.value = 'append';
    preview.value = null;
    error.value = '';
    reading.value = false;
    importing.value = false;
  },
  { immediate: true },
);

/** 文件只在浏览器读成文本，不上传：服务端需要能重新解析的原文。 */
async function onFile(file: File) {
  error.value = '';
  reading.value = true;
  try {
    csv.value = await file.text();
    filename.value = file.name;
    preview.value = null;
    await runPreview();
  } catch {
    error.value = $t('shell.tourists.fileReadFailed');
  } finally {
    reading.value = false;
  }
}

/**
 * 换成 antd Upload 的自定义上传：beforeUpload 返回 false 拦下组件自己的请求，
 * 文本仍在前端读；组件不持有原生 input，也就不需要再手工清 value。
 */
function beforeRead(file: File): boolean {
  void onFile(file);
  return false;
}

async function runPreview() {
  if (!csv.value) return;
  error.value = '';
  reading.value = true;
  try {
    preview.value = await authStore.api.call('previewTouristImport', {
      body: { csv: csv.value, mode: mode.value },
      params: { orderId: props.orderId },
    });
  } catch (error_) {
    preview.value = null;
    error.value =
      error_ instanceof ApiClientError ? error_.message : $t('shell.tourists.previewFailed');
  } finally {
    reading.value = false;
  }
}

/** 换模式会改变「哪些行算重复」，旧预览必须作废。 */
watch(mode, () => {
  if (csv.value) void runPreview();
});

async function submit() {
  if (!preview.value || blocked.value || importing.value) return;
  importing.value = true;
  error.value = '';
  try {
    await authStore.api.call('importTourists', {
      body: { csv: csv.value, mode: mode.value },
      params: { orderId: props.orderId },
    });
    emit('imported');
    emit('update:open', false);
  } catch (error_) {
    if (error_ instanceof ApiClientError && error_.code === 'TOURIST_DOCUMENT_CONFLICT') {
      error.value = $t('shell.tourists.docConflictImport');
    } else if (error_ instanceof ApiClientError && error_.code === 'VALIDATION_ERROR') {
      error.value = $t('shell.tourists.importInvalid');
    } else {
      error.value =
        error_ instanceof ApiClientError ? error_.message : $t('shell.tourists.importFailed');
    }
  } finally {
    importing.value = false;
  }
}

/** 模板带 UTF-8 BOM，前端只负责落成文件。 */
async function downloadTemplate() {
  try {
    const template = await authStore.api.call('getTouristImportTemplate');
    const blob = new Blob([template.content], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = template.filename;
    anchor.click();
    URL.revokeObjectURL(url);
  } catch {
    error.value = $t('shell.tourists.templateFailed');
  }
}

function close() {
  if (importing.value) return;
  emit('update:open', false);
}

function label(value: unknown, keys: Record<string, string>): string {
  const key = labelKeyOf(keys, value);
  return key.startsWith('shell.') ? $t(key) : key;
}
</script>

<template>
  <Modal
    :cancel-text="$t('shell.tourists.cancel')"
    :confirm-loading="importing"
    :mask-closable="!importing"
    :ok-button-props="{ disabled: blocked }"
    :ok-text="
      mode === 'replace' ? $t('shell.tourists.replaceImport') : $t('shell.tourists.appendImport')
    "
    :open="open"
    :title="$t('shell.tourists.importTitle')"
    :width="860"
    @cancel="close"
    @ok="submit"
  >
    <div v-if="error" class="alert alert-danger" role="alert">{{ error }}</div>

    <div class="d-flex align-items-center gap-2 mb-3 flex-wrap">
      <Upload
        accept=".csv,text/csv"
        :before-upload="beforeRead"
        :disabled="reading || importing"
        :show-upload-list="false"
      >
        <Button :loading="reading">{{ $t('shell.tourists.chooseFile') }}</Button>
      </Upload>
      <span class="flex-grow-1 small text-muted">
        {{ filename || $t('shell.tourists.noFile') }}
      </span>
      <Button size="small" type="link" @click="downloadTemplate">
        {{ $t('shell.tourists.downloadTemplate') }}
      </Button>
    </div>

    <RadioGroup v-model:value="mode" :disabled="importing" class="mb-2 d-flex gap-3">
      <Radio value="append">{{ $t('shell.tourists.modeAppend') }}</Radio>
      <Radio value="replace">{{ $t('shell.tourists.modeReplace') }}</Radio>
    </RadioGroup>
    <p class="small text-muted mb-3">{{ $t('shell.tourists.importHint') }}</p>

    <template v-if="preview">
      <div v-if="preview.errors.length > 0" class="alert alert-danger" role="alert">
        <div class="fw-semibold">
          {{ $t('shell.tourists.importErrors', { count: preview.errors.length }) }}
        </div>
        <div class="small">{{ $t('shell.tourists.importErrorsHint') }}</div>
      </div>

      <div class="oms-table-scroll mb-3">
        <table class="table table-sm table-bordered oms-detail-table mb-0">
          <tbody>
            <tr>
              <th class="oms-detail-label">{{ $t('shell.tourists.importTotalRows') }}</th>
              <td>{{ preview.totalRows }}</td>
              <th class="oms-detail-label">{{ $t('shell.tourists.importValidRows') }}</th>
              <td>{{ preview.validRows }}</td>
              <th class="oms-detail-label">{{ $t('shell.tourists.importErrorRows') }}</th>
              <td>{{ preview.errors.length }}</td>
            </tr>
            <tr>
              <th class="oms-detail-label">{{ $t('shell.tourists.importAfterRoster') }}</th>
              <td>
                {{
                  $t('shell.tourists.importRosterCount', {
                    count: preview.summary.personCount,
                  })
                }}
              </td>
              <th class="oms-detail-label">{{ $t('shell.tourists.importDeclared') }}</th>
              <td>
                {{
                  $t('shell.tourists.importDeclaredCount', {
                    count: preview.summary.declaredAdultCount + preview.summary.declaredChildCount,
                  })
                }}
              </td>
              <th class="oms-detail-label">{{ $t('shell.tourists.importDelta') }}</th>
              <td>
                <span v-if="delta && hasDelta(delta)">{{ formatDelta(delta) }}</span>
                <span v-else>{{ $t('shell.tourists.deltaNone') }}</span>
              </td>
            </tr>
          </tbody>
        </table>
      </div>

      <div v-if="preview.errors.length > 0" class="oms-table-scroll mb-3">
        <table class="table table-hover oms-data-table mb-0">
          <thead>
            <tr>
              <th style="width: 56px">{{ $t('shell.tourists.importColLine') }}</th>
              <th>{{ $t('shell.tourists.importColProblem') }}</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="row in preview.errors" :key="row.line">
              <td>{{ row.line }}</td>
              <td class="text-danger">{{ row.message }}</td>
            </tr>
          </tbody>
        </table>
      </div>

      <div class="oms-table-scroll oms-table-scroll-y">
        <table class="table table-hover oms-data-table mb-0">
          <thead>
            <tr>
              <th style="width: 56px">{{ $t('shell.tourists.importColLine') }}</th>
              <th>{{ $t('shell.tourists.formName') }}</th>
              <th style="width: 170px">{{ $t('shell.tourists.importColDocument') }}</th>
              <th style="width: 72px">{{ $t('shell.tourists.importColPersonType') }}</th>
              <th style="width: 64px">{{ $t('shell.tourists.formAge') }}</th>
              <th style="width: 64px">{{ $t('shell.tourists.formGender') }}</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="row in preview.rows" :key="row.line">
              <td>{{ row.line }}</td>
              <td>{{ row.name }}</td>
              <td>
                <span v-if="row.documentType">
                  {{ label(row.documentType, TOURIST_DOCUMENT_TYPE_LABEL_KEYS) }}
                  {{ row.documentNumberMasked ?? '' }}
                </span>
                <span v-else class="text-muted">{{ $t('shell.tourists.noDocument') }}</span>
              </td>
              <td>{{ label(row.personType, TOURIST_PERSON_TYPE_LABEL_KEYS) }}</td>
              <td>{{ row.age ?? '—' }}</td>
              <td>{{ label(row.gender, TOURIST_GENDER_LABEL_KEYS) }}</td>
            </tr>
            <tr v-if="preview.rows.length === 0">
              <td class="py-4 text-center text-muted" colspan="6">
                {{ $t('shell.tourists.importNoValidRows') }}
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </template>
  </Modal>
</template>

<style scoped>
/** 预览表可能几十行：固定高度内滚动，弹窗本身不跟着长。 */
.oms-table-scroll-y {
  max-height: 260px;
  overflow-y: auto;
}

.oms-detail-label {
  width: 132px;
  color: #4b5563;
  font-weight: 500;
  background: #f8fafc;
}
</style>
