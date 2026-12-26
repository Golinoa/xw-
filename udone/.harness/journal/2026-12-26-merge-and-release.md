# 合并到 main 并发布 udone 0.1.70

日期：2026-12-26

## 今日完成

### 1. 记 backlog

新建 `.harness/docs/exec-plans/active/2026-12-18-client-doc-leftovers.md`
（并加进 active/README.md 索引），记录客户文档实施后剩的 5 项：
组件测试缺依赖、收付款凭证无详情页、`order_invoice` 无入口、合同附件双路径、周末提醒口径。

### 2. 合并 `Golinoa/squid` → `main`

41 个提交（客户文档全部条目）。

**关键冲突**：`main` 已删旧租户前端 `udone/apps/web`（`cdc63eac`，改走 `admin-clean`）。
- 19 个 modify/delete 冲突按 main 的删除决定解决（旧前端彻底删掉）
- 分支在旧前端新增的 12 个文件一并删除
- **前端功能不在 main 上**（admin-clean 侧未接入；后端与测试已就位）

合并后两个门禁红了，逐个修：
- **契约死端点门禁**：新增 8 个端点在 main 上无前端调用方 → 登记进
  `scripts/known-unused.txt`（写明「旧前端调用、admin-clean 尚未接入」）。
- **契约测试覆盖门禁 266/269**：3 个修改申请端点没有测试 → 新增
  `order-modify-requests.test.ts`（同时给 `ORDER_MODIFY_REPOSITORY` 加了注入点）。

### 3. 修 CI（发版前置）

发版流水线复用 `ci.yml`，所以 CI 必须全绿：

| 问题 | 修法 | 提交 |
|---|---|---|
| 前端 E2E：`Cannot find package 'zod'`（contracts 需要 zod，而 job 只装了 admin-clean 依赖） | job 里补装 `udone` 依赖 | `cd1aee4` |
| 真链路 E2E：**1 passed 之后进程挂到 30 分钟超时** | 见下（5 个提交逐步查） | `f26e463`…`3fdf240` |
| Web-antd build：`AttachmentAllowedType` 只有 4 种，契约扩到 8 种后类型错误 | admin-clean 补 Word/Excel 类型与选项 | `16c2b76` |
| Web-antd build：lint（union 排序 / 嵌套三元 / process 导入） | 修这 3 类 | `4d7b424` |

### 4. 发版

`udone-v0.1.69` 的 Release **失败**（部署阶段 Typecheck 红——就是上面 admin-clean
那一项）。按 RELEASING 的规矩**不重写已推送的 tag**，改为 **0.1.70** 重新发：

1. bump 到 0.1.70 → push main（两个远端）
2. 等 `udone-ci` + `Web-antd build` 全绿
3. `git tag udone-v0.1.70`（轻量）→ push 两个远端
4. Release 流水线：校验 → 4 道门禁 → 部署 Cloudflare → 线上 `/release.json` 验版 → GitHub Release

**结果**：`udone-v0.1.70` Release 成功，线上 `/release.json` 确认
`version: 0.1.70` / `commit: 4d7b424`。

## 关键决策

- **旧前端冲突按「删除」解决**：main 已经删了它，分支的前端改动必须跟着消失；
  否则 main 上会复活一个已废弃的目录。
- **不重写已推送的 tag**：0.1.69 的 tag 已推到两个远端（发版失败），
  按 RELEASING 改用 0.1.70。
- **死端点登记 vs 补前端**：那些端点只在旧前端有入口，而 admin-clean 尚未接；
  登记理由写明「旧前端调用、admin-clean 尚未接入」，不是「有意不接」。

## 遇到的问题（真链路 E2E 的 30 分钟超时）

**根因**：`api` 与 `playwright` 两个子进程 spawn 时**没有 `detached`**，
而 `killTree` 用 `process.kill(-pid)` 杀进程组 —— 杀不掉它们的子进程
（tsx 的 worker、chromium），这些孙子进程持有 stdout 管道 → `tee` 等不到 EOF
→ `timeout ... | tee` 一直挂着 → job 30 分钟超时。

**排查路径**（走了 5 个提交才定位）：
1. 先加 `process.exit(code)` → 无效
2. 保留 playwright 子进程引用并 kill → 无效
3. 加 `killTreeAndWait`（kill 后等 exit）→ 无效
4. 给 `api` 与 `playwrightChild` 加 `detached` → **成功**
   （真链路 E2E 从 30m15s 变 2m13s ✓）

途中还修了两个偶发：**PostgREST 端口动态探测**（`Address in use`）、
Playwright 子进程引用。

## 下一步

- backend 侧已完成；**admin-clean 侧未接入**本轮的前端功能
  （产品类别、岗位视图、提醒、修改申请审批、附件上传面板也只在旧前端有）。
  `2026-12-18-client-doc-leftovers.md` 有记录。
- `scripts/known-unused.txt` 里的 8 个端点是待接的清单。
