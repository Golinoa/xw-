/**
 * 已冻结（2026-12-18）。
 *
 * 线上租户端是 admin-clean/apps/web-antd（Vben5 那一套）。这个包继续存在只有一个用途：
 * udone/playwright.config.ts 的 webServer 指向它，7 个真链路 spec 靠它验证
 * 「Worker + 契约 + 前端客户端」这条链路。别再往这里加页面或功能。
 *
 * 删除条件（两个都满足才删）：① admin-clean 侧有等价的真链路 e2e（不靠 page.route 回放）
 * 覆盖登录→建单→审核→收款→结算；② playwright.config.ts 的 E2E_TARGET 默认指向 admin-clean。
 */
import { createApp, h } from 'vue';
import { ConfigProvider } from 'ant-design-vue';
import 'ant-design-vue/dist/reset.css';
import { RouterView } from 'vue-router';
import { antdComponents } from './design-system/antd-registration';
import { antDesignTheme, applyCssTokens } from './design-system/tokens';
import { createAppRouter } from './router';

applyCssTokens();

const app = createApp({
  render: () => h(ConfigProvider, { theme: antDesignTheme }, { default: () => h(RouterView) }),
});
antdComponents.forEach((component) => app.use(component));
app.use(createAppRouter());
app.mount('#app');
