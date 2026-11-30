# 生产库补齐 61 个迁移：先补 DDL，再修历史版本号

日期：2026-11-30 23:2x
触发：用户换掉 `SUPABASE_ACCESS_TOKEN`（勾了 Migrations/Database 权限）后授权我直接执行。

## 1. 执行结果（一句话）

线上 61 个迁移全部应用，迁移历史 61 条与本地一一对应，结构与本地一致；
生产后端 `/api/health` 正常，受保护端点返回 401 而不是 500。

## 2. 过程中踩到的真问题：Management API 不认我的版本号

第一次 `mode=apply`：57 条 POST 全部返回 2xx，但脚本最后的复核失败：

```
接口返回成功但线上迁移历史仍缺：20261003000004, ....
```

再跑 `dry-run` 看到 `线上已应用 61 条` 却又 `待应用 57 条` —— 数量对得上、版本号对不上。
把线上的行拉出来才看清：

```
注意：线上有 57 条本地不存在的迁移：20261130152333, 20261130152336, ...
```

`POST /v1/projects/{ref}/database/migrations` 的请求体只有 `{query, name}`（官方 schema
没有 version 字段），**版本号由服务端按执行时刻生成**。我提交时带的
`Idempotency-Key: 20261003000004` 没能让它用我们的版本号。

后果不是「看起来乱」，而是会**重复执行 DDL**：差分永远认为这 57 条没应用，
下一次 apply 或 `supabase db push` 会把已建好的表再建一遍（报 already exists 或更糟）。

## 3. 修法：`sync-history.mjs`

- 对齐依据两条，任一成立且必须唯一：行的 `idempotency_key` 等于本地版本号；或行的 `name`
  等于本地文件名去掉版本号那段。任一条对不上 → **整批拒绝**，不猜。
- 默认只读，打印对照表；`--write` 才执行 `update ... set version=... where version=...`，
  写完重新查一遍，要求「本地 61 个版本全部存在」否则报错。
- 先跑只读：57 条全部按 name 唯一对应（`20261130152333 -> 20261003000004 (permissions…)`），
  无 unmatched、无冲突。再跑 `--write`：`完成：线上历史 61 条，本地 61 条已全部对应。`
- 复验 `dry-run`：`本地迁移 61 条，线上已应用 61 条。没有待应用的迁移。`

## 4. 验收证据（不是自我声明，是另一条链路数出来的）

新增 `verify-schema.mjs`（一条写死的聚合 SQL，只读），run `46452130202`：

| 指标 | 线上值 |
| --- | --- |
| public 表 | 28 |
| ops 表 | 43 |
| 视图 | 1 |
| 函数/存储过程（public+ops） | 273 |
| RLS 策略 | 69 |
| 开启 RLS 的表 | 71（= 全部表） |
| 迁移历史行数 | 61 |

另有两条外部探针：
- `curl /rest/v1/customers|orders|tourists|routes|leads…` 用 publishable key → 一律 `401 42501`
  （表存在、匿名角色无授权）；`company_settings` → `400 42703`（表在、无 id 列）。
  ⇒ 不是「4 张表」了。
- 生产 Worker：`/api/health` = 200 `{"status":"ok","dependencies":{"supabase":"available"}}`；
  `/api/customers` 未认证 = 401 `AUTH_REQUIRED`（不是 500 / relation does not exist）。

## 5. 没做什么

- **没有 seed / 灌数据**：迁移只建结构，业务数据仍为空。用户红线禁止未经许可灌数据，
  这里也没有必要 —— 上线后由真实使用产生。
- **没有验证业务读写链路**（登录、下单、收款）：需要真实账号与业务数据，超出本次范围；
  本次只证明「结构到位、后端能连、鉴权生效」。
- **没有回滚能力演练**：`schema_migrations` 里那 57 行的 `statements` 是 API 写入的，
  回滚要点官方 `DELETE /database/migrations` 端点，但会真回滚 DDL，未做演练。

## 6. 一个判断留档

历史版本号我选择「改写成与仓库一致」而不是「让脚本按 name 匹配就完事」。
理由：`supabase db push` 是按 version 比较的，只要历史里躺着 57 个时间戳版本，
任何一次人工 push 都会想重放这 57 条。把真实状态写回仓库口径，才不会有第二次踩坑。
