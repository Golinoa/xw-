import { configDefaults, defineConfig, mergeConfig } from 'vitest/config';

import appConfig from './vite.config';

/**
 * 单测配置。
 *
 * ## 为什么放在这里而不是 `admin/vitest.config.ts`
 *
 * vitest 查找配置的顺序是「当前目录 → 逐级向上」，并且**先命中 `vite.config.*`
 * 就停下**。`apps/web-antd` 下有 `vite.config.ts`，所以从本包目录执行的
 * `vitest run` 永远读不到 `admin/vitest.config.ts`——那份文件写了很久但从未生效
 * （实测：把它里面的 `environment` 改成不存在的值，测试照样通过）。
 *
 * ## 为什么要继承 `./vite.config`
 *
 * `vite.config.ts` 走的是 `@vben/vite-config` 的封装，Vue 插件、`#/` 别名、
 * TS 路径解析都在里面。分离出 test 配置后若不自带这些插件，`.vue` 用例会立刻
 * 报「Failed to parse source」。
 */
export default defineConfig(async (env) => {
  const resolved =
    typeof appConfig === 'function' ? await appConfig(env) : appConfig;

  return mergeConfig(resolved as Record<string, unknown>, {
    test: {
      // 47 个测试文件各自要解析一遍 vue/antd/vben 的模块图（import 累计 90s+）。
      // fork 池每个 worker 都是新的 node 进程，冷启动 + 冷模块图在磁盘争用下会
      // 超过 vitest 内置的 worker 响应超时，症状是「用例全过但 exit 1 +
      // Timeout waiting for worker to respond」，且被跳过的整个测试文件不会
      // 出现在失败列表里（曾静默漏跑 command-submission.test.ts 的 7 个用例）。
      //
      // threads 池复用进程内存，启动开销显著更低；并发限制为 4，避免
      // 16 核机器默认起 15 个 worker 把 IO 打满。
      // vitest 4 已移除 `poolOptions`（升级时会打印 DEPRECATED），并发上限
      // 改由顶层 `maxWorkers` 控制；写成 poolOptions 会被静默忽略。
      pool: 'threads',
      maxWorkers: 4,
      environment: 'happy-dom',
      environmentOptions: {
        happyDOM: {
          settings: {
            // happy-dom v20+ 默认禁用 JS 求值（安全修复），这里按成功处理以保持
            // 既有测试行为。
            handleDisabledFileLoadingAsSuccess: true,
          },
        },
      },
      // 必须基于 configDefaults 追加：直接写数组是**覆盖**默认排除项，
      // 会漏掉 node_modules/dist/vite.config 等默认规则。
      exclude: [
        ...configDefaults.exclude,
        '**/e2e/**',
        '**/{stylelint,eslint}.config.*',
        '**/{oxfmt,oxlint}.config.*',
      ],
      /**
       * 覆盖率只统计「纯逻辑」模块：`*-display.ts`、`*-calc.ts`、`*-grid.ts`、
       * `*-totals.ts`、`*-options.ts` 与 `src/lib/**`。
       *
       * 为什么不把 `.vue` 也算进来：单测跑在 happy-dom 里，挂载整页要把
       * ant-design-vue、路由、pinia、i18n 全部装好，成本远高于收益；页面行为由
       * `e2e/*.e2e.ts` 用真实浏览器覆盖（37 个场景，含无权限、空态、失败态）。
       * 把所有文件都算进分母会让「页面渲染有没有跑过单测」变成一个假指标，
       * 真正该被断言的是这些被页面调用的纯函数——金额、状态机、查询串往返、
       * 枚举顺序、脱敏规则。
       */
      coverage: {
        provider: 'v8',
        reporter: ['text-summary', 'text'],
        include: [
          'src/lib/**/*.ts',
          'src/views/**/*-display.ts',
          'src/views/**/*-calc.ts',
          'src/views/**/*-grid.ts',
          'src/views/**/*-totals.ts',
          'src/views/**/*-options.ts',
        ],
        exclude: ['**/*.test.ts'],
        /**
         * 门禁：四项 100%。2026-12-17 实测 statements 2462/2462、branches 2108/2108、
         * functions 702/702、lines 2029/2029（1664 个用例），从这一版起只许升不许降。
         * 注意 CI 必须用 `vitest run --coverage` 才会评估 thresholds——
         * 裸 `vitest run` 不会读这段配置，等于门禁不存在（package.json 的 test:coverage 已带 --coverage）。
         * 允许的例外只有「语言层面不可达」的分支，且必须逐条写带计数的 v8 ignore 注释
         * （形如 `v8 ignore next 3 -- 理由`，整行放在被豁免的那一行上方）；
         * 本仓库的 v8 provider 对不带计数的裸 v8 ignore next 静默失效，等于没写。
         */
        thresholds: {
          lines: 100,
          functions: 100,
          statements: 100,
          branches: 100,
        },
      },
    },
  });
});
