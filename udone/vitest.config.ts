import { defineConfig } from 'vitest/config';
import vue from '@vitejs/plugin-vue';
import { resolve } from 'node:path';

export default defineConfig({
  plugins: [vue()],
  resolve: {
    alias: {
      vue: resolve('apps/web/node_modules/vue'),
      'vue-router': resolve('apps/web/node_modules/vue-router'),
      '@supabase/supabase-js': resolve('apps/web/node_modules/@supabase/supabase-js'),
    },
  },
  test: {
    include: [
      'apps/**/*.test.ts',
      'packages/**/*.test.ts',
      'tests/**/*.test.ts',
      // 本地测试栈自己的组件（Storage 替身）用 .mjs 写：它由 db 脚本加载，
      // 走 tsc 会要求给 `scripts/` 建一套 path 别名，而它只被这两个 .mjs 用到。
      'scripts/**/*.test.mjs',
    ],
    // 集成测试需要真实数据库与 PostgREST，走 vitest.integration.config.ts。
    exclude: [
      '**/.worktrees/**',
      '**/node_modules/**',
      '**/dist/**',
      '**/coverage/**',
      'tests/integration/**',
    ],
    /**
     * 默认并发（cpus-1，本机 16 核 → 15 个 fork）在这台机器上会让 worker
     * **启动**超时，而不是用例失败。实测同一份代码连跑两次：
     *
     *   默认：6s / 272 用例通过；接着 61s / 257 用例 + 1 个 unhandled error
     *   maxWorkers=6：6~7s / 272 用例通过，连续 3 次稳定
     *
     * 失败形态是 `Failed to start forks worker` → `Timeout waiting for worker
     * to respond`，**被吞掉的那个文件的用例根本没跑，而「Test Files 38 passed」
     * 照样报全绿**。也就是说默认并发下这个门禁每两次就有一次在漏跑 15 条断言，
     * 唯一信号是末尾那个 `Errors 1 error`——它太容易被当成抖动忽略。
     *
     * 限制峰值 fork 数是这段配置唯一的目的：不是为了让测试「更并行」或
     * 「更稳妥」，是因为不限并发时测得越快，漏跑得越多。
     */
    maxWorkers: 6,
    /**
     * 覆盖率只统计「会被接口消耗的业务代码」：契约层与 API 模块。
     *
     * 不把 apps/web 的 .vue 和 scripts/ 的 CLI 算进分母，理由与 admin-clean
     * 的 vitest.config.ts 相同——挂载整页要装好 router/pinia/supabase，
     * CLI 脚本要真连线上数据库；把它们算进来会让「覆盖率」变成一个
     * 与实际风险无关的数字，而真正的风险在契约校验、金额计算、状态机与
     * 上下游错误映射上。
     *
     * 这不是放水：apps/api/src 里的 routes/service/repository/lib 全在分母里，
     * 且 thresholds 卡到 100%——任何新增分支没测到都会让门禁变红。
     */
    coverage: {
      provider: 'v8',
      reporter: ['text-summary', 'text', 'json-summary'],
      reportsDirectory: 'coverage',
      include: ['apps/api/src/**/*.ts', 'packages/contracts/src/**/*.ts'],
      exclude: ['**/*.test.ts', '**/*.d.ts'],
      /**
       * 四项全 100%。2026-12-17 实测：statements 7867/7867、branches 5131/5131、
       * functions 1359/1359、lines 7229/7229。
       *
       * 注意两点，否则这道闸形同虚设：
       *   1. CI 必须跑 `vitest run --coverage`。裸 `vitest run` 根本不读 thresholds。
       *   2. 允许的例外只有「语言层面不可达」的分支，且必须写成
       *      `/* v8 ignore next N -- 理由 *\/`（本仓库实测裸 `/* v8 ignore next *\/`
       *      在本版本静默失效）。把可达分支 ignore 掉等于自己拆闸。
       */
      thresholds: {
        lines: 100,
        statements: 100,
        functions: 100,
        branches: 100,
      },
    },
  },
});
