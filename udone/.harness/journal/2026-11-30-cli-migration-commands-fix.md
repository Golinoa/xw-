# 把「用 CLI 推迁移」那份手册的三处命令错误查出来

日期：2026-11-30 21:4x
卡片：计划内 21 项全勾，§9.1（生产库缺 60 个迁移）仍卡在用户凭据上。

## 1. 为什么这轮做这个

§9.1 卡点是「用户换 token」或「用户跑 CLI」。两条路都不是我能代替的，但它们都建立在一个前提上：
**用户手上的操作说明是对的**。今天上午产出的《线上表结构检查与修正方案》给的正是照着抄的
PowerShell 命令 —— 如果那些命令本身是坏的，用户跑一遍失败，只会得出「这方案不行」的结论，
又浪费一轮。

于是本轮把那份手册的每条命令逐条对着 Supabase CLI 的**官方源码文档**核了一遍。查出三处，
每一处都足以让这一步白做：

| # | 手册原写法 | 实际情况 | 后果 |
| --- | --- | --- | --- |
| 1 | `supabase db remote list` | 该命令在 CLI v2 就删了，现在是 `supabase migration list` | 直接 unknown command |
| 2 | `supabase db push` / `supabase db push --dry-run` | 不带 `--remote` 时**默认打本地数据库** | 看起来跑成功了，线上一条没加 |
| 3 | 没提密码与确认 | `link` 要数据库密码；`push` 会弹一次默认 No 的确认 | 卡在交互提示，或误以为卡死 |

第 2 条是最阴的：命令有输出、退出码 0，但目标是本地库。用户很可能以为「跑过就好了」。

## 2. 证据（可复核）

本机**没装** Supabase CLI（`which supabase` 为空），所以没有实跑 —— 这版是按官方文档核对的，
不是实测。证据全部来自 `supabase/cli` 仓库 `main` 分支的文档正文，原文可 grep：

- `apps/cli/docs/supabase/migration/list.md`：
  「Lists the migration files in `supabase/migrations` next to the migration history of the target database.
  … Pass `--remote` to list the linked project … `--linked` … still work in v3 but are deprecated
  and removed in v4」
- `apps/cli/docs/supabase/db/push.md`：
  「**Pushes to the local database by default.** Pass `--remote` to push to the linked project …
  … asks once for confirmation, defaulting to No」
- `apps/cli/docs/supabase/link.md`：`supabase link <ref>`（`--project-ref` 仍可用）；
  数据库密码会存进系统凭据库，可用 `SUPABASE_DB_PASSWORD` 免交互。
- `supabase db` 的官方子命令表里**没有 `remote`**（advisors/diff/dump/lint/pull/push/query/reset/schema/start）
  ⇒ 第 1 条是「命令不存在」，不是「写法过时」。

## 3. 改了什么

- `udone/Docs/superpowers/plans/2026-10-29-business-completion-backlog.md` 新增 §9.1.1：
  五条可直接抄的命令 + 三个坑 + 「两条路都只差用户一个动作」。这是**仓库里的真源**
  （那份手册在 `.workbuddy/artifacts/` 下，未纳入版本控制）。
- `D:\Coding\ERP\.workbuddy\artifacts\线上表结构检查与修正方案.md` 同步改写第 1–5 步，
  并在文末加「2026-11-30 21:4x 更正」段，写明按官方文档核对、非实跑、第一次真跑只走到 dry-run。
- 顺带把第三次 probe 结果记进 §9.1：run `46430385073` @ `10637d6`，三个数字
  （`project 200` / `migrations-read 403` / `query 403`）与前两次完全一致 ⇒ token 未换。
  **这条日志形态已经固定，以后不用再跑 probe。**

## 4. 有意不做

- **没有跑任何门禁套件**：零代码改动（两个 `.md`，Markdown 不在 `format:check` 的 glob 里）。
  按门禁分级规则，纯文档改动不跑测试套件。
- **没有触发 `mode=apply`**：token 连读都不行；且生产 DDL 是用户红线。
- **没有装 Supabase CLI 去实跑**：装了就等于在本机准备一条能直连生产库的路径，
  与「不碰生产库」的红线冲突；核对文档足以定位命令层面的错误。
- **没有改 `apply-migrations.mjs`**：它走 Management API，与 CLI 无关，这轮不动。

## 5. 下一轮判据

- secret 若已换成带迁移权限的 token（`mode=probe` 里 `migrations-read` 变 OK）
  ⇒ `dry-run` 核对「本地 61 / 线上 1 / 待应用 60」→ `apply` → 复核线上 61 条、PostgREST 4→72 张表
  → 删 §9.1。
- 用户若改走 CLI ⇒ 让他先只跑到第 3 步 `--dry-run`，把清单贴回来；不要直接第 4 步。
- 两者都没动 ⇒ **不要跑 probe、不要跑门禁、不要改 CI 配置**，一句话回复即可。
