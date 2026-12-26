# 客户类型（同业 / 直客）

日期：2026-12-18

## 今日完成

**客户类型**（提交 `b2a5f20`）。客户确认稿 §一（四）表 5 把客户分成两类入口：
「客户管理」= 同业（B 端，机构结算）、「运营客源管理」= 直客（C 端，个人结算）。
`customers` 表此前没有任何类型字段。

- **迁移 `20261219000013`**：`customers` 加 `customer_kind`（`peer` / `retail`，
  NOT NULL，DEFAULT `'retail'`——存量客户绝大多数是直客，默认值让迁移可回填）。
  `(organization_id, customer_kind)` 部分索引支持按类型筛选。
  **列级授权补 GRANT insert/update (customer_kind)**。
- **契约**：`customerKindSchema` / `CUSTOMER_KIND_LABELS`；列表项、详情、字段形状、
  列表查询（筛选）都带 `customerKind`。
- **API**：客户服务读写带 `customerKind`；创建时走定向 PATCH 补写
  （`create_customer_with_tags` RPC 的参数里没有它，与 gender 同法）；更新直接进 patch。
- **前端**：客户列表加「类型」列与类型筛选（同业/直客，URL 状态同步）；
  客户表单加类型选择——新建时可选，编辑时禁用并提示「建档时确定，之后不可修改」。
- **测试**：pgTAP 8 条（默认 retail、显式 peer、值域、按类型筛选、改类型、跨组织隔离）。

## 关键决策

- **做成列而不是用 customer_tags**：标签是可改可删的自由数据，不能拿来驱动价格、
  账期与统计口径——报表按渠道拆时，标签改一次名报表就断。类型是业务分流的硬依据。
- **默认 retail**：存量客户绝大多数是直客；加 NOT NULL 默认值让迁移无需回填即可用。
- **两条路：创建时可选、编辑时不可改**：类型是建档时的归属，改了会让历史订单/统计
  的口径跟着漂（与「类别代码不可改」同一思路）。前端禁用 + 契约字段可选（更新时不传）。
- **建单时定向 PATCH 补写**：`create_customer_with_tags` 这个 RPC 还要管标签事务，
  不动它；与 gender 的处理方式保持一致（多一次请求，代价小、不动老 RPC 签名）。
- **customers 是列级授权**：新列不补 `GRANT insert/update` 会直接 permission denied。
  这一条这次又踩了一次（订单表上次也踩过）。

## 遇到的问题

- pgTAP 测试里直插带 `id` 报 permission denied——`authenticated` 的 insert 列清单里
  **没有 `id`**（客户 id 由 RPC 生成）。改成不写 id、按 name 定位。
- 两个既有测试写死了 customers 的 select 列串，加列后必须更新（这是刻意写死的
  列集合断言，改它是对的）。
- `CustomerFormModal` 里 `customerKind` 的「创建时提交、编辑时不传」用
  `isEditing.value` 判断——与 `clearOptional` 那套语义并存，别搞混。

## 下一步计划（推荐）

**供应商五视图 / 地接四类 / 门票三渠道**，或 **附件 15MB/10 张**。

推荐先做**供应商视图细分**：
- 菜单已经有「机票 / 地接 / 酒店 / 门票」四个视图，`?view=` 也通了（`e4fff7a`）；
- 但客户要的是**地接四类**（如地接/地接包车/司导/…）与**门票三渠道**——
  这是「类型字典」的进一步细分，现有 `supplierTypes` 是平铺的，不够区分渠道；
- 它复用今天做的字典模式，风险低。

**附件 15MB / 10 张** 也可以做，但需要动 storage 与上传链路，是另一条依赖。

## 剩余未做

| 项 | 状态 |
|---|---|
| 供应商五视图 / 地接四类 / 门票三渠道 | 未做 |
| 导游两步分类 | 未做 |
| 附件 15MB / 10 张 | 未做 |
| 定时提醒（当周出团、已付款/未付款） | 未做 |
| 封团后修改的审批流 | 未做 |
| 发票管理 | 明确不做 |

## 验证

| 项 | 结果 |
|---|---|
| `pnpm typecheck` | 0 |
| `pnpm test` | 183 files / 3019 tests |
| `pnpm db:local:verify` | 65/65 pgTAP 文件 |
| `pnpm lint` / `format:check` | 通过 |
| `pnpm schema:check` | 119 迁移匹配 |
| 提交 | `b2a5f20` |