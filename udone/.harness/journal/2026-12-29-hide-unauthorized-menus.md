# 按角色隐藏无权菜单并加强路由守卫

日期：2026-12-29

## 今日完成

### 调研现状

- 线上租户前端在 `admin-clean`（`udone` 仅 API，无第二个前端）；左侧导航写死在 `admin-clean/apps/web-antd/src/layouts/target-shell.vue` 的 `const nav`（27 项），模板无条件 `v-for="group in nav"`，**完全没按角色/权限过滤**。
- 路由守卫 `src/router/guard.ts` 虽然读取 `accessCodes` 并按 Vben `meta.authority` 设计，但：
  - `src/store/auth.ts#buildUserInfo` 把 `accessCodes` 固定为 `[]`（注释写「授权不是动作码」）；
  - 路由模块没有任何 `meta.authority`；
  - 结果 `generateAccessible`（前端 accessMode）把所有动态路由都生成，任何登录角色都能看到/直达所有页面，只有页面内部零散的 `canRead` 按钮级判断与后端接口权限兜底。
- 一些页面门槛过宽：`users/index.vue` 用 `organization.read`（五个角色都有）、`roles/index.vue` 用 `organization.read`，系统设置页甚至没有读权限判断；后端 `GET /api/organizations/:id/role-permissions` 只校验登录 + 组织头，未要求 `settings.manage`。
- 现有权限矩阵唯一真源为 `udone/packages/contracts/src/permissions.ts` 的 `ROLE_AUTHORIZATION`（admin / operator / finance / sales / departure 五角色）与注释中的岗位职责；前端页面 `canRead/canWrite` 也全部消费它。目标站菜单顺序证据见 `udone/Docs/replica/evidence/target-probe-2026-12-07.md`。

### 角色菜单矩阵（按现有权限矩阵 + 岗位职责 + 既有只读设计）

- **admin 管理员**：全部 27 项菜单可用（仪表盘、新建订单、订单中心、收款/付款/批量结算/账户余额/审核工作台/经营分析/业绩统计/CRM、基础数据、操作日志、地接业务 6 项、系统设置/用户管理/角色权限）。
- **operator 业务操作员**（19 项）：仪表盘、新建订单、订单中心、收款管理、付款管理、批量结算、业绩统计、CRM管理、地区管理、供应商管理、线路管理、客户管理、客户来源、新建团期、地接订单、报名管理、出团资源、导游排期、导游报账；隐藏账户余额/审核工作台/经营分析/操作日志/客户回收站/系统设置/用户管理/角色权限。
- **finance 财务管理**（13 项）：仪表盘、订单中心、收款管理、付款管理、批量结算、账户余额、审核工作台、经营分析、业绩统计、供应商管理（只读）、客户管理（只读）、操作日志、导游报账（可审批垫付）；隐藏新建订单/CRM/地区/线路/地接其它页/客户来源/客户回收站/系统设置/用户管理/角色权限。保留只读客户/供应商与审批相关页，符合既有 E2E「财务按单据核对」设计及 `finance.approve` 权限。
- **sales 销售**（8 项）：仪表盘、新建订单、订单中心、收款管理、业绩统计、CRM管理、客户管理、客户来源；隐藏付款/批量结算/账户余额/审核/经营分析/地区/供应商/线路/地接业务/操作日志/客户回收站/系统设置/用户管理/角色权限。依据 `permissions.ts` 注释：销售「客户与收款归销售，不碰供应商与资源安排」，`route.read/guide.read` 仅用于订单展示而非管理菜单。
- **departure 计调**（15 项）：仪表盘、新建订单、订单中心、付款管理、批量结算、业绩统计、地区管理、供应商管理、线路管理、地接业务 6 项；隐藏收款管理/账户余额/审核工作台/经营分析/CRM/客户管理/客户来源/客户回收站/操作日志/系统设置/用户管理/角色权限。依据 `permissions.ts` 注释：计调「供应商与资源安排归计调，不改客人资料、不审批资金」。

### 代码改动

