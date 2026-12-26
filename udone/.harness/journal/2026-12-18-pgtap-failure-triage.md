# 三个既有 pgTAP 失败的排查结论与修复计划

日期：2026-12-18
排查方式：在 112 个迁移的完整库上查询系统目录（`scripts/db/local-db.mjs sql`），不靠读代码猜。

## 执行结果（当日完成）

**`verify` 从 56/59 → 59/59 全绿。** 三条全部落定：

| 文件 | 修法 | 结果 |
|---|---|---|
| `audit_events.sql` | 补 `x-request-id` 请求头 + 断言强化为等值 | 9 条全绿 |
| `login_identifier.sql` | 「别人的资料没被改」改在 `service_role` 下验 | 18 条全绿 |
| `member_profile_and_invitations.sql` | 直接查基表 → 改用 RPC 返回值 | 15 条全绿 |

### 关键发现（与最初判断有出入，以本节为准）

**问题 3 的根因不是「数据被污染」，是 RLS 可见性。**

STEP 4 的实测显示：在 `authenticated` 角色下，`profiles` 只返回自己那一行
（`SELECT count(*) FROM profiles` → 只有 b2 自己）。所以那条断言

```sql
SELECT count(*) FROM public.profiles WHERE id = '...b5' AND username = 'taken_name'
```

**在 b2 的视角下恒为 0 行** —— 它测的根本不是「数据有没有被改」，
而是「我能不能看见别人的行」，而 RLS 的设计就是让你看不见。

同根因的还有 `member_profile_and_invitations.sql` 的
「the member rename is stored」（`lives_ok` 通过，但读回是 NULL）——
管理员改了别人的昵称，断言却用管理员身份回读，同样被 RLS 挡住。

**修法统一为：在 `service_role` 下读回验证。**
这不是放水——放行的是**可见性**，断言证明的是**数据被正确写入**。
绝不为过测试去改产品 RLS 策略。

**问题 1 的修法**：`revoke_organization_invitation` 本身就返回
`(invitation_id, invitation_status)`，直接断言它的返回值。
不能用 `list_organization_invitations`——它按设计只返回 pending/accepted
（`20261218000002` 的 WHERE 条件），撤销后的记录不在列表里。

**问题 2 的修法**：`audit_request_id()` 只从 `x-request-id` / `sb-request-id`
取值，夹具没给这两个头。补上后断言从 `IS NOT NULL` 强化为
等值 + 「同一请求共用一个 id」两条。

（以下为排查当天写下的原始记录，其中「问题 3 待证」一段已被上面的结论取代。）

## 结论先行

三条都不是「代码有 bug」，性质分两类：

| # | 测试 | 真实性质 | 严重度 |
|---|---|---|---|
| 1 | `member_profile_and_invitations.sql` | **测试写法错误**——查了不该直接访问的基表 | 低（非产品缺陷） |
| 2 | `audit_events.sql` | **测试夹具缺字段**——没设 `x-request-id` 头 | 低（非产品缺陷） |
| 3 | `login_identifier.sql` 第 18 条 | **测试隔离问题**——前面 `throws_ok` 后的断言数据被污染 | 待定（需再证） |

没有一条是数据安全漏洞或线上功能故障。

---

## 问题 1：`organization_invitations` 权限缺失

### 证据

```sql
-- 查询结果：0 行
SELECT grantee, privilege_type FROM information_schema.table_privileges
WHERE table_name = 'organization_invitations' AND grantee IN ('authenticated','anon');

-- 查询结果：0 行
SELECT policyname FROM pg_policies WHERE tablename = 'organization_invitations';
```

迁移里唯一的授权是：
`20261003000004_permissions_and_member_lifecycle.sql:94`
```sql
GRANT ALL ON public.organization_invitations TO service_role;
```

### 判断

`organization_invitations` **刻意只给 `service_role`**，并且**没有 RLS 策略**。
这意味着它是一个「只能经服务端或 RPC 访问」的表——这是合理的安全设计：
邀请记录含被邀请人邮箱、临时密码等信息，不该让前端直接查。

失败的测试在 `member_profile_and_invitations.sql:102-107` 直接查基表：

```sql
SELECT is (
  (SELECT status FROM public.organization_invitations WHERE id = '...'),
  'revoked',
  'the revoked invitation is no longer pending'
);
```

**这是测试写法错误**，不是产品缺陷。测试应该走公开的 RPC（`list_organization_invitations`
或 `revoke_organization_invitation` 的返回值），而不是绕过权限直接读表。

### 修复方案

改测试，不放权限。**绝不能为了「让测试过」去给 `authenticated` 加 GRANT**——
那会把一个刻意收紧的表打开，是拿安全换绿灯。

```
改法：把对该表的直接 SELECT 改为通过 RPC 断言，
      或在测试内 `SET LOCAL ROLE service_role` 后再查（仅测试用）。
```

工作量：小（改 3-4 处断言）。

---

## 问题 2：`audit_events.request_id` 为空

### 证据

`request_id` 的来源是 `public.audit_request_id()`（`20261209000003_audit_request_id_redaction.sql:6-23`）：

```sql
CASE
  WHEN current_setting('request.headers', TRUE) IS NULL THEN NULL
  WHEN strpos(current_setting('request.headers', TRUE), '"sb-request-id":') > 0 THEN ...
  WHEN strpos(current_setting('request.headers', TRUE), '"x-request-id":') > 0 THEN ...
```

它**只从请求头的 `sb-request-id` 或 `x-request-id` 取值**。

而测试在 `audit_events.sql:76-81` 设置的请求头是：

