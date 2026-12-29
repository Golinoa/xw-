# 员工账户管理闭环（用户管理调研与实现）

日期：2026-12-29　分支：`feat/user-management-closed-loop`（基于 main 1d501a8）

## 今日完成

### 一、调研发现（缺口清单）

对照 `udone/apps/api/src/modules/members`、`organization-service`、`supabase/migrations`（identity / permissions_and_member_lifecycle / role_split / login_identifier / member_profile_and_invitation_admin）与 `admin-clean` 用户页，现状缺口：

1. **创建不闭环**：唯一入口是 `POST /api/organizations/:id/invitations`（先发邀请邮件，失败时降级生成随机密码）。管理员不能指定邮箱 + 初始密码直接建号；`/users` 页只有「邀请新成员」，工作台 `MemberManagementPanel` 也是发邀请；`createInvitation` 依赖 Auth Admin invite/recover 链路。
2. **列表/搜索/查看缺字段**：成员列表 `listMembers` 只查 `organization_members` + `list_member_display_names`，没有邮箱、加入时间；页面无法按邮箱搜索，也没有查看详情入口。
3. **删除缺失**：没有删除成员接口/RPC/页面按钮；`organization_members` 也没有软删除标记。直接硬删 `auth.users` 会被大量 `ON DELETE RESTRICT` 外键（订单/客户/附件/收款等）拒绝，还会丢掉审计中的操作人姓名。
4. **重置密码缺失**：管理员不能给员工重置密码；员工只能走 Supabase 重置邮件，而业务明确不走邮件验证码。
5. **禁用/启用只改成员行**：成员停用后 API 已拒绝（Worker verifier + RLS 都只认 active），但 Auth Admin 侧无封禁，密码登录仍会成功并进入「尚未加入公司」状态，体验上不闭环。
6. **同名邮箱重建阻塞**：若软删后 Auth 账号仍在，同一邮箱再创建会被 Auth `email_exists` 挡住。
7. **前端与契约限制**：`organizationMemberSchema` 无 email/createdAt；页面注释与语言包都写明「没有邮箱与创建时间、没有用户 CRUD」；邀请接口与页面耦合。

### 二、实现方案（最小完整闭环）

**数据库（`supabase/migrations/20261229000001_member_account_closed_loop.sql`）**
- `organization_members` 增加 `deleted_at` / `deleted_by`（`ON DELETE SET NULL`）及约束 `deleted_at IS NULL OR status = 'disabled'`；软删除=状态置 disabled + 写删除时间/人，历史业务外键不断链。
- 更新 RLS：`organization_members_select_current_org` 与 `organization_members_select_self` 的当前组织分支都增加 `deleted_at IS NULL`（两条 permissive 策略是 OR，必须一起改）。
- 新增 SECURITY DEFINER RPC（固定 `search_path=''`，校验 `current_organization_id()` 与 `member.manage`/`organization.read`，跨组织一律 42501）：
  - `list_organization_member_accounts` / `get_organization_member_account`：返回成员、显示名、角色、状态、加入时间；**邮箱仅 member.manage 可见**（否则 NULL，API 层省略字段）；过滤软删除成员。
  - `create_organization_member_account`：创建或重新启用本组织成员行、写显示名与 `member.account_created` 审计；已存在未删除成员报 23505。
  - `find_reclaimable_member_account`：邮箱冲突时只允许回收「本组织已软删除且没有其他组织有效成员关系」的账号，避免跨组织抢账号。
  - `soft_delete_organization_member`：禁止删自己；禁止删除最后一名启用管理员；写 disabled/deleted_at/deleted_by 与 `member.deleted` 审计。
  - `record_member_password_reset`：重置密码后的审计落点（metadata 为空，密码永不落审计）。
- 更新既有 RPC：`update_organization_member`、`set_member_display_name` 对软删除成员按 P0002 处理，最后管理员计数排除 deleted；`accept_organization_invitation` 重激活时清空删除标记。

