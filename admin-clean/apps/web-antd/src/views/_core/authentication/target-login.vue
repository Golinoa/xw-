<script lang="ts" setup>
import type { Recordable } from '@vben/types';

import { computed, reactive, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';

import { useAuthStore } from '#/store';

defineOptions({ name: 'TargetLogin' });

const authStore = useAuthStore();
const route = useRoute();

document.title = '登录 - 有单·旅游管理系统';
const router = useRouter();
const form = reactive({ username: '', password: '', remember: false });
const errorText = ref('');

const submitting = computed(() => authStore.loginLoading);

function redirectTarget() {
  const redirect = typeof route.query.redirect === 'string' ? route.query.redirect : '';
  return redirect.startsWith('/') && !redirect.startsWith('//') ? redirect : '/';
}

async function handleSubmit() {
  errorText.value = '';
  setRememberDevice(form.remember);
  const values: Recordable<any> = {
    username: form.username,
    password: form.password,
  };
  try {
    await authStore.authLogin(values, async () => {
      const invitationId =
        typeof route.query.invitationId === 'string' ? route.query.invitationId : '';
      if (invitationId) {
        const accepted = await authStore.acceptInvitation(invitationId);
        if (!accepted) {
          errorText.value = '邀请已失效，请联系管理员重新邀请';
          return;
        }
      }
      await router.replace(redirectTarget());
    });
  } catch (error) {
    errorText.value = error instanceof Error ? error.message : '登录失败，请稍后重试';
  }
}

function setRememberDevice(remember: boolean) {
  try {
    const key = 'feitu-remember-device';
    const target = remember ? window.localStorage : window.sessionStorage;
    target.setItem(key, '1');
    (remember ? window.sessionStorage : window.localStorage).removeItem(key);
  } catch {
    // storage may be disabled; login still works
  }
}
</script>

<template>
  <div class="target-login-root">
    <img class="login-logo" src="/login/feituoms.png" alt="有单·旅游管理系统" />
    <div class="login-wrapper">
      <div class="login-brand">
        <div class="brand-icon">
          <img src="/login/feitu-ico.png" alt="有单" class="login-brand-image" />
        </div>
        <h2>有单·旅游管理系统</h2>
        <p>Travel Agency OMS</p>
        <div class="features">
          <span>✓ 订单全流程管理</span>
          <span>✓ 收支清晰可追溯</span>
          <span>✓ 数据统计一目了然</span>
        </div>
      </div>
      <div class="login-form">
        <h3>欢迎回来</h3>
        <p class="subtitle">请输入用户名和密码登录系统</p>
        <div v-if="errorText" class="login-error" data-testid="login-error">{{ errorText }}</div>
        <form @submit.prevent="handleSubmit">
          <div class="mb-3">
            <label class="form-label">用户名或手机号</label>
            <div class="input-group">
              <span class="input-group-text">♙</span>
              <input
                v-model="form.username"
                type="text"
                class="form-control"
                placeholder="用户名或手机号"
                autocomplete="username"
                required
                autofocus
              />
            </div>
          </div>
          <div class="mb-3">
            <label class="form-label">密码</label>
            <div class="input-group">
              <span class="input-group-text">♙</span>
              <input
                v-model="form.password"
                type="password"
                class="form-control"
                placeholder="请输入密码"
                autocomplete="current-password"
                required
              />
            </div>
          </div>
          <div class="login-remember">
            <label class="form-check"
              ><input v-model="form.remember" type="checkbox" /> 记住我</label
            >
          </div>
          <button type="submit" class="btn-login" aria-label="login" :disabled="submitting">
            <span v-if="submitting" class="login-spinner" aria-hidden="true"></span>
            <span>登 录</span>
          </button>
        </form>
      </div>
    </div>
    <div class="login-legal">Copyright © 2026 有单</div>
  </div>
</template>

<style scoped>
.target-login-root {
  position: fixed;
  inset: 0;
  background: #f0f2f5;
  display: flex;
  align-items: center;
  flex-direction: column;
  padding: 5vh 20px 0;
  overflow: auto;
  font-family:
    -apple-system, BlinkMacSystemFont, 'Segoe UI', 'PingFang SC', 'Microsoft YaHei', sans-serif;
  z-index: 2000;
}
.login-logo {
  display: block;
  width: min(520px, 100%);
  height: auto;
  margin-bottom: 20px;
}
.login-wrapper {
  width: min(900px, 100%);
  min-height: 520px;
  display: flex;
  border-radius: 12px;
  overflow: hidden;
  box-shadow: 0 8px 40px rgba(0, 0, 0, 0.1);
  background: #fff;
}
.login-brand {
  flex: 0 0 400px;
  background: linear-gradient(150deg, #3b82f6 0%, #0d47a1 100%);
  color: #fff;
  display: flex;
  flex-direction: column;
  justify-content: center;
  align-items: center;
  padding: 60px 40px;
  text-align: center;
  position: relative;
  overflow: hidden;
}
.login-brand::before {
  content: '';
  position: absolute;
  top: -60px;
  right: -60px;
  width: 200px;
  height: 200px;
  border-radius: 50%;
  background: rgba(255, 255, 255, 0.06);
}
.login-brand::after {
  content: '';
  position: absolute;
  bottom: -40px;
  left: -40px;
  width: 160px;
  height: 160px;
  border-radius: 50%;
  background: rgba(255, 255, 255, 0.04);
}
.brand-icon {
  width: 72px;
  height: 72px;
  background: rgba(255, 255, 255, 0.15);
  border-radius: 18px;
  display: flex;
  align-items: center;
  justify-content: center;
  margin-bottom: 24px;
  position: relative;
  z-index: 1;
}
.login-brand-image {
  width: 80px;
  height: 80px;
  object-fit: contain;
  border-radius: 18px;
}
.login-brand h2 {
  font-size: 22px;
  font-weight: 600;
  letter-spacing: 1px;
  margin-bottom: 8px;
  position: relative;
  z-index: 1;
}
.login-brand p {
  font-size: 13px;
  opacity: 0.65;
  margin: 0;
  position: relative;
  z-index: 1;
}
.features {
  margin-top: 40px;
  display: flex;
  flex-direction: column;
  gap: 14px;
  position: relative;
  z-index: 1;
}
.features span {
  font-size: 13px;
  opacity: 0.75;
}
.login-form {
  flex: 1;
  min-width: 0;
  background: #fff;
  padding: 60px 50px;
  display: flex;
  flex-direction: column;
  justify-content: center;
}
.login-form h3 {
  font-size: 24px;
  font-weight: 700;
  color: #1a1a1a;
  margin-bottom: 6px;
}
.login-form .subtitle {
  font-size: 13px;
  color: #999;
  margin-bottom: 36px;
}
.form-label {
  display: block;
  font-size: 13px;
  font-weight: 600;
  color: #333;
  margin-bottom: 6px;
}
.mb-3 {
  margin-bottom: 16px;
}
.input-group {
  display: flex;
}
.input-group-text {
  background: #fafbfc;
  border: 1.5px solid #e0e4e8;
  border-right: none;
  border-radius: 8px 0 0 8px;
  padding: 0 14px;
  color: #8899a6;
  display: flex;
  align-items: center;
}
.form-control {
  flex: 1;
  width: 100%;
  border: 1.5px solid #e0e4e8;
  border-left: none;
  border-radius: 0 8px 8px 0;
  padding: 11px 14px;
  font-size: 14px;
  outline: none;
  background: #fafbfc;
}
.form-control:focus {
  border-color: #3b82f6;
  box-shadow: 0 0 0 3px rgba(26, 115, 232, 0.1);
  background: #fff;
}
.input-group:focus-within .input-group-text {
  border-color: #3b82f6;
  background: #fff;
}
.login-remember {
  margin-bottom: 24px;
  font-size: 13px;
  color: #333;
}
.btn-login {
  width: 100%;
  padding: 12px;
  font-size: 15px;
  border: none;
  border-radius: 8px;
  background: linear-gradient(150deg, #3b82f6, #0d47a1);
  color: #fff;
  cursor: pointer;
  margin-top: 8px;
  letter-spacing: 2px;
}
.btn-login:disabled {
  cursor: wait;
  opacity: 0.85;
}
.login-spinner {
  display: inline-block;
  width: 1em;
  height: 1em;
  margin-right: 0.55em;
  border: 2px solid rgba(255, 255, 255, 0.4);
  border-top-color: #fff;
  border-radius: 50%;
  animation: login-spin 0.7s linear infinite;
}
@keyframes login-spin {
  to {
    transform: rotate(360deg);
  }
}
.login-error {
  border-radius: 8px;
  font-size: 13px;
  padding: 10px 14px;
  margin-bottom: 16px;
  color: #b42318;
  background: #fff1f0;
  border: 1px solid #ffccc7;
}
.login-legal {
  text-align: center;
  padding: 16px 0 26px;
  font-size: 0.75rem;
  color: #94a3b8;
}
@media (max-width: 767px) {
  .target-login-root {
    padding: 24px 16px 0;
  }
  .login-logo {
    width: min(360px, 100%);
  }
  .login-wrapper {
    flex-direction: column;
    width: min(440px, 100%);
    min-height: auto;
  }
  .login-brand {
    flex: 0 0 auto;
    padding: 24px 20px;
  }
  .brand-icon,
  .login-brand-image {
    width: 56px;
    height: 56px;
  }
  .features {
    display: none;
  }
  .login-form {
    padding: 28px 24px 32px;
  }
}
</style>
