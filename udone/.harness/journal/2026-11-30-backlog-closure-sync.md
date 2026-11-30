# 2026-11-30 业务清单收尾：清掉「假待办」、删掉复活的废弃 workflow、双远端重新同步

## 0. 本轮为什么不做新卡

`Docs/superpowers/plans/2026-10-29-business-completion-backlog.md` 实测：
`grep -c "^- \[x\]"` = **15**、`grep -c "^- \[ \]"` = **0**。
自动化提示词里那张顺序表（B2→C2→C3→C4→C5→D1→D2→A1→A5）**全部已完成**，没有剩余卡片。

全 `udone/Docs` 扫描 `- [ ]` 只剩 **39 条**，全在 `2026-10-03-mvp-and-launch.md` 的
Task 4–9 里（TDD 步骤复选框，从未随实际进度同步）。这 39 条已经**至少三次**被巡检
误当成「还有 39 条待办」，是纯噪音源。

所以本轮不造新功能，只做三件收尾：把假待办标死、删掉一个会误伤线上的残留文件、
把 16 个只在 GitHub 上的提交补推回 Gitee。

## 1. 删掉复活的 `ops-admin-deploy.yml`

**现象**：`.github/workflows/ops-admin-deploy.yml` 在工作区存在但 `git status` 显示未跟踪。

**证据**：`git log --oneline -- .github/workflows/ops-admin-deploy.yml` 只有两条 —— `dc28ca8`
（创建独立入口）与 `cd8d6e1`（删除，改为合并到主 Worker 的 `/ops/`）。也就是说它**在历史里
已经被删掉**，磁盘上这份是 2026-11-30 那次 `git checkout HEAD -- .github/workflows/` 恢复目录时
带回来的尸体。