**API 与契约（`packages/contracts` + `apps/api`）**
- 契约 `members.ts`：新增 `MEMBER_PASSWORD_MIN_LENGTH=8`、`createOrganizationMemberRequestSchema`（email 归一+password+role+可选 displayName）、`resetMemberPasswordRequestSchema`；`organizationMemberSchema` 增加可选 `email`、`createdAt`；新增创建/详情/重置/删除回执 schema。
- `routes.ts` 新增 4 条端点：`createMember`（POST `/api/organizations/:id/members`，201）、`getMember`（GET 同路径 `/:userId`）、`resetMemberPassword`（POST `/:userId/reset-password`）、`deleteMember`（DELETE `/:userId`）；均沿用成员管理权限、组织头三方一致校验与 `respond()` 出参校验。
- `member-service.ts`：Auth Admin（service_role）建号 `email_confirm:true`（不发送邮件/验证码）；创建失败/成员写入失败做补偿删除或重新封禁；邮箱冲突走可回收校验；重置密码先经 RPC 校验目标再改密并记录审计；删除走软删并把 Auth 用户封禁（`ban_duration=876000h`）；启用/编辑状态同步解除/设置封禁。禁用/删除的数据库状态仍是访问控制权威，Auth 同步失败只记日志不回滚。
- `organization-service.ts`：`listMembers` 改为一次 `rpc/list_organization_member_accounts` 取齐邮箱/显示名/加入时间，并在 API 层省略 NULL 字段。
- 错误码：`MEMBER_EMAIL_IN_USE`、`MEMBER_SELF_DELETE`、`MEMBER_PASSWORD_REJECTED`；`api-client.ts` 补中文文案映射。

**前端（`admin-clean/apps/web-antd`）**
- `/users` 页改造成员工账户管理：列表显示姓名/邮箱/角色/状态/加入时间；关键词支持姓名/邮箱/用户 ID；新增「新增员工账户」弹框（邮箱、姓名、角色、初始密码+确认，本地校验 8 位与两次一致）；行内「查看」「编辑」「重置密码」「停用/启用」「删除」；删除对当前登录管理员禁用并二次确认；详情弹框调用 `getMember`；不再展示邀请入口与邀请记录（旧邀请接口保留兼容）。
- 工作台 `MemberManagementPanel` 同步改为直接创建邮箱+初始密码的快捷面板。
- 登录页说明改为管理员创建账号；公共语言包补齐新文案（中英同步）；`users-display.ts` 搜索支持邮箱，新增 `validateMemberPassword`、`isSelfMember`。
- 测试：Udone 单测/契约/pgTAP/集成；前端纯逻辑单测与 Playwright E2E（契约桩）。顺手移除 4 个既有语言包文件的 BOM，并补齐 `common.save` 与 `workbench.roleMetrics.*` 嵌套键（原本 `$t` 引用解析失败，导致语言包测试红）。

### 三、改动文件

- 迁移：`udone/supabase/migrations/20261229000001_member_account_closed_loop.sql`
- 数据库测试：`udone/supabase/tests/member_account_closed_loop.sql`（36 条断言）
- 契约：`udone/packages/contracts/src/{members,errors,routes}.ts` + 对应测试
- API：`udone/apps/api/src/modules/members/{member-service,routes}.ts`、`udone/apps/api/src/services/organization-service.ts` + 测试
- 集成测试：`udone/tests/integration/member-accounts.test.ts`；本地 Auth 替身扩展：`udone/scripts/db/local-auth.mjs`、`local-auth.test.mjs`、`local-db.mjs`
- 生成物：`udone/.harness/docs/generated/db-schema.md`（129 迁移）、`udone/scripts/known-unused.txt`（登记 4 条保留的旧邀请端点）
- 前端：`admin-clean/apps/web-antd/src/views/users/{index.vue,users-display.ts,users-display.test.ts}`、`views/workbench/member-management-panel.vue`、`store/auth.ts`、`lib/api-client.ts`、`views/_core/authentication/login.vue`、中英语言包（basic-system/shell/common/workbench/settings-pages）、`e2e/users-accounts.e2e.ts`

### 四、验证结果（本轮实测）

