# 国家代码：并入 regions 表

日期：2026-12-18

## 今日完成

**第 2 步：国家代码**。按此前裁定并入已有的 `regions` 树，**不新建 countries 表**——
`regions`（20261216100003）已经是「大区 → 国家/省份」的结构，只是缺代码列。

- **迁移 `20261219000008_region_country_code.sql`**：
  - `regions` 加 `country_code text`，CHECK 为 `^[A-Z]{2}$`；
  - `(organization_id, country_code)` 部分唯一索引——同一组织里一个代码只能属于一个地区；
  - `NULL` 不参与唯一约束（大区/省份没有国家代码）；
  - **不锁取值**：CHECK 只锁形状。客户要 `EU`、我们裁定多国用 `MU`——取值是
    租户可维护的数据，不是写死枚举。
- **契约 `regions.ts`**：`regionSchema` / `createRegionRequestSchema` /
  `updateRegionRequestSchema` 加 `countryCode`（nullable，undefined=不改/null=清空）。
- **API `region-service.ts`**：列、行类型、`RegionRecord`、`RegionUpdateInput`、
  create/update 的 body 都带上 `country_code`；「不传就不写」——避免 PATCH 把
  已有值抹掉（大区/省份本来就没有代码）。
- **测试**：pgTAP 7 条（形状、唯一、可空、财务只读、计调可改）+
  service 6 条（读成 `countryCode`、缺省不出现 `null`、create/update 传参）。
  既有一条断言写死了 select 列串，已更新（加 `country_code`）。

## 关键决策

- **不建 countries 表**：`regions` 已经承载这个结构，再建一张就是同一概念两份
  主数据、两个 id，线路挂一边团号挂另一边，对账永远对不上。
- **CHECK 只锁形状不锁取值**：客户要 `EU`、我们裁定多国用 `MU`——但把具体值写进
  CHECK 就变成「不能改的枚举」，与客户「国家代码由计调维护」矛盾。形状锁死
  （两位大写字母，因为要进团号）、取值开放。
- **不校验「是不是国家级节点」**：树里没有层级类型字段，硬约束会让
  「先建地区再补代码」这个正常流程走不通。交给调用方（计调只给国家节点填）。
- **单条断言更新**：`routes.test.ts` 里有一条写死 select 列串的断言，
  加列后要跟着改——这类精确串断言是刻意写死以发现列集合变化，改它是对的。

## 遇到的问题

- 新增的 service 测试里两个 create 用例 stub 只给了 POST，没给 create 后
  读回记录的 GET，导致 `The region was not persisted`。补上 GET stub 后通过。
- SQL 格式：迁移文件已合规，测试文件不合规。又一次写了只格式化指定文件的
  临时脚本（`format-sql.mjs` 会改写全仓 74 个既有迁移，不能跑）。

## 下一步计划（推荐）

**第 3 步：团号生成规则**。产品类别（cc1aca7）与国家代码（c46f346）两个前置都已就位。

要做的东西：
1. **团号格式**：`120725-GB01-1`（出团日期月日 4 位 + 年 2 位 + 国家码 + 类别码 + 当天序号）；
   - 当天序号按**出团日期**归集（不是开单日），时区 `Asia/Shanghai`；
   - 多国用 `MU`（不是客户说的 `EU`）。
2. **生成函数**：需要 DB 函数（唯一约束 + 并发安全取号），在
   `create_order_with_items` 内完成——因为团号要参与唯一约束、并随订单同一事务写入。
3. **唯一约束**：`(organization_id, tour_code)`；存量自由文本团号**保留不重编号**
   （它是历史凭证）。
4. **不可手改**：订单编辑不再能改 `tour_code`（`update_order_with_items` 里
   `coalesce(..., current_order.tour_code)` 已经保证不覆盖，但创建时需要新路径）。
5. **类别被团号引用后不能删**这个尾巴（上一轮留下的）：团号落地后就能算「被引用」。
6. **界面**：订单表单上的团号从只读自动生成（`tour_code` 目前是自由文本输入）。

**仍需确认的事项**：国家对「2 国以上用 EU」的原话与「用 MU」的裁定，客户是否接受
（我们在字段设计里放行两种值，改起来只是常量）。这不是阻塞项。

## 验证

| 项 | 结果 |
|---|---|
| `pnpm typecheck` | 0 |
| `pnpm test` | 183 files / 3013 tests（+6） |
| `pnpm db:local:verify` | 61/61 pgTAP 文件（+1 新文件 7 断言） |
| `pnpm lint` / `format:check` | 通过 |
| `pnpm schema:check` | 114 迁移匹配 |
| 提交 | `c46f346` |