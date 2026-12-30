# 工作台导航分组、审核角标与管理员全权限

## 今日完成

- 侧边栏新增置顶分组「工作台」，其下依次为 仪表盘、CRM管理、审核工作台；其余业务菜单顺序保持不变。
- 审核工作台菜单项增加待审核数量数字角标：数据来自 `listFinanceApplications(status=pending)` 的 total，壳挂载/路由切换/组织切换/30 秒轮询刷新，仪表盘与审核工作台刷新数据时同步更新，数量为 0 不渲染。
- 审核工作台「待我处理」页签计数与角标共用 `src/layouts/review-badge.ts` 的响应式状态。
- 角色权限页管理员列始终全选且复选框禁用，不可裁剪管理员权限。
- 修正仪表盘待审核列表请求的非法 pageSize（1/5 不在契约白名单），保证待审核统计能正常取数。
- 更新受影响单测与 E2E：target-shell 顺序、sidebar-order、menu-permissions、roles-permissions、新增 workbench-nav-badge.e2e.ts 与 review-badge.test.ts。

## 关键决策

- 「工作台」分组只放 owner 指定的三项，其余既有菜单不重组，避免破坏目标站既有顺序断言。
- 角标只对可见审核工作台的角色（管理员、财务）请求；管理员权限在契约、前端页面与后端接口三层保持一致。

## 遇到的问题

- 既有 ia-routes 单测未包含「产品类别」、roles-display 单测沿用了计调旧数据范围 own，两处为仓库既有漂移，已按当前契约/路由修正。
- `@playwright/test` 1.64.1 与顶层 playwright 1.60.0 混用会导致 test() 收集失败，需用 `node node_modules/@playwright/test/cli.js test` 运行。

## 下一步计划

- 在已应用数据库迁移的环境验证 20261230000002_admin_all_permissions.sql 后，用管理员账号实测审核通过/驳回全流程。
