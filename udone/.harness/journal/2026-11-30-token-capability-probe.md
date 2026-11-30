# 用三条只读探针把「token 到底能调什么」问死

日期：2026-11-30 17:4x
卡片：计划内 21 项全勾。本单元处理 §9.1 剩下的那一格 —— 生产库缺 60 个迁移，
上一轮卡在 `403 Missing required permission(s): database_migrations_read`。

## 1. 为什么这轮不直接「等用户换 token」

上一轮的结论是「token 有效但没勾权限，让用户重建一个」。这个结论**可能是错的**，而且如果错了，
用户照着做一遍还是红，等于又浪费他一轮。两种可能都成立：

- **A** 用户手上的 token 是可以改权限的（Supabase 新版 access token 按权限勾选）⇒ 重建能解决；
- **B** 用户手上的 token 是旧式全权限 token 之外的另一种（或勾选界面里根本没有这两项）
  ⇒ 重建也解决不了，得换机制。

区别在于「有没有第二条传输方式」。Management API 里除了 `database/migrations`，还有一个
`POST /database/query`（直接执行 SQL）。如果 token 有 `database_write`，那就可以绕过迁移接口：
读 `supabase_migrations.schema_migrations` 做差集 → 逐条执行 SQL 并自己补写历史行。
**这条路能不能走，决定了要不要用户去动账号。**

## 2. 做法：一个只会读的探针

新增 `udone/scripts/db/probe-token.mjs`，workflow 加 `mode=probe`。对三个端点各打一次：

| id | 请求 | 干什么用 |
| --- | --- | --- |
| `project` | `GET /v1/projects/{ref}` | token 是否有效（基线） |
| `migrations-read` | `GET /v1/projects/{ref}/database/migrations` | 现有脚本的差分依据 |
| `query` | `POST /v1/projects/{ref}/database/query`，语句固定 `select 1 as ok` | 备用传输 |

唯一的 POST 语句是 `select 1`，不写任何数据；单测里还专门断言「除 query 外不许有非 GET 探针」，
防止以后有人往探针里加写操作。

## 3. 结果（run `46393034526`，`8009119`）

```
  OK   200  project          token 是否有效（能读项目元数据）
  FAIL 403  migrations-read  列迁移历史（apply-migrations 的差分依据）（缺 database_migrations_read）
  FAIL 403  query            直接执行 SQL（迁移的备用传输方式）（缺 database_read）
结论：两条路都走不通：需要换一个勾了 database_migrations_read/write 的 token。
```

这就是**可证伪的定论**：当前 token 只能读项目元数据，`database_read` 都没有 ⇒
既读不了 PostgREST 之外的东西，也执行不了 SQL。**不存在我能用的旁路**，
生产迁移确实只剩「用户换 token」这一个动作。

顺带否掉一条本来打算试的路：直接连 `db.<ref>.supabase.co:5432` 需要数据库密码（只在控制台可见），
pooler 连接串同样要密码；脚本拿不到，也不该去找。

## 4. 有意不做

- **没有实现 query 传输的 apply**：探针证明 `database_read` 都没有，写了也跑不了，
  属于给一条走不通的路预先写代码。
- **没有触发 `mode=apply`**：token 连读都不行，apply 必然 403；且生产 DDL 是用户红线，
  按下 apply 的那一下应是他本人（或他明确点头）。
- **没有重跑 pgTAP / 单测全集 / HTTP 集成**：本轮只新增一个诊断脚本与一个 workflow 输入，
  没碰数据库、服务端、契约。定向门禁：`probe-token.test.mjs` 6 用例通过、eslint 0、
  prettier（含根 YAML）全过。

## 5. 下一轮判据

先看 secret 有没有变（`mode=probe` 一条命令即可，约 30 秒）：

- `migrations-read` 变 OK ⇒ 直接 `mode=dry-run` → `mode=apply`，然后核对线上 61 条、
  PostgREST 表从 4 张到 72 张，删掉 backlog §9.1。
- 仍 403 ⇒ **不要重复跑探针**，只回一句「等 token」，本自动化可以暂停。
