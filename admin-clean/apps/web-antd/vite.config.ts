import process from 'node:process';
import { fileURLToPath, URL } from 'node:url';

import { defineConfig } from '@vben/vite-config';

/**
 * 契约包 `@erp/contracts` 是纯 TS 源码 workspace 包（exports 指向 src/index.ts），
 * 不发布到 registry。用别名直连 udone 源码，避免复制一份导致契约漂移。
 */
const contractsEntry = fileURLToPath(
  new URL('../../../udone/packages/contracts/src/index.ts', import.meta.url)
);

export default defineConfig(async () => {
  return {
    application: {},
    vite: {
      build: {
        /**
         * 多页入口：后台 SPA 仍走 index.html；对外分享页走独立 share.html
         * （M5 / H8：不挂后台 SPA bundle，Worker 在 /s/* 用 ASSETS.fetch('/share.html') 返回）。
         */
        rolldownOptions: {
          input: {
            index: fileURLToPath(new URL('index.html', import.meta.url)),
            share: fileURLToPath(new URL('share.html', import.meta.url)),
          },
        },
      },
      resolve: {
        alias: {
          '@erp/contracts': contractsEntry,
        },
      },
      /**
       * contracts 用 zod 4 的顶层 API（z.email / z.uuid / z.iso），
       * 而本仓顶层是 Vben 用的 zod 3。预构建会按项目根解析成 zod 3，
       * 导致 dev 下报 `z.email is not a function`，故排除它按源码路径各自解析。
       */
      optimizeDeps: {
        exclude: ['zod'],
      },
      server: {
        // 真链路 E2E 整页跳转到 /review、/orders/create 时，Vite 首次转换路由模块
        // 会同时触发依赖预构建，模块请求可能挂起十几秒（页面停在加载态）。
        // 启动时预热这些路由，避免测试偶发超时。
        warmup: {
          clientFiles: [
            './src/views/_core/authentication/login.vue',
            './src/views/orders/create/index.vue',
            './src/views/trade/order/index.vue',
            './src/views/trade/order/order-detail-drawer.vue',
            './src/views/finance/applications/index.vue',
            './src/views/finance/finance-application-form-modal.vue',
          ],
        },
        proxy: {
          '/api': {
            changeOrigin: true,
            rewrite: (path) => path.replace(/^\/api/, ''),
            // 默认指向本地契约桩（scripts/dev-api.mjs）；真链路 E2E 用 VITE_API_PROXY_TARGET 指向本地 API。
            target: process.env.VITE_API_PROXY_TARGET ?? 'http://localhost:5320/api',
            ws: true,
          },
        },
      },
    },
  };
});
