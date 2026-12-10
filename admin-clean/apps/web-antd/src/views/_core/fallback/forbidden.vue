<script lang="ts" setup>
import { useRouter } from 'vue-router';

import { $t } from '#/locales';

defineOptions({ name: 'FallbackForbidden' });

/**
 * 统一 403 页。
 *
 * 两种入口：
 * 1. `/error/403` 直接访问（core 路由，`ignoreAccess`）；
 * 2. 路由声明 `meta.menuVisibleWithForbidden: true` 时由 `forbiddenComponent` 复用。
 *
 * 默认口径仍为「菜单不可见 + 直达落 404」，本页仅用于需要明示
 * 「功能存在但无权限」的模块。
 */
const router = useRouter();

function back() {
  void router.push('/');
}
</script>

<template>
  <div class="fallback-page">
    <div class="fallback-card">
      <div class="fallback-code">403</div>
      <h5 class="fallback-title">{{ $t('shell.fallback.forbiddenTitle') }}</h5>
      <p class="fallback-desc">{{ $t('shell.fallback.forbiddenDescription') }}</p>
      <button class="fallback-action" type="button" @click="back">
        {{ $t('shell.fallback.backToWorkbench') }}
      </button>
    </div>
  </div>
</template>

<style scoped>
/**
 * 兜底页不在 target-shell 布局内，Bootstrap / OMS 的全局样式表不会被注入，
 * 所以这里必须自带全部版式：底色、卡片、标题、说明与按钮。
 */
.fallback-page {
  display: flex;
  align-items: center;
  justify-content: center;
  box-sizing: border-box;
  min-height: 100vh;
  padding: 24px;
  background: #f5f7fb;
  color: #1f2937;
  font-family:
    -apple-system, BlinkMacSystemFont, 'Segoe UI', 'PingFang SC', 'Hiragino Sans GB',
    'Microsoft YaHei', sans-serif;
}

.fallback-card {
  box-sizing: border-box;
  width: 100%;
  max-width: 440px;
  padding: 44px 32px 36px;
  text-align: center;
  background: #ffffff;
  border: 1px solid #e6e9ef;
  border-radius: 10px;
  box-shadow:
    0 1px 3px rgb(16 24 40 / 6%),
    0 10px 28px rgb(16 24 40 / 6%);
}

.fallback-code {
  color: #3b82f6;
  font-size: 56px;
  font-weight: 700;
  line-height: 1;
  letter-spacing: 2px;
}

.fallback-title {
  margin: 16px 0 0;
  color: #1f2937;
  font-size: 18px;
  font-weight: 600;
  line-height: 1.5;
}

.fallback-desc {
  margin: 10px 0 26px;
  color: #6b7280;
  font-size: 13px;
  line-height: 1.75;
}

.fallback-action {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 112px;
  padding: 8px 20px;
  color: #ffffff;
  font-family: inherit;
  font-size: 14px;
  line-height: 1.5;
  background: #3b82f6;
  border: 1px solid #3b82f6;
  border-radius: 6px;
  cursor: pointer;
  transition:
    background-color 0.15s ease,
    border-color 0.15s ease;
}

.fallback-action:hover {
  background: #1765cc;
  border-color: #1765cc;
}

.fallback-action:active {
  background: #14559f;
  border-color: #14559f;
}

.fallback-action:focus-visible {
  outline: 2px solid rgb(26 115 232 / 40%);
  outline-offset: 2px;
}
</style>
