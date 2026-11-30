# 迁移 workflow 的执行路径是坏的：端点根本不存在

日期：2026-11-30 15:4x
卡片：业务清单已全勾，本单元处理 §9.1「生产库缺 60 个迁移」里被当成「用户凭据阻塞」的那一半。

## 1. 起点是一个被误读的失败

11-30 两次「Apply database migrations」run（`46348233286`、`46356853830`）都在第一步红，
日志原文只有一句：

```
Trying Management API for database connections...
Management API did not yield a connection string; falling back to SUPABASE_DB_URL secret.
::error::无法获取数据库连接串。请在 Supabase 控制台 ... 填入 GitHub secret SUPABASE_DB_URL
```

计划里当时把它记成「token 权限不足 / 得让用户填数据库密码」。**这个结论是错的**，而且它会把
一个自造的错误当成外部阻塞，一直挂着。

## 2. 真因：那个端点不存在

拉 Supabase Management API 的官方 OpenAPI（`https://api.supabase.com/api/v1-json`）看路径清单，
`database` 段只有：

```
/v1/projects/{ref}/database/migrations      (GET 已应用列表 / POST 应用一条 / PUT 只登记 / DELETE 回滚)
/v1/projects/{ref}/database/query           (POST 执行 SQL)
/v1/projects/{ref}/database/context
/v1/projects/{ref}/config/database/{pooler,pgbouncer,postgres}
/v1/projects/{ref}/database/backups/*
```

**没有 `/database/connections`。** 上一版 workflow 调的正是它，返回 404（`{"message":...}`），
`jq` 取不到 `.connection_string`，于是必然走到「拿不到连接串」那条错误分支。
也就是说：不管用户填不填密钥，那条路都走不通 —— 红的原因在代码里，不在凭据上。

而 `POST /v1/projects/{ref}/database/migrations` 的请求体是 `{query, name, rollback?}`，
语义就是「应用一条迁移」（会写进 `supabase_migrations.schema_migrations`），
跟 `supabase db push` 的结果一致，**但不需要数据库密码**。

## 3. 改了什么

- 新增 `udone/scripts/db/apply-migrations.mjs`：
  - 读 `supabase/migrations/*.sql`，文件名必须是 `<14 位版本号>_<小写名>.sql`，否则直接报错
    （命名不合规的 `.sql` 如果静默跳过，就是「少应用一条但显示成功」）；
  - `GET` 线上已应用版本 → 差集 = 待应用；线上有本地没有的版本单独告警（说明仓库落后）；
  - `--dry-run`：只打印待应用清单，不发写请求；
  - `--apply`：按版本号升序逐条 `POST {name, query}`，带 `Idempotency-Key=<版本号>`；
    任一条失败立即停并报「已成功 N/M 条」，修好后重跑从断点继续；
  - 全部完成后**重新拉一次线上列表复核**，防止「HTTP 2xx 但历史没写进去」被当成功。
- 新增 `udone/scripts/db/apply-migrations.test.mjs`，11 条用例。
- 重写 `.github/workflows/apply-db-migrations.yml`：删掉 `supabase/setup-cli` 与
  `db push` 两步（连同那条 Node20 弃用告警），改为 setup-node 24 + 直接跑脚本；
  action 按仓库惯例钉 SHA。
- 更新 `Docs/superpowers/plans/2026-10-29-business-completion-backlog.md` §9.1：
  把「需要用户提供数据库密码」改成「执行路径已修好，只剩按下 apply」。

## 4. 验证证据

| 证据 | 结果 |
| --- | --- |
| 新增单测 | `scripts/db` + `tests/tooling` **6 文件 / 47 用例**全过 |
| 端点存在性（可证伪） | 假 token 打 `/database/migrations` → **HTTP 401 `{"message":"JWT could not be decoded"}`**；旧路径 `/database/connections` 是 404 ⇒ 路径选择正确，不是「换个 404 而已」 |
| CLI 接线 | 无 token 时退出码 **1** 且打印 `::error::缺少 SUPABASE_ACCESS_TOKEN`（不是静默 0） |
| lint | `eslint scripts/db/apply-migrations*.mjs` 0 条 |
| 格式（CI 口径） | 三个改动文件 prettier `--check` 全过（根 YAML 走默认配置 = 双引号） |

未跑 pgTAP / HTTP 集成 / 全量单测：本单元没有 DB 迁移、服务端、契约改动，按「门禁分级」
只跑受影响模块。typecheck 同理（改动全是 `.mjs` / `.yml` / `.md`）。

## 5. 没做什么，以及为什么

- **没有触发 workflow，更没有按 apply。** 生产库 DDL 属于用户红线（禁止编辑生产库），
  本轮只做到「按下 apply 不会在第一步就红」。
- **没有保留 `SUPABASE_DB_URL` 回退路径。** 保留它等于留一条「要用户去翻数据库密码」的岔路，
  而正解不需要密码；token 若真失效，报错会明确说 401/403，让用户换 token 就行。
- **没有改成 `supabase link` + `db push`。** 那条路仍然要 DB 密码，且 `link` 在缺
  `api_gateway_keys_read` 权限时会失败 —— 比现在这条路多两个外部条件。
- **没有做「迁移内容体检」**（比如扫 `drop table` 拦下来）。61 个迁移里有正当的 drop/alter 改写，
  启发式规则会误杀；安全边界由「只提交仓库里已 review 过的迁移原文 + 只做差集」保证。

## 6. 留给下一轮

用户侧一次性动作：确认 `SUPABASE_ACCESS_TOKEN` 有效 → Actions 跑 `mode=dry-run` 核对清单
→ `mode=apply`。此后 60 条迁移会补上，§9.1 可整节关掉。
若 dry-run 阶段就报 403（token 无 migrations 权限），才需要重新生成 token —— 这是唯一可能的凭据问题。
