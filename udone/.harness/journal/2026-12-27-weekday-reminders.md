# 遗留项 5：首页提醒只在工作日发

日期：2026-12-27

## 今日完成

`notify_home_reminders()` 加了工作日判断：

```sql
IF extract(isodow FROM today_shanghai) >= 6 THEN
  RETURN 0;
END IF;
```

- 新迁移 `supabase/migrations/20261227000001_home_reminders_weekdays.sql`
  （`CREATE OR REPLACE FUNCTION`，函数体沿用 20261219000018 + 这一处判断）。
- pgTAP `supabase/tests/home_reminders.sql` 的 4 处断言改成按当天是否周末
  给期望值（`CASE WHEN extract(isodow FROM ...) >= 6 THEN 0 ELSE 1 END`），
  这样测试不依赖跑测试那天是星期几。
- `db-schema.md` 重新生成（128 迁移）。

## 关键决策

- **周末不写新通知，但已有通知照常显示**：通知面板只读历史，不做隐藏。
  理由：当周提醒周五已经发过，周末再推一条没有新信息。
- **判断放在函数最前面**：`today_shanghai` 是一天里唯一的「今天」口径，
  往下所有 WHERE 都用它；周末直接 `RETURN 0`。
- **测试条件化而不是 skip**：这样两种运行日都能断言，且断言仍然有效。

## 遇到的问题

- **`pg_catalog.extract(...)` 是语法错误**：`EXTRACT` 是关键字语法、不是函数，
  加 `pg_catalog.` 前缀会被解析成 schema-qualified 函数调用 → `FROM` 处语法错误。
  改成裸 `extract(isodow FROM ...)`。`local-db.mjs verify` 报
  `syntax error at or near "FROM"` 才暴露。
- 用 `local-db.mjs sql` 传中文 SQL 会因编码报 `invalid byte sequence`，
  临时探针 SQL 改成纯 ASCII。
- **今天正好是星期日**：所以 pgTAP 走的是「周末期望 0 条」的分支；
  工作日分支用 `extract(isodow)` 的取值（周四=4 不跳过、周日=7 跳过）单独验证过。

## 验证

| 项 | 结果 |
|---|---|
| `db:local:verify`（pgTAP） | 70 文件全过 |
| `notify_home_reminders()` 今天返回 | 0（周日，符合预期） |
| `extract(isodow)` 取值 | 周四=4 / 周日=7 |
| `schema:check` | 128 迁移一致 |
| SQL 格式 | 两个文件均符合 format:sql 配置 |

## 下一步

剩余 4 项遗留（附件面板的 order_contract/settlement、凭证详情页、order_invoice、
两套附件表）都是**产品决策**，不是缺陷 —— 已在 `2026-12-18-client-doc-leftovers.md`
里归到「产品决策待定」。
