<script lang="ts" setup>
import { computed } from 'vue';
import { useRoute, useRouter } from 'vue-router';

/**
 * CRM 内容区顶部（目标站五页共用）：
 * Leads evidence（leads.json / leads_pool.json / leads_trash.json / leads_settings.json）里，
 * 每个页面内容区第一块都是同一行 CRM 导航（仪表盘/线索列表/公海/回收站/设置），
 * 第二块是 crm-title 标题 + 副标题。这里抽成一个组件，四张子页共用，避免五份手抄。
 */
defineOptions({ name: 'CrmPageHeader' });

const props = defineProps<{ subtitle?: string; title: string }>();

const route = useRoute();
const router = useRouter();

const NAV = [
  { href: '/leads', icon: 'bi-speedometer2', label: '仪表盘' },
  { href: '/leads/list', icon: 'bi-list-ul', label: '线索列表' },
  { href: '/leads/pool', icon: 'bi-water', label: '公海' },
  { href: '/leads/trash', icon: 'bi-trash', label: '回收站' },
  { href: '/leads/settings', icon: 'bi-gear', label: '设置' },
] as const;

const activeHref = computed(() => {
  const path = route.path.replace(/\/+$/, '');
  const hit = NAV.find((item) => item.href === path);
  return hit ? hit.href : '';
});

function go(href: string) {
  void router.push(href);
}
</script>

<template>
  <div class="crm-page-head">
    <nav
      class="crm-nav d-flex align-items-center gap-1 pb-2 mb-3"
      aria-label="CRM 导航"
    >
      <a
        v-for="item in NAV"
        :key="item.href"
        :href="item.href"
        class="crm-nav-btn"
        :class="activeHref === item.href ? 'crm-btn-p' : 'crm-btn-o'"
        :aria-current="activeHref === item.href ? 'page' : undefined"
        @click.prevent="go(item.href)"
        ><i class="bi" :class="item.icon"></i> {{ item.label }}</a
      >
    </nav>

    <div
      class="d-flex flex-wrap justify-content-between align-items-start mb-3"
      data-testid="crm-page-title"
    >
      <div>
        <h1 class="crm-title mb-0">{{ props.title }}</h1>
        <div v-if="props.subtitle" class="crm-sm mt-0">{{ props.subtitle }}</div>
      </div>
      <div class="d-flex gap-2">
        <slot name="actions"></slot>
      </div>
    </div>
  </div>
</template>

<style scoped>
/* 目标站 CRM 导航：leads.html:733-741（.crm-nav-btn + .crm-btn-p/.crm-btn-o） */
.crm-page-head .crm-nav {
  border-bottom: 1px solid #e8ecf0;
}
.crm-page-head .crm-nav-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 31px;
  padding: 5px 12px;
  border-radius: 7px;
  font-size: 0.75rem;
  font-weight: 500;
  text-decoration: none;
  white-space: nowrap;
  transition: all 0.15s;
}
.crm-page-head .crm-btn-p {
  background: #3b82f6;
  color: #fff;
}
.crm-page-head .crm-btn-o {
  background: #fff;
  color: #334155;
  border: 1px solid #e8ecf0;
}
.crm-page-head .crm-btn-o:hover {
  background: #f8fafc;
  color: #2563eb;
}
.crm-page-head .crm-title {
  font-size: 1.5rem;
  font-weight: 700;
  letter-spacing: -0.5px;
  color: #1e293b;
}
.crm-page-head .crm-sm {
  font-size: 0.72rem;
  color: #94a3b8;
}
</style>
