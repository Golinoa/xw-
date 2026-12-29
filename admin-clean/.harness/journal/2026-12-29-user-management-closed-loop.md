# 员工账户管理闭环（前端）

日期：2026-12-29　分支：`feat/user-management-closed-loop`

## 今日完成

- 用户管理页 `/users` 改成员工账户增删改查：新增员工账户（邮箱 + 初始密码 + 确认密码 + 姓名 + 角色，不发邀请/验证码）、列表（姓名/邮箱/角色/状态/加入时间）、关键词（姓名/邮箱/用户 ID）+ 角色/状态筛选、查看详情、编辑姓名/角色/状态、重置密码、停用/启用、软删除；删除按钮对当前登录管理员禁用并二次确认。
- 契约消费新增 `createMember` / `getMember` / `resetMemberPassword` / `deleteMember`；`OrganizationMember` 新增可选 `email` / `createdAt`（邮箱仅后端对有 member.manage 的调用方返回）。
- 工作台 `MemberManagementPanel` 改为直接创建员工账户（邮箱+初始密码+姓名+角色），不再发起邀请。
- 登录页文案改为管理员直接创建账号；`api-client` 新增 `MEMBER_EMAIL_IN_USE` / `MEMBER_SELF_DELETE` / `MEMBER_PASSWORD_REJECTED` 中文映射。
- 中英语言包同步新增用户管理/工作台文案；修复既有语言包 4 个文件 BOM 与 `common.save`、`workbench.roleMetrics.*` 缺失键。
- 新增纯逻辑测试（邮箱搜索、密码校验、self 删除判断）与 Playwright E2E `e2e/users-accounts.e2e.ts`。

## 关键决策

- 页面不再展示邀请入口与邀请记录，旧邀请后端接口保留兼容；`known-unused.txt` 在 udone 侧登记。
- 用户名/邮箱作为登录标识创建后不可改：编辑弹框只读展示邮箱，换邮箱走删除后重建。
- 表单在提交前本地校验 8 位最小密码与两次一致（与契约 `memberPasswordSchema` 对齐），服务端仍做权威校验。
- 删除为软删除，页面提示历史数据保留、同邮箱可重新创建。

## 遇到的问题

- Ant Design 两字中文按钮可访问名会自动加空格（「查 看」「编 辑」等），E2E 用正则匹配。
- 详情弹框关闭后 DOM 仍保留，E2E 用 `toBeHidden()` 断言。
- admin-clean 全量 `lint:check`、格式门禁与全量单测存在既有基线失败（与本次无关）；本次改动文件 eslint、typecheck、相关单测与 E2E 均通过，新建/重写文件符合 oxfmt（5 个既有小文件保留基线风格未全文件重排）。

## 下一步计划

- 等 owner 验收后端+前端整体后合并 main。
- 既有基线单测/lint 失败另开任务处理。
