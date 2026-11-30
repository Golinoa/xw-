# 独立复验「生产库迁移已应用」+ 清理超限的项目记忆

日期：2026-11-30 23:4x（自动化巡检第 13 轮）
结论：**backlog 与生产库迁移双双完结，本轮没有可做的业务单元**。下面只记录复验与清理。

## 1. 独立复验（不用上一位执行者的证据链）

同一结论换一条链路数一遍，避免「自我声明当验收」：

| 探针 | 结果 | 判读 |
| --- | --- | --- |
| `GET /api/health`（生产 Worker） | 200 `{"status":"ok","dependencies":{"supabase":"available"}}` | 后端连着库 |
| `GET /rest/v1/{customers,orders,tourists,routes,finance_applications,company_settings,leads}?select=*&limit=1`（publishable key） | 7 张表全部 `401 / code 42501` | 表在、匿名角色无授权；表不存在会是 `404 PGRST205` |

⇒ 「线上 61 个迁移已应用」成立，与 `2026-11-30-prod-migrations-applied.md` 的 6 个结构数字一致。

**新发现（顺手记下，不影响任何东西）**：`GET /rest/v1/` 的 OpenAPI 自省现在要求 **secret** key，
publishable key 返回 `401 {"message":"Secret API key required"}`。以前靠它一次数出表数量，
现在只能逐表探。下次别再写「拉 OpenAPI 数表」的探针。

## 2. 项目记忆超限，做了索引式压缩

`D:\Coding\ERP\.workbuddy\memory\MEMORY.md` 已被注入层截尾（12KiB 上限，原文 12.9KB），
每轮会话都会丢掉尾部（旧项目背景、门禁细则），所以重写：

- 9 个分节压到 131 行 / 11.1KB，**全部规则保留**，删的是重复叙述与已被推翻的推理过程；
- 新增「每次 build 前必须先删 dist」的适用范围说明、`VITE_BASE` 必须改文件、根目录无 `.prettierrc.json`
  （改 `.github/workflows/*.yml` 要按双引号写）三条本轮之前散落在日志里的坑；
- ⚠️ 写入时与另一个执行窗口撞车：我的版本连同对方的 §9.1 更新一起进了 `ebd2700`，
  之后 §2 又被对方改成「✅ 生产库迁移已完成」，现状已是最新的，无需再动。

## 3. 状态核实

- backlog：`- [x]`=15 / `- [ ]`=0，§9 已写明「本计划已无任何剩余项」。
- `HEAD == origin/main == github/main == ebd2700`，三处同步。
- `udone-ci` @`ebd2700` 在 23:38 刚触发（本轮结束时仍在跑，前一个提交 `501e174` 是 success）。

## 4. 没做什么及原因

- **没跑任何门禁套件**：本轮零代码改动（一份记忆文件 + 本 journal），按分级规则不跑 pgTAP / 单测 / HTTP 集成。
- **没灌数据、没建账号、没碰生产库写操作**：生产写只允许用户点名，且业务验收需要用户提供真实账号。
- **没重跑 probe / dry-run**：token 已换、迁移已应用，这两个模式已完成历史使命。