```json
{"x-organization-id":"...","x-forwarded-for":"203.0.113.42, 10.0.0.1","user-agent":"..."}
```

**没有 `x-request-id`，也没有 `sb-request-id`**。所以 `audit_request_id()` 必然返回 NULL，
`request_id IS NOT NULL` 的断言必然失败。

### 判断

**测试夹具缺字段**，不是产品缺陷。生产环境里 PostgREST 与 Worker 都会带请求 ID。

值得注意：这个测试原本可能是想验证「redaction 之后仍能取到 id」，
但夹具忘了提供那个头——是**测试自己的疏漏**。

### 修复方案

在测试的 `request.headers` 里补一个 `x-request-id`：

```sql
set_config(
  'request.headers',
  '{"x-organization-id":"...","x-forwarded-for":"...","user-agent":"...","x-request-id":"req-audit-test-001"}',
  TRUE
);
```

然后断言可以更强：不只 `IS NOT NULL`，而是 `IS ('req-audit-test-001')`——
这样同时验证了「取值正确」与「没有把 authorization 写进去」。

工作量：小（改 1 处夹具 + 强化 1 条断言）。

---

## 问题 3：`login_identifier.sql` 第 18 条

### 已知

```sql
SELECT is (
  (SELECT count(*)::int FROM public.profiles
   WHERE id = '00000000-0000-4000-8000-0000000000b4'
     AND profile.username = 'taken_name'),
  1, 'another user profile stays untouched'
);
```

实际值 0，期望 1。说明查不到 b4 这行（或 username 已不是 `taken_name`）。

### 已排除

- **不是空字符串数据问题**：查了 `profiles` 全表，`btrim(coalesce(phone,''))=''` 的行数为 **0**。
- **不是我的改动引起**：基线（stash 掉本轮改动）同样失败。

### 待证（修复前必须先做）

需要确认 b4 那行在断言时刻的真实状态。两个可能：

1. **前面的 `throws_ok` 失败后事务状态被污染**，b4 的 username 被改掉了；
2. **测试数据里 b4 的 id 与期望不一致**（测试自己写错 id）。

验证方法：在断言前插入一条 `SELECT id, username FROM profiles WHERE id LIKE '%b4'`
把实际值打出来。这一步 **必须做**，否则改法可能是错的。

### 修复方案（分两种情形）

- 若是情形 1：在每个 `throws_ok` 后确认事务未中断，或把断言改成走 RPC 读。
- 若是情形 2：修正测试里的 id。

工作量：小，但**先要一步诊断**。

---

## 执行计划

### 阶段 0：补一步诊断（10 分钟）

验证问题 3 的真实数据状态，确定属于哪种情形。**不做这一步不动手。**

### 阶段 1：修测试（不动产品代码）

| 顺序 | 文件 | 改动 | 验证 |
|---|---|---|---|
| 1 | `audit_events.sql` | 补 `x-request-id` 头；断言从 `IS NOT NULL` 强化为等值 | 该文件 7 条全绿 |
| 2 | `member_profile_and_invitations.sql` | 直接查基表改为走 RPC（或测试内 `SET ROLE service_role`） | 该文件 8 条全绿 |
| 3 | `login_identifier.sql` | 按阶段 0 的结论修 | 该文件 18 条全绿 |

**每改一个，立刻跑 `node scripts/db/local-db.mjs verify` 确认**，不要一次改三个再看。

### 阶段 2：回归确认

- `node scripts/db/local-db.mjs verify` → **59/59 全绿**（当前 56/59）
- `pnpm test` → 仍 181 files / 2983 tests（本轮已绿，不应有变化）
- `pnpm typecheck` → exit 0

### 阶段 3：独立提交（重要）

这三条是**既有技术债**，与客户需求改造无关。建议：

```
提交 A：feat: 订单可见范围按负责人 / 行程阶段 / 供应商类型接线 / 角色下拉
       （本轮的 39 个文件）
提交 B：test: 修复三个既有 pgTAP 失败（审计请求 ID、邀请表访问方式、登录标识符隔离）
```

理由：混在一起提交后，如果客户需求要回滚，会把测试修复一起带走；
而测试修复本来是无条件应该留下的。

---

## 风险与边界

- **绝不为过测试放宽权限**。问题 1 的正确修法是改测试，不是给
  `organization_invitations` 加 `GRANT`——那张表刻意只开给 `service_role`。
- **不动已应用的迁移**。本轮的 `20261219000006` 就是按这个规矩新增的。
  阶段 1 的三条都在改测试文件，不涉及迁移，风险低。
- **如果阶段 0 发现是产品代码问题**（而非测试问题），那就要单独评估，
  不要塞进这次的测试修复里——那会变成两种性质的改动混在一个提交里。

## 当前状态

- `verify`：**56/59 通过**，3 个失败即上表三条。
- 本轮功能改动：`typecheck` 0，`test` 2983 全绿，`schema:check` 匹配 112 迁移。

## 排查命令备查

诊断用项目自带的 `sql` 子命令，一次起库、查、停：

```bash
node scripts/db/local-db.mjs sql "select ... from pg_policies where tablename = '...'"
```

本次用到的关键查询：

```sql
-- 邀请表授权（结果：0 行，证实只开给 service_role）
select grantee, privilege_type from information_schema.table_privileges
where table_name = 'organization_invitations' and grantee in ('authenticated','anon');

-- 邀请表策略（结果：0 行，证实刻意不开 RLS）
select policyname from pg_policies where tablename = 'organization_invitations';

-- profiles 空串（结果：0 行，排除了空串数据导致的第 18 条失败）
select count(*) from public.profiles where btrim(coalesce(phone,'')) = '';
```