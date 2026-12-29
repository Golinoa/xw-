# 按角色隐藏无权菜单与入口

日期：2026-12-29

## 今日完成

- 调研 `target-shell.vue` 侧栏硬编码 27 项未按角色过滤、`authStore.accessCodes` 恒为空、路由无 `meta.authority` 导致所有角色可见所有页面；按 `@erp/contracts` 的 `ROLE_AUTHORIZATION` 与岗位职责建立统一 `src/router/route-access.ts` 页面访问矩阵。
- `target-shell.vue` 新增 `visibleNav` 按权限过滤菜单并隐藏空分组；`router/guard.ts` 对无权限 URL 直接跳 `/error/403`；`store/auth.ts` 把角色权限展开进 `accessCodes`；`users/roles` 页面 `canRead` 收紧到 `member.manage` / `settings.manage`。
- 工作台快捷入口、待审核卡片、CRM 卡片、经营分析入口、风险行与通知抽屉跳转统一按权限过滤。
- 后端 `GET /api/organizations/:id/role-permissions` 增加 `settings.manage` 权限校验及单测。
- 新增 `src/router/route-access.test.ts` 与 `e2e/menu-permissions.e2e.ts`，并同步更新受 403 守卫影响的 E2E 断言。

## 关键决策

- 菜单/守卫/快捷入口共用 `route-access.ts` 一份矩阵；只读展示权限（如销售 `guide.read` / `route.read`）不自动暴露管理菜单。
- 详情矩阵与依据见 `udone/.harness/journal/2026-12-29-hide-unauthorized-menus.md`；对财务保留客户/供应商只读核对页与导游报账。

## 遇到的问题

- 首次 CI E2E 有 4 条新角色用例因多次整页直连在 60s 超时，3 条旧用例仍断言页内无权限提示；已收敛代表直连路径、加 120s 超时并更新旧用例，CI 复跑全绿。
- 本地 `admin-clean` 缺 `@supabase/supabase-js` 以及既有单测基线失败仍在；CI Typecheck/Lint/Build/全量 E2E 通过。

## 下一步计划

- 等 owner 确认菜单矩阵后发版；若需租户自定义角色权限覆盖即时影响菜单，需后端上下文下发生效权限集合。