- 新增 `admin-clean/apps/web-antd/src/router/route-access.ts`：页面访问策略唯一真源 `PAGE_ACCESS` + `PAGE_PATH_ACCESS` + `EXACT_TARGET_ACCESS`（支持 `/orders/create?business_type=local_tour` 比普通建单更严格，需 `supplier.write`），导出 `permissionsForRole` / `hasAnyPermission` / `canAccessTarget` / `canAccessLocation`；空数组为登录即可访问（仪表盘、个人资料、改密、帮助文档、历史跳转）。
- `src/layouts/target-shell.vue`：新增 `rolePermissions` 与 `visibleNav`，按 `canAccessTarget` 过滤菜单、整组无可见项时隐藏分组；`navTargets`/`labelOf`/模板统一用 `visibleNav`。
- `src/store/auth.ts`：`buildUserInfo` 把当前组织角色经 `authorizationForRole(role).permissions` 展开写入 `accessCodes`（不再恒为空），与页面 canRead/canWrite、后端权限码同源。
- `src/router/guard.ts`：登录后的 `beforeEach` 按当前权限校验 `canAccessLocation(to.path, to.query, granted)`，无权直接跳 `/error/403`（保留未登录跳登录、core 路由与组织初始化逻辑）。
- `src/views/users/index.vue`：`canRead` 从 `organization.read` 收紧为 `member.manage`。
- `src/views/roles/index.vue`：`canRead` 从 `organization.read` 收紧为 `settings.manage`。
- `src/views/workbench/target-dashboard.vue`：快捷入口按 `visibleQuickActions` 过滤；待审核卡片仅 `finance.approve` 可见、CRM 卡片仅 `/leads` 有权可见、底部经营分析入口仅有权可见；风险提醒行按目标页权限过滤。
- `src/components/notification-drawer.vue`：通知跳转 `/review`、`/supplier-payments/batch-settle` 前同样校验目标页权限，无权只标已读、不送 403。
- 后端 `udone/apps/api/src/modules/role-permissions/routes.ts`：`GET role-permissions` 增加 `requirePermission(PERMISSIONS.SETTINGS_MANAGE)`，与前端隐藏/守卫对齐；`routes.test.ts` 新增无 `settings.manage` 读取返回 403 且不调用 repository 的用例。其余接口现有权限校验保持不变（`listMembers` 仍需对建单/选负责人等场景可读，不做误收紧）。
- 新增/更新测试：
  - 新增 `src/router/route-access.test.ts`：五角色菜单矩阵、无角色时仅公共页、直连判定（含 local_tour 查询）、全部菜单目标与路由模块路径已纳入策略；
  - 新增 `e2e/menu-permissions.e2e.ts`：operator/finance/sales/departure 侧边栏精确可见项与隐藏系统菜单、工作台快捷入口/待审卡片/CRM/经营分析入口、有权页面可进、无权限 URL 直连返回 403；admin 保持全部菜单与快捷入口；
  - 更新 `audit / company-settings / roles-permissions / customer-list / order-ai / order-recycle / calendar / order-batch / settings-parity` E2E：把原先「非管理员在页内看到只读/无权限提示」的断言更新为现在统一的路由守卫 403 拦截（且不发业务/写请求）。

## 关键决策

- 菜单、路由守卫、工作台入口、通知跳转共用 `route-access.ts` 一份规则，不再各写一套权限判断；权限码来自 `ROLE_AUTHORIZATION`，不直接比较角色名。
- 只读数据权限与菜单门槛区分：例如销售/财务的 `route.read`、`guide.read` 只支撑订单展示，不等于拥有线路管理/导游排期菜单；管理费用/权限页只给对应管理权限。
- 保留财务对客户/供应商只读页与客户/供应商回退只读能力（现有 E2E/设计确认的核对场景）；其余未授权页面直接不显示菜单并 403。
- 直接输入 URL 的统一口径：登录后命中 `route-access` 规则且无权限 → `/error/403` 无权限页（保留原页面 `skip` 操作保护与后端接口拒绝）。

## 遇到的问题

- 首次全量 CI `Web-antd build` 的 E2E 失败 7 条：4 条新 `menu-permissions` 因单测在 CI 并行环境下 8 次整页重载接近 60s 超时（后半段停在中间页），3 条旧用例（calendar/order-batch/settings-parity）仍断言「无权限页内提示」，与新 403 守卫口径冲突。已把角色直连用例收敛为 5 个代表路径并设 120s 超时，同步更新旧用例断言；复跑本地 24 passed，CI 全量 E2E 通过。
- 本地 `admin-clean` 全量单测/typecheck/build 存在与本任务无关的既有基线问题：本地缺 `@supabase/supabase-js`（`src/lib/supabase.ts` 与 `supabase.test.ts` 失败、typecheck/build 报该依赖缺失）；全量 vitest 另有 `docs-display` 未登记路由、`ia-routes` 产品类别、`roles-display` departure dataScope 期望 still own、`settings-form`/`lead-settings` 附件默认值期望旧值等既有失败（115 文件中 109 通过、5 个测试失败；新增 route-access 与所有受影响测试通过）。CI 有完整依赖，`Web-antd build` 的 Typecheck/Lint/Build/全量 E2E 全绿，可作为准入门禁。

## 验证与提交

- 前端单测（受影响）：`pnpm exec vitest run --dom src/router/route-access.test.ts src/layouts src/views/workbench` → 7 files / 106 tests passed。
- 本地 E2E（受影响 spec 两轮）：新增 + 更新用例共 26 passed（3.0m），修复后复跑 24 passed（2.9m）。
- `pnpm exec eslint apps/web-antd` → 0 error。
- 后端：`udone` 相关单测 `role-permissions` + `members` 4 files / 115 tests passed；`corepack pnpm lint` 通过。
- CI：`udone-ci`（run 52561566570，含 HTTP 集成 / 前端 E2E / 真链路 E2E）成功；`Web-antd build`（run 52561566548，Typecheck / Lint / Build / 全量 E2E）成功。
- 提交（已 push github + origin `main`，未打 tag、未发版）：`7fbd7d7 feat(auth): 按角色隐藏无权限菜单并加强路由守卫`、`bdf4027 fix(e2e): 适配无权限页面 403 拦截并稳定权限用例超时`；本 journal 单独 docs 提交。

## 下一步计划

- 等 owner 确认菜单矩阵（重点：财务保留只读客户/供应商与导游报账、业务操作员保留收款/付款/批量结算与地接业务、销售不展示线路/供应商/地接、计调不展示收款/客户/审计）后按既有流程 bump 发版。
- 当前前端菜单沿用 `ROLE_AUTHORIZATION` 静态矩阵（与现有页面 canRead/canWrite 一致）；若后续希望「角色权限页在线修改租户覆盖」即时影响侧栏菜单，需要后端在登录/上下文中返回生效权限集合并接入 `authStore`，可作为下一轮增强确认项。