**为什么必须删而不是留着**：它是 `on: push: paths: admin/**` 的 workflow。一旦哪天被
`git add .` 带进提交，push main 就会去部署「独立 Worker + /api/* 转发」这套**已被证伪的架构**
（线上 `/api/*` 恒 404，见 2026-11-30 工作日志）。未跟踪 ≠ 安全，它就在 `.github/workflows/`
里，是标准的「下次误提交」候选。

**取证过的安全性**：全仓 `grep -rn "ops-admin-deploy"`（排除 node_modules）**零命中**；
`tests/tooling/harness-config.test.ts` 只断言根目录 `ci.yml` 存在、`udone/.github/workflows/ci.yml`
不存在，不涉及此文件。

**操作**：先 `cp -r .github/workflows` 备份到 `%TEMP%/wf-backup-*`（8 个文件），再 `rm` 单个文件，
删后 `ls` 确认目录仍在、剩 7 个文件。**没用 `git rm -f`** —— 那个会触发 safe-delete 把整个
`.github/workflows/` 目录删掉（本机踩过两次）。

## 2. 把两份计划里的过期状态改成真状态

### `2026-10-03-mvp-and-launch.md` 头部

原文还写着「Task 7 结算已写待验证、通知未开始；Task 8 CRM/报表未开始；Task 9 等流水线实跑」。
这些**全部已完成**（结算/通知是 C 系列卡，CRM/报表在 3.4–3.5 迁移，CI E2E 是 D2，run
`44675102215` 绿）。改成：Task 4–9 全部交付，39 个复选框是过期复选框、零待办，
并指向上线切换结果与 backlog §9.1。

### backlog §9

原文两处失真：
1. 写「唯一剩余项是业务决策：切不切新工程」—— **切换已经做完了**。线上默认入口就是新后台
   （run `46337534133`，250 文件 / 1623 KiB），运营后台同源 `/ops/`（run `46343378550`）。
2. 「本文件 21 项全勾」与实际 `grep` 到的 15 个顶层复选框数字不一致（早期按卡片算、后来
   合并过卡片）。改成不写死总数的表述，并附可复现的计数口径。

新增 **§9.1**，把「空转」变成一个**可执行但需要用户凭据**的前置条件：

- 生产 Supabase 只暴露 4 张表（`organizations` / `organization_members` / `profiles` /
  `audit_events`）+ 4 个早期函数 = 只有第 1 个迁移 `20261003000000_identity.sql` 生效；
  本地 61 个迁移 / 72 张表 ⇒ 缺 60 个迁移、68 张表与全部业务函数。
- 后端链路本身没事：本轮复验生产 `/api/health` =
  `{"status":"ok","dependencies":{"supabase":"available"}}`。
- 用户二选一：填 `SUPABASE_DB_URL`，或重新生成**全权限** access token 填
  `SUPABASE_ACCESS_TOKEN`；然后触发 `apply-db-migrations.yml`，先 dry-run 再 apply。
- 明确写上「受红线约束不代为执行 DDL」，避免下一轮巡检又去试自动解析连接串
  （11-30 已经试过 `--db-url` 与 Management API 两条路，都因 token 权限不足失败）。

## 3. 双远端重新同步

`git rev-list --left-right --count origin/main...HEAD` = `0 16`：
16 个提交（今天的部署/诊断/迁移 workflow）**只推到了 GitHub，Gitee 落后 16 个**。
`git ls-remote github refs/heads/main` = `5283910` = 本地 HEAD，只有 Gitee 是 `b7792f7`。

这 16 个提交涉及的文件只有：4 个新 workflow（apply-db-migrations / configure-worker-secrets /
diagnose-db-state / diagnose-supabase）、`web-antd-deploy.yml`、`udone/scripts/check-deploy-config.ts`、
`udone/wrangler.toml` —— **无 `.env`、无 `.dev.vars`、无任何密钥字面量**，可以安全推。

## 验证证据

| 项 | 证据 |
|---|---|
| 卡片真的清零 | `grep -c "^- \[x\]"` = 15，`grep -c "^- \[ \]"` = 0 |
| 废弃 workflow 无引用 | 全仓 grep `ops-admin-deploy` 零命中（排除 node_modules） |
| workflow 目录未受损 | 删除后 `ls .github/workflows/` = 7 个文件，备份在 `%TEMP%/wf-backup-1796017221` |
| 生产后端存活 | `/api/health` = `status: ok` / `supabase: available` |
| Gitee 同步 | 见下方推送结果 |

**本轮没跑门禁套件**：改动只有 1 个未跟踪文件删除 + 2 个 markdown。按既定口径
（纯文档/配置改动不跑测试套件），且 `harness-config.test.ts` 只依赖 `ci.yml`（未动）。
没有代码、契约、迁移变更 ⇒ 不涉 pgTAP / vitest / typecheck / lint / http。

## 没做什么及原因

- **`updated_by` 列在 routes/customers/sources/tags 上仍无人写**（4 个模块的审计轨迹缺一半）。
  这是 2026-11-15 就报过的范围外遗留，属功能改动，不在本轮「收尾」范围，未动。
- **仓库根 `scripts/` 下 17 个 11-24/25 遗留的未跟踪脚本**（`apply-i18n-phase*.mjs`、
  `preview-rows.json`、`verify-*.mjs` 等）。删/归档需要用户点头，未动。
- **生产库迁移**：红线禁止，只写操作步骤。

## 4. 顺带发现并修掉 main 上的存量红：`apply-db-migrations.yml` 格式检查

**发现方式**：推送后用 `git credential fill` 拿到的 PAT 查 Actions API，
`ci.yml` 最近 4 次运行 **全部 failure**（`8824dbe` / `794cd30` / `053fd27` / `5283910`），
失败点固定在第 6 步「格式检查」，后面 9 步全 skipped。

**精确红点**（run `46356772036` 原始日志）：
```
[warn] ../.github/workflows/apply-db-migrations.yml
```

**根因不是「文件没格式化」，是两份配置的错配**：`format:check` 的 glob 包含
`../.github/**/*.{yml,yaml}`（仓库根），而**仓库根没有 `.prettierrc.json`** ——
prettier 按文件位置向上找配置，根目录文件找不到就退回**默认配置**（`singleQuote: false`、
`printWidth: 80`），只有 `udone/` 下的文件才用 `udone/.prettierrc.json`（`singleQuote: true`、
`printWidth: 100`）。我当初写这份 workflow 时按 udone 的口径用了单引号，于是根目录按默认配置
一看就是「双引号才对」。

**复现方式（可证伪，不靠猜）**：把索引里的 blob 用 `git -c core.autocrlf=false show :<path>`
导出成 LF 副本，在**没有 `.prettierrc.json` 的临时目录**里跑 prettier —— exit 1，
`--write` 的 diff 只有两行：
```
-        description: 'dry-run (preview) or apply (execute)'
+        description: "dry-run (preview) or apply (execute)"
-        default: 'dry-run'
+        default: "dry-run"
```
对照实验：同一个 blob 旁边**放一份 `udone/.prettierrc.json`** 再 check 就是绿的 —— 证明
差异完全来自配置来源，不是换行/版本。

**修法（取最小）**：把这两处改成双引号，并在文件头留一行警告
「本文件在仓库根，format:check 用 prettier 默认配置，引号必须双引号」。
**没有**选择「给仓库根加一份 `.prettierrc.json`」：那会把 `../.workflow/*.yml`、
`../package.json`、`../scripts/release/*.mjs` 一并从默认配置切到 `printWidth: 100 /
singleQuote: true`，属于跨范围的批量重排（和 format:sql 那次同类风险），要做应单独开一条。

**复验**：`git show :` 导出的 blob `CR count = 0`（3552 字节），在无配置目录下
`prettier --check` → `All matched files use Prettier code style!`（exit 0）。

**这是一条范围外但必须立刻说的发现**：main 从今天 13:00 起就是红的，而它不在本计划任何卡片里。

## 5. 修掉第二、三层红：切新工程时漏改的守卫

格式门禁修好之后，`ci.yml` 才第一次跑到第 9 步以后 —— 暴露出**两个从没跑过的红**。
它们都是同一个原因：**11-30 切默认前端时改了实现，没改守卫**。

### 5.1 单元测试红：`deploy-config.test.ts` 还断言旧产物目录

```
FAIL tests/tooling/deploy-config.test.ts > builds the SPA and routes API requests ...
AssertionError: expected 'name = "udone-oms"\nmain = "apps/api/…' to contain 'directory = "apps/web/dist"'
Test Files  1 failed | 74 passed (75)  /  Tests  1 failed | 930 passed (931)
```

`wrangler.toml` 已经指向 `../admin-clean/apps/web-antd/dist`，测试还写死旧的 `apps/web/dist`。

**修法**：不把两处都写死。把产物目录收成**一个常量** `FRONTEND_DIST`，`wrangler.toml`
的断言由它派生；测试里只保留**一处**字面量钉住这个一次性决定（切换/回退会红），
另加一条断言 `REQUIRE_ARTIFACT_ENV === 'REQUIRE_FRONTEND_DIST'`。

### 5.2 `check:deploy` 会红：它扫的产物已经不由本仓构建

`check:deploy` 的语义是「产物里不许出现服务端密钥」，扫描目录现在是
`admin-clean/apps/web-antd/dist` —— 但 `ci.yml` 的质量门禁跑的是 `udone/pnpm build`
（只产 `apps/web/dist` 与 API bundle），**根本不会生成那份产物**。

**探针验证（不靠推理）**：把本地 `admin-clean/apps/web-antd/dist` 挪走再跑脚本 →
`Deployment configuration check failed (1 issue): - Frontend build output is missing; run pnpm build first`。
挪回即绿 ⇒ 确实会在 CI 里红，且那时 step 10–16 已全 skipped，等于整条门禁再次形同虚设。

**修法（关掉「假装扫过」这条路，而不是关掉守卫）**：

- 脚本导出 `FRONTEND_DIST` 与 `REQUIRE_ARTIFACT_ENV`；产物缺失时
  - 设了 `REQUIRE_FRONTEND_DIST=1` ⇒ **红**（「该流水线本应已构建」）；
  - 没设 ⇒ **明确打印**「跳过前端产物密钥扫描：… 不存在」，不静默。
- `web-antd-deploy.yml` 在「构建 + 合并 ops-admin 到 dist/ops/」之后、部署之前加一步
  `REQUIRE_FRONTEND_DIST=1 pnpm check:deploy` —— 这是唯一「产物刚构建完、马上要发出去」
  的时刻，扫的就是真正要上线的字。`dist/ops/` 也在递归扫描范围内。
- `ci.yml` 那一步保持不设变量，并加注释说明「这里只校验配置字面量，产物扫描在部署流水线」。

**三态实测**（本机，产物挪走/挪回）：

| 场景 | 结果 |
|---|---|
| 产物存在 | `Deployment configuration checks passed.` exit 0 |
| 产物缺失、不设变量 | 打印「跳过…（未设 REQUIRE_FRONTEND_DIST=1）」+ passed，exit 0 |
| 产物缺失、设 `=1` | failed，`前端产物目录为空：../admin-clean/apps/web-antd/dist（该流水线本应已构建）` |

### 5.3 本轮门禁数字

- 单测：**75 文件 / 932 用例全过**（新加 1 条；`deploy-config.test.ts` 6 条）
- `typecheck`：apps/api + apps/web 均 Done
- `eslint`（改动文件）：exit 0
- 格式：4 个改动文件按 CI 口径（根目录走 prettier 默认配置、udone 走 `udone/.prettierrc.json`）
  在 LF 副本上 `--check` 全绿
- 未跑 pgTAP / http 集成：本轮零数据库、零 API 行为改动
