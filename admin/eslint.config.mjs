import { defineConfig } from '@vben/eslint-config';

const RESTRICTED_IMPORT_PATTERNS = [
  {
    group: ['#/api/*'],
    message:
      'The #/api package cannot be imported, please use the @core package itself',
  },
  {
    group: ['#/layouts/*'],
    message:
      'The #/layouts package cannot be imported, please use the @core package itself',
  },
  {
    group: ['#/locales/*'],
    message:
      'The #/locales package cannot be imported, please use the @core package itself',
  },
  {
    group: ['#/stores/*'],
    message:
      'The #/stores package cannot be imported, please use the @core package itself',
  },
];

export default defineConfig([
  // 阶段 5 假数据层退场：页面/组件不得直接 import 开发态桩（fixtures/mock/dev-stub/__stub__）。
  // 页面只允许从 '#/api/ops/<domain>' 取请求函数与类型；测试文件（__tests__ / *.test.ts）除外。
  {
    files: ['apps/web-antd/src/views/**/*.{ts,tsx,vue}'],
    ignores: ['**/__tests__/**', '**/*.test.ts', '**/*.spec.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            ...RESTRICTED_IMPORT_PATTERNS,
            {
              group: [
                '**/api/ops/**/fixtures',
                '**/api/ops/**/fixtures.ts',
                '**/api/ops/**/mock',
                '**/api/ops/**/mock.ts',
                '**/api/ops/**/dev-stub',
                '**/api/ops/**/dev-stub.ts',
                '**/api/ops/**/__stub__',
                '**/api/ops/**/__stub__/**',
                '#/api/ops/**/fixtures',
                '#/api/ops/**/mock',
                '#/api/ops/**/dev-stub',
                '#/api/ops/**/__stub__',
                '#/api/ops/**/__stub__/**',
              ],
              message:
                'views 不得直接 import api/ops 的开发态桩（fixtures/mock/dev-stub/__stub__）；请从 #/api/ops/<domain> 引入请求函数，开发态桩只能由 API 层内部动态加载',
            },
          ],
        },
      ],
    },
  },
]);
