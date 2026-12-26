# 产品类别主数据（团号规则的前置）

日期：2026-12-18

## 今日完成

按推荐顺序做第 1 步：**产品类别主数据**。它是团号规则（§三 表 4 的
「出团日期 + 国家代码 + 类别代码 + 当天序号」）的直接前置——
客户确认稿要求「类别在『其他分类』里维护」，而全库根本没有这个实体。

- **迁移 `20261219000007_product_categories.sql`**：
  - 表 `product_categories`：`code`（两位数字）/ `name` / `is_active` /
    `sort_order`，`(organization_id, code)` 唯一。
  - **停用而非删除**：客户要「旧类别停用后历史团号继续显示」。
  - **代码不可改**：trigger `product_categories_guard_code` 拦住 UPDATE。
    客户「类别代码可改」与「历史团号继续显示」互斥，裁定历史优先：
    换代码 = 停用旧类别 + 新建新类别。
  - RLS 复用 `route.read` / `route.write`（与 regions 同口径、与迁移同源）。
- **契约 `product-categories.ts`**：`productCategoryCodeSchema`（`^[0-9]{2}$`）、
  列表/新建/改名/删除四组 schema；**update 请求体刻意没有 `code` 字段**。
- **API**：`listProductCategories` / `createProductCategory` /
  `updateProductCategory` / `deleteProductCategory` 四个端点。
- **前端**：产品类别管理页（列表、新建、编辑、启停用），挂在「其他分类」下。
- **测试**：pgTAP 9 条 + 路由 13 条。

## 关键决策

- **代码是业务标识，不是内部 id**：它进团号，所以 `(organization_id, code)` 唯一；
  不同公司各自从 01 起排。
- **不做树**：类别是平级的（拼团/定制团/接机/送机/点对点），加 parent_id
  只会让「类别代码」变成「路径上的哪一段」。
- **代码不可改在 DB 层兜**（trigger），而不是只在应用层：契约里没有 `code`
  字段、service 不写它、trigger 即使被直连 PostgREST 也拦得住。
- **删除与停用分开**：DELETE 只给「误建且未被团号引用」的类别；
  已停用的走 PATCH isActive=false。**尚未实现引用检查**（见下一步计划）。

## 遇到的问题

- `createSupabaseProductCategoryRepository` 一开始把参数写成 `ApiEnvironment`，
  报 "has no properties in common with"——实际应是 `ApiEnvironment['Bindings']`
  （与 regions 工厂同口径）。已改。
- `RestInit` 没有 `prefer` 字段，要放进 `headers: { Prefer: 'return=representation' }`。
- `format:sql:write` 不接受文件参数、会改写全仓 74 个既有迁移——这次没再踩，
  另写了个只处理指定文件的临时脚本（用完即删）。

## 下一步计划（推荐）

**做国家代码**（第 2 步），然后**团号生成函数**（第 3 步）。

**国家代码**：按之前裁定，**并入 `regions` 表加一列 `country_code char(2)`**，
不新建表——`regions` 已经是「大区 → 国家/省份」的树，只是缺代码列。
需要：
1. 迁移 `ALTER TABLE regions ADD COLUMN country_code text CHECK (~ '^[A-Z]{2}$')`；
2. 放行 `EU`/`MU` 这类非 ISO 值（客户明确要 `EU`，我们裁定多国用 `MU`）；
3. 只允许国家级节点（`parent_id IS NOT NULL` 或根级国家）填代码；
4. 计调维护（权限已在 route.write，与 regions 一致）。

**团号生成**（第 3 步）：
- 格式：`120725-GB01-1`（月日 4 位 + 年 2 位 + 国家码 + 类别码 + 当天序号）；
- 当天序号按出团日期归集，时区 `Asia/Shanghai`；
- 唯一约束 + 并发安全取号；
- 存量自由文本团号**保留不重编号**；
- 需要产品类别 + 国家代码都就位后才能做。

## 尚未做的（本轮范围内留的尾巴）

- **类别被团号引用后不能删除**的检查还没写：现在 DELETE 直接删，团号里的
  类别码会指向空。要等团号规则落地后才能算「被引用」。
- 类别还没有接进团号生成（团号规则本身还没做）。
- 员工端「其他分类」只加了产品类别与客户来源；「地区」页面还没建
  （后端有 /api/regions，前端无页）。

## 验证

| 项 | 结果 |
|---|---|
| `pnpm typecheck` | 0 |
| `pnpm test` | 183 files / 3007 tests（+13） |
| `pnpm db:local:verify` | 60/60 pgTAP 文件（+1 新文件 9 断言） |
| `pnpm lint` / `format:check` | 通过 |
| `pnpm schema:check` | 113 迁移匹配 |
| 提交 | `cc1aca7` |