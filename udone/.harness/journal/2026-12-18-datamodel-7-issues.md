# 客户 7 项待讨论议题的数据建模方案（D-01/02/03/05/06/07/09）

日期：2026-12-18

## 今日完成

- 以 HEAD `a405c601`（udone 0.1.68 / 106 个迁移）为基线，逐条读迁移、契约、API 服务与 pgTAP 测试，
  对 D-01 团号、D-02 统计口径、D-03 时间基准、D-05 派生状态、D-06 销售数据范围、D-07 必填项、
  D-09 附件策略给出数据结构与迁移层方案（含推荐/备选、代价、风险、硬约束与待拍板点）。
- 全程只读，未修改任何代码或迁移。

## 关键决策

- D-01：团号拆成 6 个结构化列 + 1 个非空文本列；天序号用 `(organization_id, departure_date,
  depart_seq)` 唯一约束 + `INSERT ... ON CONFLICT DO NOTHING` 重试做无竞态取号；年份进序号键。
  存量自由文本**保留不重编号**，只把新单纳入生成。
- D-02：不采纳「作废+删除计入统计」，改为口径矩阵：经营分析（含已删）与首页（不含已删）分开
  调用同一函数的不同参数，`tenant_report` 增加 `requested_include_deleted` 与 `requested_statuses`。
- D-03：首页继续用 `created_at`，经营分析允许切换日期列；不新增索引，先按现有
  `orders_organization_created_idx` / `orders_organization_departure_idx` 观测。
- D-05：派生状态用数据库函数（单一真源）+ SQL 视图（列表复用），应用层不重算。
- D-06：`orders` 的 SELECT/UPDATE 策略从 `created_by` 改判 `coalesce(sales_owner_id, created_by)`，
  分三步迁移避免上线瞬间销售「丢单」。
- D-07：先统计（SQL 只读查询）→ 软校验（契约 refine）→ 硬约束（`NOT NULL`），中间插一次性回填脚本。
- D-09：拒绝「全格式」；白名单固定，只把租户策略的上限从 10MB/20 张调到 15MB/10 张；
  「谁传谁删」需要新增 `created_by` 使用规则 + `deleted_by/deleted_at`，不是加权限码。

## 遇到的问题

- `orders` 与 `customers` 的 `created_by` 是 `NOT NULL` 且**无 DEFAULT**（见迁移 20261029000002:67、
  20261029000001:81），客户端 INSERT 必须显式传，否则列级授权会直接 `permission denied`。
  这既是 D-07 的现状证据，也是 D-06 后续若要新增「归属人」列的坑。
- `tenant_report` / `tenant_daily_report` 的 `dateField` 在契约里是 `z.literal('createdAt')`
  （`reports.ts:33`、`dashboard.ts:31`），改基准必然改契约，是破坏性变更。
- 附件租户策略的 `maxBytes` 契约上限写死 26_214_400（`company-settings.ts:82`），
  「15MB/10 张」只是配置值，不需要迁移；但 MIME 白名单的 4 项枚举也同样写死在契约里。
- 本会话沙箱在 `D:\orca\workspace\UdoneOMS\squid` 报 `windows-acl workspace grant failed (Win32 5)`，
  仅能用只读文件工具（read/glob/grep/write 走 DSH 文件后端可用，pwsh 不可用）。

## 下一步计划

1. 客户答复 D-01（年份/租户位/时区/多国）、D-02（口径）、D-09（格式）三项后再排期。
2. 无争议项（D-03、D-05、D-06）可以先行开三个独立迁移。