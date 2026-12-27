# 发版前自动应用数据库迁移（先迁移、后发版）

日期：2026-12-27

## 为什么

0.1.71~0.1.74 是先发的版、迁移没跟上：客户文档那批功能的代码在线上、表/函数不在库里，
调用会报 `relation/function does not exist`。12-27 的 dry-run 才发现生产库缺 22 个迁移。
教训写进了 backlog §9.2，本轮把它做成流水线的硬约束。

## 改了什么

`.github/workflows/release.yml`：

- 新增 `migrate` job（`needs: [info, gates]`，在 `gates` 后、`deploy` 前），跑
  `dry-run → apply → sync-history --write → dry-run 复核`；
  - 没有待应用迁移时是 **no-op**（只跑 dry-run 就退出 0）；
  - `apply` 若以退出码 1 结束，**只有**「线上迁移历史仍缺」这一种（版本号被服务端时间戳
    改名的已知现象）才继续 sync-history；其他失败直接停；
  - 复核必须看到「没有待应用的迁移」，否则 `exit 1` 拒绝进入部署。
- `deploy` 的 `needs` 变成 `[info, gates, migrate]`；
- `record` 的 `needs` 显式加上 `migrate`；
- 顶部注释与 changelog 里的「数据库迁移」文案同步改（原来写「发版不自动应用迁移」）。

`.release/README.md`：把「数据库迁移不在闭环」整节改写为「已在闭环（先迁移、后发版）」。

## 关键决策

- **内联在 release.yml 而不给 apply-db-migrations 加 workflow_call**：迁移要串
  「apply → 若版本号对不上就 sync-history → 复核」，拆成 workflow 调用反而绕。
- **区分「版本号对不上」与真失败**：`set +e` 捕获退出码 + grep 判断错误类型；
  只有「仍缺」才继续，其它失败立即停（不能无脑 `|| true`）。
- **不做 `verify`（结构体检）**：它是只读体检、不判红，加进发版只会拉长流水线。
  手动入口仍在 `Apply database migrations`。

## 验证

| 项 | 结果 |
|---|---|
| YAML 解析（python yaml） | OK |
| job 依赖图 | `info`/`gates` → `migrate` → `deploy` → `record` |
| `prettier --check ../.github/workflows/release.yml` | 通过（它在 format:check 范围内） |
| `prettier --check .release/README.md` | 通过（不在 format:check 范围，顺手格式化） |
| 提交 | `496dd2e` |

**端到端已验证（0.1.75）**：`udone-v0.1.75` 的 Release 流水线跑完了新流程 ——
`校验版本` → `质量门禁 ×4` → **`应用数据库迁移` in 6s** → `发布到生产` → `验证线上版本并记录发布`，
全部 ✓。migrate job 是 **no-op 路径**（`dry-run` 看到「没有待应用的迁移」就 exit 0）。
线上 `/release.json` 确认 `version: 0.1.75`（commit `3e4273e`）。
