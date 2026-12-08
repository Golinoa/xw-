# 1:1 parity 发版前验证记录

- 日期：2026-12-08
- 目标：用户 m01486 的完整 1:1 复刻（UI / 后端数据 / 表单），登录与仪表盘两个可验证单元已锁定。
- 线上发版前版本：udone 0.1.6 / tag udone-v0.1.6 / commit 0a8fc34f6380e8c931b2c1e3d38c4e7c2bdad6b8。

## 本次门禁（实际执行）

- `corepack pnpm exec vitest run --reporter=dot`：45 files / 857 tests passed（exit 0）。
- `corepack pnpm exec prettier --check .../ia-routes.test.ts .../dashboard.ts`：All matched files use Prettier code style（exit 0）。
- `corepack pnpm exec vue-tsc --noEmit -p tsconfig.json`：exit 0。
- `corepack pnpm run build`：built in 7.64s，dist.zip 1811520 bytes（exit 0）。
- `corepack pnpm run format:check`（udone）：All matched files use Prettier code style（exit 0）。
- `git diff --check`：exit 0。
- `PLAYWRIGHT_CHANNEL=chrome E2E_PORT=5753 corepack pnpm exec playwright test e2e/parity-login.e2e.ts e2e/parity-dashboard.e2e.ts --reporter=list`：日志显示 `ok 1 [chromium] ...parity-login.e2e.ts (3.0s)`、`ok 2 [chromium] ...parity-dashboard.e2e.ts (4.6s)`；本机 harness 测试完成后未自行退出，job 被终止，CI 干净 runner 为权威。

## 关键源码变更

- dashboard.ts：Root 使用 target-dashboard.vue；meta 单行保持 Prettier 稳定和 IA 侧边栏顺序断言通过。
- ia-routes.test.ts：保留 line-based meta parser，兼容 basic/system 单行 meta；期望一级分组与目标站一致。
- CI ci.yml：在 e2e job 增加 admin-clean 的 parity E2E 步骤，确保发布门禁包含登录/仪表盘 1:1 断言；扩展失败现场 artifact 路径。

