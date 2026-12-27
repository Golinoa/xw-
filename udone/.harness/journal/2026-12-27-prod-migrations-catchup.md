# 清点项目待办：发现并补齐生产库缺的 22 个迁移

日期：2026-12-27

## 清点结论

项目当前**没有待办**（这是清点的主结论）：

| 来源 | 状态 |
|---|---|
| `exec-plans/active/` | 只剩 README（客户端遗留页已移 completed） |
| `2026-10-02-platform-foundation.md` | 40 勾 / 0 待办 |
| `2026-10-29-business-completion-backlog.md` | 15 勾 / 0 待办（§9 已写「无剩余项」） |
| `2026-10-29-p0-architecture-hardening.md` | 无勾选框；尾部只有「残余风险」记录 |
| `2026-10-03-mvp-and-launch.md` | **39 个 `- [ ]` 是过期复选框，零待办**（11-30 已标死，头部有说明） |
| `2026-10-30-long-run.md` / `-ops-alignment.md` / `-ops-backend-implementation.md` | 无勾选框；是台账/顺序文件 |
| `.harness/docs/exec-plans/tech-debt-tracker.md` | 只是指向上面几份，无独立债 |
| `REPLICATION_SPEC.md` §8 | 2026-10-02 的**调研**缺口（对目标站的证据缺口），非实施待办 |
| 代码里的 TODO | 只有规范说明（`core-beliefs.md` 的「未证实信息标 TODO」等） |

## 但清点出一个真缺口：生产库缺 22 个迁移

`apply-db-migrations` 的 `dry-run`：**本地 128 条，线上已应用 106 条，待应用 22 条**
（20261219000001~20261219000021 + 20261227000001）。

**这 22 个正是客户文档那批功能的数据库部分**（产品类别、客户类型、供应商细分、
导游分类、附件规则、首页提醒、封团修改审批、工作日提醒）—— 而代码已随
0.1.71~0.1.74 发布上线了。**代码在、表/函数不在** ⇒ 相关功能在线上会报
`relation/function does not exist`。

## 怎么修的

1. `dry-run` 确认清单（只读）→ 22 条待应用；
2. `apply` → 22 条 POST 全部成功，但报「接口返回成功但线上迁移历史仍缺」——
   又是 11-30 的坑：**Management API 的版本号由服务端按执行时刻生成**；
3. `history` → 线上历史 128 条（与本地条数一致，只是版本号是时间戳）；
4. `history-apply` → 改写成仓库版本号（按 `idempotency_key`/`name` 唯一匹配，对不上整批拒）；
5. `dry-run` → **「本地迁移 128 条，线上已应用 128 条。没有待应用的迁移」**；
6. `verify` → `public 43 表 + ops 43 表 + 4 视图 / 334 函数 / 100 条 RLS / 86 表开 RLS / 128 条迁移`；
7. `/api/health` → 200（`supabase: available`、`serviceRole: available`、release 0.1.74）。

## 关键教训

**「先迁移、后发版」是硬要求**。0.1.71~0.1.74 是先发版、迁移没跟上。
下次改数据库的同一批改动，必须先跑 `apply-db-migrations`（dry-run → apply →
history → history-apply → verify）再打 tag。

## 已更新

- `2026-10-29-business-completion-backlog.md`：新增 §9.2 记录这次补齐；§9 那句指向它。
