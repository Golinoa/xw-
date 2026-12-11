<script lang="ts" setup>
import type { DashboardOverviewResponse } from '@erp/contracts';

import { computed } from 'vue';

import { Empty } from 'ant-design-vue';

import { $t } from '#/locales';

import { donutArcs, flowPoints, linePathOf, overviewIsEmpty, statusSlices } from './workbench-display';

const props = defineProps<{ overview: DashboardOverviewResponse | null }>();

const points = computed(() => flowPoints(props.overview?.daily));
const slices = computed(() => statusSlices(props.overview?.byStatus));
const empty = computed(() => overviewIsEmpty(props.overview));
const receivedPath = computed(() => linePathOf(points.value, 520, 140, 'received'));
const paidPath = computed(() => linePathOf(points.value, 520, 140, 'paid'));
const arcs = computed(() => donutArcs(slices.value, 54));

function label(status: string): string {
  const key = `workbench.status.${status}`;
  const translated = $t(key);
  return translated === key ? status : translated;
}
</script>

<template>
  <div v-if="empty" class="py-8"><Empty :description="$t('workbench.chartEmpty')" /></div>
  <div v-else class="grid grid-cols-1 gap-4 lg:grid-cols-2">
    <div data-testid="workbench-cashflow-chart">
      <div class="mb-2 text-sm font-medium">{{ $t('workbench.cashflowTitle') }}</div>
      <svg class="h-40 w-full" viewBox="0 0 540 150" role="img" :aria-label="$t('workbench.cashflowTitle')">
        <line x1="6" y1="144" x2="534" y2="144" stroke="currentColor" stroke-opacity="0.2" />
        <path :d="receivedPath" fill="none" stroke="#16a34a" stroke-width="2" data-testid="cashflow-received-line" />
        <path :d="paidPath" fill="none" stroke="#dc2626" stroke-width="2" data-testid="cashflow-paid-line" />
      </svg>
      <div class="mt-1 flex gap-4 text-xs text-muted-foreground">
        <span><i class="mr-1 inline-block h-2 w-2 bg-green-600"></i>{{ $t('workbench.received') }}</span>
        <span><i class="mr-1 inline-block h-2 w-2 bg-red-600"></i>{{ $t('workbench.paid') }}</span>
      </div>
    </div>
    <div data-testid="workbench-status-chart">
      <div class="mb-2 text-sm font-medium">{{ $t('workbench.statusTitle') }}</div>
      <div class="flex items-center gap-4">
        <svg class="h-32 w-32" viewBox="0 0 140 140" role="img" :aria-label="$t('workbench.statusTitle')">
          <circle cx="70" cy="70" r="54" fill="none" stroke="currentColor" stroke-opacity="0.12" stroke-width="18" />
          <circle
            v-for="arc in arcs"
            :key="arc.status"
            cx="70"
            cy="70"
            r="54"
            fill="none"
            stroke-width="18"
            :stroke="arc.status === 'active' ? '#2563eb' : arc.status === 'completed' ? '#16a34a' : '#f59e0b'"
            :stroke-dasharray="arc.dash"
            :stroke-dashoffset="arc.offset"
            transform="rotate(-90 70 70)"
            :data-testid="`status-arc-${arc.status}`"
          />
        </svg>
        <ul class="space-y-1 text-xs">
          <li v-for="slice in slices" :key="slice.status" :data-testid="`status-legend-${slice.status}`">
            {{ label(slice.status) }} · {{ slice.count }} · {{ (slice.ratio * 100).toFixed(1) }}%
          </li>
        </ul>
      </div>
    </div>
  </div>
</template>
