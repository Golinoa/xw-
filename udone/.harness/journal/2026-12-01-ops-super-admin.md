# 运营后台（/ops/）初始超管：先修「谁都登不进去」，再给账号

日期：2026-12-01 01:0x
触发：用户「给运营后台建立初始超管账户」。

## 1. 第一步不是建账号，是发现它根本没法登录

用现有账号打 `/api/v1/ops/auth/login`：

```
$ curl -X POST .../api/v1/ops/auth/login -d '{"email":"admin@udone.app","password":"<correct>"}'
{"code":"INTERNAL_ERROR","message":"The operator directory is unavailable"}   # 503
```

不是"账号不存在"（那是 403 `An active operator account is required`），而是**读不到运营人员目录**。
根因：Worker 访问 ops 表要发 `Accept-Profile: ops`，而**线上项目只暴露了 `public` / `graphql_public`**：

```
$ curl -H "Content-Profile: ops" .../rest/v1/permissions
{"code":"PGRST106","message":"Invalid schema: ops","hint":"Only the following schemas are exposed: public, graphql_public"}
```

`supabase/config.toml` 里写的是 `schemas = ["public","graphql_public","ops"]` —— 本地对、
线上没对齐。所以运营后台**从上线起就没可用过**，跟有没有账号无关。

## 2. 第二个发现：权限目录与角色早就在迁移里种好了

我一开始从代码里爬出 37 个权限码，准备自己落一份目录。先跑只读检查，线上报回来：

```
现状：权限 39 条 / 角色 6 个 / 其中超管已授权 39 项 / 账号 1 个 / 运营记录 0 条
```

`20261030000003_ops_identity.sql` 里已经有 38 条权限 + 6 个预置角色（`platform_admin` /
`sales_ops` / `finance_ops` / `delivery_ops` / `support_agent` / `ops_viewer`），
`platform_admin` 是 `cross join` 拿满全部动作码的。线上 39 条是因为后续迁移又加了一条。

**我那份 37 条目录是错的**：既是第二份真相，又比线上少（我漏了 `ticket.close` 等）。
所以脚本改成只引用预置角色，不创建权限、不创建角色；角色不存在直接抛错。

## 3. 最终动作（两条，都幂等）

1. `PATCH /v1/projects/{ref}/postgrest`：`db_schema` = `public,graphql_public,ops`，改完回读确认。
2. 两条 INSERT：`ops.operators`（status=active）、`ops.operator_roles`（绑 `platform_admin`，
   `granted_by` 指回自己 —— 第一个超管只能自己批自己）。

## 4. 端到端验证

| 检查 | 结果 |
| --- | --- |
| `POST /api/v1/ops/auth/login` | **200**，返回 accessToken |
| `GET /api/v1/ops/session` | roles=`[{code:platform_admin, name:平台管理员}]`，**permissions 39 项** |
| `GET /api/v1/ops/overview` | 200，带真实统计（`activeCusto…`） |
| `GET /api/v1/ops/operators` | 200，列表里有 admin@udone.app |
| `GET /api/v1/ops/permissions` | 200，39 条目录 |
| `GET /ops/` | 200 |

## 5. 没做 / 注意

- **没有把运营账号和租户管理员拆开**：`admin@udone.app` 同时是「云策教务」的 admin 和平台运营
  `platform_admin`。初始阶段图省事；要分开就再建一个 auth 账号重跑脚本（`OPS_ADMIN_EMAIL` 环境变量）。
- **没有写 ops 审计**：`ops.audit_events` 要求 `actor_operator_id`/`actor_user_id` 至少一个来源，
  而这次是以 postgres 身份直插（没有 auth.uid()）。开通动作本身没有审计行，记录在本文件里。
- **暴露 `ops` schema 是设计所需**，不是临时放开：`config.toml` 本来就这么配，且 ops 每张表都
  开了 RLS + 策略。副作用是 `anon` 也能"看见"这些表名，但读不到行。
- 脚本留给以后：`node scripts/db/ops-bootstrap.mjs [--apply]`，workflow
  `.github/workflows/bootstrap-ops-admin.yml`（dry-run / apply 两档）。