| 验证 | 结果 |
| --- | --- |
| `corepack pnpm typecheck`（udone） | 通过 |
| `corepack pnpm lint`（udone） | 通过（eslint + css token） |
| `corepack pnpm format:check`（udone） | 通过 |
| `corepack pnpm exec vitest run --coverage`（udone） | 176 文件 / 3016 用例全通过；本次改动文件覆盖 100%；全仓覆盖率阈值仍因基线既有未覆盖文件（product-categories、order-modify、reports 等，非本次引入）未达 100%：lines 98.97% / branches 98.51% / statements 98.8% / functions 98.46% |
| `corepack pnpm schema:generate` / `schema:check` | 通过（129 migrations） |
| `node scripts/db/local-db.mjs verify` | 71 个 pgTAP 文件全部通过（新增 36/36） |
| `node scripts/db/local-db.mjs http`（全量 HTTP 集成） | 38 文件 / 488 用例全通过；新增 `member-accounts.test.ts` 用真实 PostgREST + RLS + 本地 Auth 替身走完：创建→员工真实登录→列表/权限→编辑角色→重置密码（旧密失效/新密可用）→禁用（登录失败/旧会话 401）→启用→软删除（列表消失/详情 404/登录失败）→同邮箱重建；响应与审计不含密码 |
| `pnpm api:coverage` / `contract:coverage`（udone） | 273/273 实现、死端点 8 条全部有原因、契约测试覆盖 273/273 |
| `admin-clean` typecheck | 通过（vue-tsc） |
| `admin-clean` 改动文件 eslint | 通过；新建/重写文件（users/index.vue、member-management-panel.vue、e2e）符合 oxfmt；5 个既有小文件保留基线风格（基线本身不符合当前 oxfmt 配置，未做全文件重排） |
| `admin-clean` 前端单测（users + 语言包 + login-error） | 5 文件 / 134 用例通过；`users-display.ts` 覆盖 100% |
| `admin-clean` 全量单测 | 1745 passed / 5 failed（5 条为既有基线：docs 未收录 `/product-categories`、roles 测试仍期望 departure=own、ia-routes 未列「产品类别」、附件政策默认值仍断言 10MB/4 类型、lead-settings 附件默认值同源；与本次改动无关） |
| `admin-clean` 新 E2E `e2e/users-accounts.e2e.ts` | 通过：新增→查看→编辑（资料+角色）→重置密码→停用→启用→删除，且断言请求体与密码不出现在列表响应 |
| `admin-clean` 全量 lint:check / format:check | 未作为本次通过项：全仓基线已有 438 条既有 eslint 规则错误与既有文件 oxfmt 格式差异；本次改动文件单独 eslint 通过，新建/重写文件 oxfmt 通过 |

## 关键决策

- 不做邮箱/短信验证码与邀请链接：新账号由 Auth Admin 直接建号 `email_confirm=true`，管理员写邮箱+初始密码并线下转交。
- **删除采用软删除**：`organization_members.deleted_at` + 状态 disabled；不硬删 `auth.users`，因为大量业务外键为 `ON DELETE RESTRICT`，且审计/订单需要保留操作人。Auth 用户被封禁而非删除；同邮箱重建复用原 user id（保持历史数据不丢）。
- **邮箱可见性按权限收紧**：只有 `member.manage` 能看到邮箱；普通 `organization.read` 成员只看到状态/角色/显示名（集成测试与 pgTAP 均覆盖）。
- **邮箱冲突只回收本组织软删除且无其他组织有效关系的账号**；其他情况回 `MEMBER_EMAIL_IN_USE`，避免管理员借创建账号重置其他公司账号密码。
- 邮箱作为登录标识创建后不可在编辑弹框修改；需要换邮箱 = 删除后新建（页面上有只读提示）。
- 旧邀请 API 保留但页面入口移除，死端点门禁登记原因，避免破坏历史待接受邀请与外部调用。
- 禁用/删除时同步 Auth 封禁，但数据库成员状态是权威；Auth 同步失败只记日志不回滚已提交的成员状态。

## 遇到的问题

- 初次 pgTAP 两条失败：① 测试给销售 override `member.manage` 后误用 finance 身份断言，已改为降为 sales 的 admin2 身份；② 只改 `organization_members_select_current_org` 仍能读到软删除行，定位为 `select_self` 策略的当前组织分支是 OR 关系，补齐两条策略的 `deleted_at IS NULL`。
- 重置密码审计首次集成测试报 42501：服务端调用 `record_member_password_reset` 漏传 `organizationId` 头，导致 `current_organization_id()` 为空；已补第 5 个参数并在单测断言 `X-Organization-ID`，集成复测无告警。
- 前端 E2E 遇到 Ant Design 两字中文按钮可访问名自动插入空格（「查 看」「编 辑」「停 用」「保 存」），测试改用正则匹配；弹框内容关闭后保留在 DOM，改用 `toBeHidden()`。
- admin-clean 语言包原有 4 个文件带 UTF-8 BOM 且存在缺失键，导致 `langs.test.ts` 基线红；顺手移除 BOM 并补齐 `common.save` / `workbench.roleMetrics.*` 嵌套键。
- admin-clean 全仓 lint/部分单测在基线即失败（与本次无关，见验证表），本次以改动文件 lint/类型/测试 + E2E 为准。

## 下一步计划

- 由 owner 验收后合并 `feat/user-management-closed-loop` 到 main 并发版（本轮未合并、未打 tag）；本机只 push 了分支（origin/github）。
- 数据库迁移需在目标环境按既有发布流程应用；旧邀请端点后续可另行评估下线。
- 既有未覆盖的前端/后端基线测试与全仓 lint 错误应另开分支处理，不混入本次需求。
- 可选增强（未在本轮范围）：管理员修改登录邮箱；批量导入员工；已有停用但未被 Auth 封禁的老账号在首次状态变更时自动对齐封禁。
