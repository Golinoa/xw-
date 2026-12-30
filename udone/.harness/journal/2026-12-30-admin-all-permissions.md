# 管理员全权限与审核角标数据接口

## 今日完成

- 新增迁移 `supabase/migrations/20261230000002_admin_all_permissions.sql`：
  - 清理历史 admin 角色权限覆盖；
  - `has_permission` 对启用的 admin 无条件通过；
  - `get_current_auth_context` / `get_role_permissions` 对 admin 返回权限目录全量；
  - `set_role_permissions` 写入 admin 时忽略传入并清除 admin 覆盖。
- 角色权限 API（`apps/api/src/modules/role-permissions/routes.ts`）读写均把 admin 规范化为全量权限并 dataScope=all。
- 补充 role-permissions routes 测试：账号矩阵返回 admin 全权限、写入 admin 被强制为全权限。

## 关键决策

- 管理员全权限以数据库鉴权链路为准（has_permission / auth context / role permissions），API 再做一层规范化兜底；前端角色页只做展示锁定。
- 管理员权限不依赖租户覆盖，避免出现财务可审、管理员被 403 的倒挂。

## 遇到的问题

- `pageSize=1` 不符合列表契约白名单，角标计数改用 `pageSize=15`，只消费响应里的 total。

## 下一步计划

- 部署迁移并用真实管理员账号回归审核通过/驳回与角色权限保存流程。
