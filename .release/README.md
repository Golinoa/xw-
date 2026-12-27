# 发版流程

一句话：**推一个带组件前缀的 `v` tag，流水线自动跑门禁、构建、发布、验版、记 Release。**
main 分支的普通 push 只跑 CI，**不再上线**。上线是显式动作。

## 版本号从哪来

`.release/manifest.json` 是唯一真源。两个组件各有自己的版本：

| 组件                                | tag 形状       | 当前  |
| ----------------------------------- | -------------- | ----- |
| udone（主后台 + Worker + 运营后台） | `udone-v0.1.0` | 0.1.0 |
| admin（运营后台，预留）             | `admin-v0.1.0` | 0.1.0 |

不用裸 `v1.0.0`：一个仓库里有两套系统，裸版本号无法判断该发哪一个，流水线会直接拒绝。
两个组件目前共用同一份 Worker 和产物，任何 tag 都会整站发布；版本号只做标记与回溯。

## 发版步骤

```bash
# 1. 提升版本（patch / minor /  major 三选一），脚本会打印后续命令
node scripts/release/bump.mjs udone patch

# 2. 提交版本变更，推到两个远端
git add .release/manifest.json
git commit -m "chore(release): udone 0.1.1"
git push github HEAD:main && git push origin HEAD:main

# 3. 等 GitHub Actions 的 udone-ci 全绿（这一步别跳）

# 4. 打轻量 tag（不要加 -a 或 -s），推到 GitHub —— 推上去就开始上线
git tag udone-v0.1.1
git push github udone-v0.1.1 && git push origin udone-v0.1.1
```

第 4 步是不可逆的外部动作：推送到 GitHub 后立即触发生产发布。确认代码没问题再做。
带注释的 tag（`-a` / `-s`）会让校验拿到的提交变成 tag 对象而不是代码提交，直接判失败。

## 流水线五道环

| 环   | 做什么                                                                       | 失败后果       |
| ---- | ---------------------------------------------------------------------------- | -------------- |
| 校验 | tag 必须在 main 上；tag 版本必须等于清单版本                                 | 直接停，不构建 |
| 门禁 | 复用 `ci.yml`：格式、lint、类型、单测、构建、依赖漏洞、许可证、凭证扫描、E2E | 直接停，不部署 |
| 发布 | 复用 `web-antd-deploy.yml`：构建前后台、合并 `/ops/`、扫密钥、部署           | 不建 Release   |
| 验版 | 拉线上 `/release.json`，确认 tag 与版本真的生效                              | 不建 Release   |
| 记录 | 按上一个同组件 tag 生成 changelog，建 GitHub Release                         | —              |

线上验证地址：`https://udone-oms-production.qq151536422.workers.dev/release.json`
换生产域名时，同步改 `.github/workflows/release.yml` 里「验证线上版本已生效」那一步。

## 数据库迁移已在闭环（先迁移、后发版）

**发版会自动应用迁移**：`release.yml` 的 `migrate` job 在 `gates` 之后、`deploy` 之前跑
`dry-run → apply → sync-history → 复核`。没有待应用迁移时是 no-op（只跑 dry-run）。

- 顺序是硬要求：`deploy` 的 `needs` 里有 `migrate`，迁移不成功就不会部署 —— 不会再出现
  「代码在线上、表/函数不在库里」（0.1.71~0.1.74 就踩过，见 backlog §9.2）。
- `sync-history` 是必需的：Management API 的 `POST /database/migrations` 不接受版本号，
  服务端按执行时刻生成时间戳，历史里的版本号与文件名对不上 ⇒ 下一次差分又会说没应用。
  `migrate` job 在 apply 之后立刻把它改写回仓库版本号。
- 手动入口仍在：`Apply database migrations`（`dry-run` / `apply` / `verify` 等）。
  发版异常时可以用它单独补。

## 回滚

1. 找到上一个好的 tag，看它对应的提交：`git show <tag> --no-patch --format=%H`。
2. 从那个提交切一个修复分支，把问题改掉（不要直接 revert 迁移）。
3. 走一遍上面的发版步骤，用 `patch` 递增版本。
4. 不要重写或删除已推送的 tag —— 线上产物和 Release 都指着它。

## 常见失败

- `tag 缺少组件前缀` → 用了裸 `v1.0.0`，改成 `udone-v1.0.0`。
- `tag 的版本 X 与清单版本 Y 不一致` → 忘了先 `bump.mjs` 并提交清单。
- `tag 指向的提交不在 main 上` → 从临时分支打的 tag，删掉本地 tag，合回 main 重打。
- 线上 `/release.json` 一直不更新 → Cloudflare 传播慢或部署没成功，看 Actions 的 deploy 步骤日志，别急着重打 tag。
- _ci 红了但急需上线_ → 不要绕过门禁手动 dispatch 部署。修好 CI 再发；真救火才用 deploy 的手动触发，并在 Release 里注明。
