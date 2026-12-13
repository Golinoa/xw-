# base2 · 基础数据六页 1:1 复刻验收

范围：`/regions`、`/suppliers`、`/routes`、`/customers`、`/customers/recycle`、`/customers/sources`（后者与 `/settings/customer-sources` 同一组件）。
前端：`admin-clean/apps/web-antd`；命令均在该目录下用 `corepack pnpm`。

## 0. 判定口径、证据与实测结果

1:1 的判定沿用任务书的七条：①区块顺序与容器结构一致；②每个按钮/链接都在位且真能点（真路由或真 API）；③每个筛选项真进查询串；④表头列与顺序一致；⑤空/加载/错误/有数据/分页五态齐备；⑥文案与目标站一致（品牌名「有单」）；⑦权限不足时按后端 permissions 收敛。

证据源（只读）：`D:/Coding/UdoneOMS/udone/Docs/research/evidence/pages/{regions,suppliers,routes,customers,customer_tags,settings_customer_sources}.json`。
差异基线 `D:/Coding/UdoneOMS/parity/target-baseline.json` **在仓库里不存在**（`parity/` 是空目录），所以本轮的基线直接用 evidence 的 `tables[].headers` 与 `text` 原文，本文所有「目标站有什么」都摘自这两处，可逐字复核。

### 实测命令与结果

```
cd admin-clean/apps/web-antd
corepack pnpm exec vitest run src/views/regions src/views/trade/suppliers src/views/trade/routes src/views/customer --reporter=dot
```

2026-12-13 实测输出（最终）：`Test Files  9 passed (9)` / `Tests  65 passed (65)`（Duration 3.39s）。9 个文件 = 6 个本轮新增的 parity 静态测试 + `regions-display.test.ts` + `customer-row-display.test.ts`（本轮新增 5 例）+ `src/views/customer/list` 既有测试。

带临时编译用例时是 `Test Files  10 passed (10)` / `Tests  65 passed (65)`（Duration 8.96s）；临时用例已删除，仓库不留残留。

另做了编译级验证（模板/脚本语法，静态代码断言查不出来）：把 7 个 SFC 用静态 `import` 塞进一个临时 vitest 用例跑通（vitest 复用 vite.config 的 Vue 插件，模板会被真编译），随后**删除**该临时用例。`src/views/customer/list/index.vue` 改完行内补详情后，又对单文件重跑了一次同样的编译用例（通过），再删除。

未跑 playwright e2e（按分工要求，5330 端口由主控统一跑）；未 `git commit`；未对全仓跑 lint/format。

只对本轮改过的 4 个 `.vue` 单跑 `corepack pnpm exec eslint --fix`（`regions/index.vue`、`customer/list/index.vue`、`trade/routes/index.vue`、`trade/suppliers/index.vue`）→ 复跑 `0 problems`。**已知环境问题**：本仓库 eslint 把 `parserOptions.project` 指向 `tsconfig.node.json`，对 `src/**/*.ts` 一律报 `Parsing error: ... does not include this file`——未改动的 `src/lib/format.ts` 同样报，说明是既有配置问题、不是本轮引入；`.ts` 的语义检查由 vitest（含 TS transform）与 `vue-tsc` 覆盖。

## 1. `/regions` 地区管理

### 目标站有什么（evidence `regions.json`，URL https://trip.lipseo.com/regions）

- 页头：`地区管理` + `创建树形结构的目的地地区`。
- 工具条：未勾选时只有 `添加地区` 一个按钮。
- 表头（`tables[0].headers`）：`空(勾选列) | 名称 | 子地区数 | 关联订单 | 订单金额 | 排序 | 操作`。
- 行样例：`广东省内 3 0 - 0 编辑 子地区 删除`，其下紧跟 `湛江 0 0 - 0`、`广州 0 0 - 0`…（父子靠行序+缩进体现；叶子「子地区数」是 `0`，不是破折号）。
- 弹窗 `添加地区` 字段：`_token, parent_id, name, sort_order`。

### 本地实现成什么

文件：`admin-clean/apps/web-antd/src/views/regions/index.vue`、`regions-display.ts`。

- 数据源：`api.call('listRoutes')` 拉线路（最多 `REGION_MAX_PAGES × REGION_PAGE_SIZE` 条），用线路上的 `region` 自由文本 `splitRegionPath` → `buildRegionTree` 推导父子树；被截断时出 `regions.footNote{limit}` 脚注。**没有调不存在的 `listRegions`**（parity 测试里 `expect(source).not.toContain('listRegions')`）。
- 表头与顺序逐列一致，勾选列宽 44px。
- 「子地区数」= `regionChildCountText(node)` → `childCount`，叶子显示 `0`（对齐目标站）。
- 「关联订单」= `regionOrderCountText(node)` → `0`（契约里没有地区→订单聚合字段，取目标站种子态的值）；「订单金额」= `-`（目标站本来就是 `-`）。
- 「排序」= 同级 1 基派生序（不是后端字段，与目标站 `0/1/2/3` 的语义一致）。
- 行内三个动作：`编辑` / `子地区` / `删除`（Popconfirm，标题 `regions.deleteConfirm{name}`）。三者都打开缺口弹窗（`regions.gapActionTitle` + `gapNotice`），弹窗原文说明「没有 /api/regions 与 region 表，本页树由线路「所属地区」推导」，**不假装成功**。
- 勾选后才出现 `selectedCount{count}` + `批量删除`（Popconfirm `batchConfirm{count}`）+ `取消选择`（与目标站 JS 控制的显隐一致）。
- 五态：`…` 加载行、`暂无地区记录`、`loadFailed` + `retry`、截断脚注、`total{total}`。
- 权限：读 `route.read`、写 `route.write`（后端没有 `region.*` 权限），无权限块 `data-testid="regions-no-permission"`。

### 验收怎么点

1. 打开 `/regions`：页头「地区管理 / 创建树形结构的目的地地区」，下方蓝色缺口提示条。
2. 树按线路 `region` 展开，父子缩进；父行有折叠箭头（`aria-label` 走 `regions.expand`/`regions.collapse`）。
3. 点 `添加地区` → 填名称 → 保存：弹「缺地区接口」说明，列表不变（没有伪造成功）。
4. 勾一行 → `批量删除` → 确认：同一个缺口说明。
5. 清空数据源或断网刷新：分别看到空态、错误态+重试。

### 仍未对齐（逐条，带证据来源）

1. 增删改不落库：后端没有 `/api/regions`、没有 region 表（`udone/packages/contracts` 里无 region 契约）——证据：契约源码 + 本页 gapNotice。
2. 「关联订单 / 订单金额」不是真实统计：无地区→订单聚合接口；关联订单恒 `0`（目标站种子态），订单金额恒 `-`。证据 `regions.json` 全部数据行。
3. 树是线路文本推导，不是地区主数据：目标站有 `parent_id`；本地父子关系受自由文本写法影响（分隔符不同会拆成不同父级）。

## 2. `/suppliers` 供应商管理

### 目标站有什么（`suppliers.json`，https://trip.lipseo.com/suppliers）

- 页头：`供应商管理` + `管理合作供应商信息，包括类型、联系人、联系方式等`。
- 工具条：`回收站`、`添加供应商`。
- 筛选条：`关键词 | 类型(全部类型, 地接公司, 其它成本, 门票, 酒店, 机票, 保险, 车队, 签证, 导游) | 结算类型(全部结算, 非月结, 月结) | 搜索 | 重置`。
- 表头：`空 | 名称 | 类型 | 结算 | 联系人 | 电话 | 备注 | 添加人 | 关联订单 | 供应商成本 | 状态 | 操作`（11 列）。
- 空态：`暂无供应商记录`。
- 弹窗 `添加供应商`：`name, type, settlement_type, contact_person, contact_phone, remark, is_active`；`编辑供应商` 多一个 `_method`。

### 本地实现成什么

文件：`src/views/trade/suppliers/index.vue`、`supplier-display.ts`。

- 12 列（多勾选列），列序与目标站 11 列一致；`添加人 / 关联订单 / 供应商成本` 三列渲染 `-`（`supplierSchema` 无 `createdByName/orderCount/costTotal`）。
- 筛选：关键词→后端 `keyword`；结算→后端 `settlement`（`per_trip/monthly` 显示 非月结/月结）；**类型→后端没有 `type` 参数**，因此 `fetchAllPages`（10×100）后本地筛，页面 `filterScopeNote` 明写作用范围。
- 类型下拉 9 项与目标站同序（`SUPPLIER_TYPE_VALUES`：`local_agent/other_cost/ticket/hotel/flight/insurance/fleet/visa/guide`）。
- 表单：名称*/类型*/结算*/联系人*/电话* 必填（`nameRequired`/`typeRequired`/`contactRequired`/`phoneRequired`），备注 ≤2000，启用 checkbox；编辑带 `version` 乐观锁。
- 行内：编辑 / 启用·停用（`updateSupplier{isActive}`）/ 删除（Popconfirm，`409 OBJECT_REFERENCED` 时提示被订单引用）。
- `回收站` → `openGap('suppliers.recycleGapTitle')` + `recycleGapNotice`（后端无供应商回收站）。
- 五态 + 总条数 + 每页条数。

### 验收怎么点

1. 打开 `/suppliers`，页头与说明逐字对齐；工具条顺序 `回收站` → `添加供应商`。
2. 输入关键词 + 选结算 → 点 `搜索`：请求 query 里出现 `keyword` 与 `settlement`（后端真过滤）。
3. 选任意类型 → 出现 `filterScopeNote`（说明只作用于已加载数据）。
4. `添加供应商`：空提交 → 四条必填提示逐条出现；填全后保存 → 新行出现在列表。
5. 行内 `删除`：Popconfirm 确认后调用 `deleteSupplier`；被引用时显示 409 文案而不是假成功。
6. 点 `回收站`：弹缺口说明。

### 仍未对齐

1. 类型筛选不是服务端筛选（`listSuppliers` 只有 `keyword/settlement/activeOnly`）；要完全一致需后端加 `type` 参数。
2. 添加人 / 关联订单 / 供应商成本无数据来源（契约字段缺失）。
3. 回收站无后端（无删除-恢复端点对）。

## 3. `/routes` 线路管理

### 目标站有什么（`routes.json`，https://trip.lipseo.com/routes）

- 页头：`线路管理` + `管理旅行线路信息，包括名称、类型、所属地区、出发城市等`。
- 工具条：`自组团统计`、`回收站`、`添加线路`。
- 筛选条：`关键词 | 地区(全部地区) | 类型(全部类型) | 搜索 | 重置`。
- 表头：`空 | 线路名称 | 类型 | 所属地区 | 出发城市 | 天数 | 描述 | 添加人 | 关联订单 | 订单金额 | 状态 | 操作`（11 列）。
- 空态：`暂无线路记录`。
- 弹窗 `添加线路`：`name, route_type_id, region_id, departure_city, days, description, is_group, target_headcount, group_deadline, is_active`；编辑多 `_method` 与 `group_status`。

### 本地实现成什么

文件：`src/views/trade/routes/index.vue`、`route-display.ts`。

- 11 列 + 勾选列，列序一致；`添加人 / 关联订单 / 订单金额` 三列 `-`（契约无这些字段）。
- `自组团统计`：`openStats()` 拉全量线路后用 `selfGroupStats{total,selfGroup,nonSelfGroup,rate}` 出弹窗；列表里自组团行带 `routes.selfGroupBadge` 徽标。
- 筛选：关键词→后端 `keyword`；地区/类型→前端本地筛（`distinctValues` 出地区下拉）+ `filterScopeNote`。
- 表单：名称*/类型*/地区*/出发城市*/天数* 必填（`nameRequired/typeRequired/regionRequired/departureRequired/daysRequired`）、自组 checkbox `isSelfGroup`、备注；目标站的目标人数/成团截止日/成团状态在契约里不存在 → 表单内 `gapFields` 明文说明，不造字段。
- 行内：编辑 / 启停 / 删除；勾选后 `批量删除`（`batchConfirm{count}` → 逐条 `deleteRoute`，统计 `batchDone{count}` / `batchPartial{done,failed}`）。
- `回收站` → gap 弹窗（`recycleGapNotice`）。

### 验收怎么点

1. 打开 `/routes`：工具条顺序 `自组团统计` → `回收站` → `添加线路`。
2. 点 `自组团统计`：弹窗给出总数/自组/非自组/占比，数字来自真实 `listRoutes` 全量。
3. 关键词搜索 → 请求带 `keyword`；选地区或类型 → 出现范围提示，列表按本地筛变化。
4. `添加线路` 空提交 → 五条必填提示；填全保存 → 新行出现，状态列可按权限启停。
5. 勾 2 行 → `批量删除` → 确认：全部成功出 `batchDone`，部分失败出 `batchPartial`。

### 仍未对齐

1. 目标站弹窗的 `target_headcount / group_deadline / group_status` 契约里没有（`createTourRouteRequestSchema` 只有 `name/routeType/region/departureCity/days/isSelfGroup/remark`）→ 表单内 `gapFields` 说明。
2. 地区/类型筛选非服务端（`listRoutes` 只有 `keyword/activeOnly`）。
3. 无线路回收站端点。
4. 添加人 / 关联订单 / 订单金额无字段。

## 4. `/customers` 客户管理

### 目标站有什么（`customers.json`，https://trip.lipseo.com/customers）

- 页头：`客户管理` + `管理客户信息，包括名称、联系方式、证件号码等`。
- 工具条：`客户标签`（→ /customers/tags）、`回收站`、`导出全部`、`添加客户`。
- 筛选条：`关键词 | 标签(全部…) | 生日(全部 / 本月生日客户 / 30天内生日客户) | 搜索 | 重置`。
- 表头（14 列）：`空 | 客户名称 | 电话 | 证件号 | 性别 | 年龄 | 生日 | 渠道来源 | 备注 | 标签 | 附件 | 添加人 | 订单数 | 总消费 | 操作`。
- 空态：`暂无客户`。
- 弹窗 `添加客户`：`name, phone, email, id_number, customer_source_id, birthday, birthday_calendar, remark`；编辑多 `_method`。

### 本地实现成什么

文件：`src/views/customer/list/index.vue`、`customer-form-modal.vue`。

- 14 列顺序逐列一致。
- 证件号 / 生日 / 备注 **不是**列表字段（`customerListItemSchema` 只有 id/name/phoneMasked/emailMasked/sourceName/tags/createdAt/updatedAt），所以加载完一页后按当前页逐行补拉 `getCustomer`（详情有 `idNumberMasked` / `birthday` / `remark`），并发 4，命中缓存不重复拉；某行失败（无 sensitive 权限、行刚被别人删）只该行留 `-`，不影响列表。年龄由生日现算（`computeAge`：整岁、生日当天进岁、未来日期给 `-`）。
- 仍恒为 `-` 的四列：`性别`（详情契约也没有 gender）、`附件`、`添加人`、`订单数`、`总消费`；页面底部一行 `customers.gapFields` 写明。
- 工具条顺序与目标站一致：`客户标签` → `回收站`（真实路由 `/customers/recycle`）→ `导出全部`（缺口弹窗 `exportGapTitle`，未选行时 `exportSelectedEmpty`）→ `添加客户`。
- 筛选：关键词→`keyword`；标签→`tagId`；生日三档（全部/本月/30 天）前端按已加载列表算 + `birthdayGapNote` 说明后端无 birthday 查询参数。
- 弹窗（`customer-form-modal.vue`）：名称*/电话*/渠道来源* 必填（`phoneRequired`、`sourceRequired`），证件类型与证件号成对校验，生日 `YYYY-MM-DD`，邮箱/证件号在脱敏不可读时禁止覆盖（敏感权限 `customer.sensitive.read`）。
- 行内：查看 / 编辑 / 删除（`deleteConfirm`）；勾选后批量删除逐条调 `deleteCustomer`，文案 `batchConfirm{count}`。
- 疑似重复客户提示走 `shell.customers.duplicateTitle/duplicateHint{count}/duplicatePhoneHidden`（只引用，不改 shell.json）。
- 权限：`customer.read` / `customer.write` / `customer.restore`，无权限块 `data-testid="customers-no-permission"`。

### 验收怎么点

1. 打开 `/customers`：页头说明与工具条顺序逐字对齐；空库时 `暂无客户`。
2. 关键词搜索 → 请求带 `keyword`；选标签 → 请求带 `tagId`；选「本月生日客户」 → 列表按生日过滤并出现 `birthdayGapNote`。
3. `添加客户` 空提交 → 名称/电话/渠道来源三条必填提示；证件类型选其一而证件号空 → 成对校验提示。
4. 行内 `删除` → Popconfirm → `deleteCustomer`；删除后到 `回收站` 能看到该客户。
5. 点 `导出全部` → 缺口弹窗说明无导出接口。
6. 用只读角色登录 → 写按钮消失，仅剩查看与回收站入口。

### 仍未对齐

1. 目标站弹窗是 `id_number` 单字段 + `birthday_calendar`（阳历/阴历）；契约是 `idType` + `idNumber` 成对、没有 `birthdayCalendar`。证件类型是契约扩展，**阴历生日选项在本地没有**（缺契约字段）。
2. `性别` 无字段（`customerDetailSchema` 里没有 gender）；`附件` 无字段（列表与详情都没有 attachments）。
3. `添加人 / 订单数 / 总消费` 无聚合接口。
4. 无导出接口；无批量删除端点（只能循环 `deleteCustomer`）。
5. 生日筛选是前端本地（`listCustomers` 没有 birthday 参数）。
6. **N+1 成本**：证件号/生日/备注 靠逐行 `getCustomer` 补齐，一页 20 行就是 20 次请求（并发 4）。根因是列表项缺字段，正解是后端给 `listCustomers` 加 `idNumberMasked / birthday / remark`（第 7 节第 10 项），加完删掉 `enrichRows` 即可，列位与文案不用动。
7. `生日` 列原样输出后端 `YYYY-MM-DD`；目标站快照是空库，无法逐字校对日期格式。

## 5. `/customers/recycle` 客户回收站

### 目标站有什么

**evidence 里没有客户回收站快照**（`evidence/pages` 下无 `customers_recycle.json`；同类只有 `orders_trash.json`、`leads_trash.json`）。可参照的 `orders_trash.json`：表头 `空 | 订单号 | 客户 | 产品 | 订单金额 | 原状态 | 创建人 | 删除时间 | 操作`，脚注「恢复的订单将回到原来的状态，彻底删除后不可恢复。」。
客户回收站的列按「客户列表列 + 删除时间 + 操作」推导：`colName / colPhone / colIdNumber / colSource / colTags / colDeletedAt / colAction`。

### 本地实现成什么

文件：`src/views/customer/recycle/index.vue`。

- `listDeletedCustomers(page/pageSize/keyword)` 真接口；`restoreCustomer` 单条恢复；勾选后 `batchRestore` 逐条恢复并统计结果。
- `彻底删除` → 缺口弹窗 `purgeGapTitle` + 页面常驻说明 `noPurgeNotice`（后端无 purge 端点）。
- 关键词搜索进查询串；`暂无`/`没有匹配`/错误重试/每页条数齐备。
- 权限 `customer.restore`，无权限块 `data-testid="customer-recycle-no-permission"`。

### 验收怎么点

1. 客户列表删一个客户 → 打开 `/customers/recycle`，该行出现，`删除时间` 有值。
2. 行内 `恢复` → 该行消失，回客户列表能搜到。
3. 勾多行 → `批量恢复` → 全部成功提示一次。
4. 点 `彻底删除` → 缺口说明（不假装删除成功）。

### 仍未对齐

1. 无目标站回收站快照（evidence 缺 `customers_recycle.json`），列集合待补采后再校准。
2. 无彻底删除端点（契约无 purge）。
3. 批量恢复是循环调用，不是批量端点。

## 6. `/customers/sources` 客户来源渠道（同 `/settings/customer-sources`）

### 目标站有什么（`settings_customer_sources.json`）

- URL：https://trip.lipseo.com/settings/customer-sources；页面里 `客户来源渠道` 出现两次（设置页签 + 页头）。
- 工具条：`添加渠道`。
- 表头只有 4 列：`名称 | 排序 | 状态 | 操作`——**没有「上级」列**。
- 44 行，顺序是「顶级渠道在前、其子渠道紧随」：`旅游平台 (OTA)` 后紧跟 `携程 / 去哪儿 / 飞猪 / 同程旅行 / 美团酒旅 / Booking / Agoda（境外）`。
- 每行按钮都是 `添加 编辑 删除`；状态列显示 `启用`。
- 弹窗 `添加渠道`：`parent_id(select) / name(required) / sort_order`；`编辑渠道` 另加 `_method` 与 `is_active`。

### 本地实现成什么

文件：`src/views/customer/sources/index.vue`。

- 只有 4 列（parity 测试断言源码里**不含** `customerSources.colParent`）。
- `orderedSources`（computed）：顶级优先，子级紧随父级；同级按 `sortOrder` 再 `name.localeCompare(name,'zh-Hans-CN')`；子渠道名前加 `└`。
- 行内：`添加`（只在顶级行）/ `编辑` / `删除`；`parentLock` 记录「在 X 下添加」，`modalTitle` 输出 `addTitle` / `addChildTitle{parent}` / `editTitle`。
- 弹窗字段：名称*/上级 `Select`（编辑时 disabled）/ 排序 `InputNumber` / 编辑时的启用 `Checkbox`；校验 `nameRequired`、`nameConflict`。
- API：`listCustomerSources({includeInactive:'1'})`（停用渠道也显示，与目标站状态列一致）、`createCustomerSource{name,sortOrder,parentId?}`、`updateCustomerSource{isActive,name,sortOrder}`（带 `params.sourceId`；契约 update 不收 `parentId`，所以编辑时上级锁定）、`deleteCustomerSource`。
- 五态 + `total{total}` + `gapNote`；权限 `customer.read` / `customer.write`，无权限块 `data-testid="customer-sources-no-permission"`。

### 验收怎么点

1. 打开 `/customers/sources`：表头只有 名称/排序/状态/操作。
2. `添加渠道` 空提交 → `请填写渠道名称`；填名保存 → 新行按排序插入。
3. 顶级行点 `添加` → 弹窗标题「在「X」下添加子渠道」，保存后子行出现在父行下方并带 `└`。
4. 行内 `编辑` → 上级锁定、可改名称/排序/启用；保存后状态列跟着变。
5. `删除` → `确定删除渠道「X」？` → 行消失。
6. 同一条路由 `/settings/customer-sources` 打开验证同一组件。

### 仍未对齐

1. 目标站是 44 行真实渠道数据；本地显示真实 API 列表（空库即空表），不预置数据。
2. `updateCustomerSource` 不接受 `parentId`（契约限制）→ 编辑时不能改上级，与目标站表现一致但原因不同。

## 7. 接口缺口清单（给后端，按页归并）

| # | 缺的东西 | 影响页面 | 现状 |
| --- | --- | --- | --- |
| 1 | `/api/regions` CRUD + region 表（含 parent_id） | /regions | 全部写操作走缺口弹窗，树由线路文本推导 |
| 2 | 地区→订单聚合（关联订单数 / 订单金额） | /regions | 恒 `0` / `-` |
| 3 | `listSuppliers` 加 `type` 查询参数 | /suppliers | 前端本地筛 + 范围提示 |
| 4 | 供应商回收站（删除→恢复） | /suppliers | 回收站按钮走缺口弹窗 |
| 5 | 供应商 `createdByName / orderCount / costTotal` | /suppliers | 三列 `-` |
| 6 | 线路 `targetHeadcount / groupDeadline / groupStatus` | /routes | 表单内 `gapFields` 说明 |
| 7 | 线路 `createdByName / orderCount / orderAmount` | /routes | 三列 `-` |
| 8 | `listRoutes` 加 `region` / `routeType` 查询参数 | /routes | 前端本地筛 + 范围提示 |
| 9 | 线路回收站 | /routes | 缺口弹窗 |
| 10 | `listCustomers` 列表项加 `idNumberMasked / birthday / remark` | /customers | 现按行 `getCustomer` 补齐（N+1，并发 4 + 缓存） |
| 10b | 客户 `gender / attachments / createdByName / orderCount / totalSpend` | /customers | 列 `-`（性别与附件连详情都没有） |
| 10c | 客户 `birthdayCalendar`（阳历/阴历） | /customers | 表单无阴历选项 |
| 11 | 客户导出接口 | /customers | `exportGapTitle` 弹窗 |
| 12 | 客户批量删除端点 | /customers | 循环 `deleteCustomer` |
| 13 | 客户彻底删除 purge | /customers/recycle | `purgeGapTitle` + `noPurgeNotice` |
| 14 | `listCustomers` 加生日范围参数 | /customers | 前端本地筛 + `birthdayGapNote` |
| 15 | 客户回收站批量恢复端点 | /customers/recycle | 循环 `restoreCustomer` |

## 8. 本轮改动的文件

页面 / 逻辑：

- `admin-clean/apps/web-antd/src/views/regions/index.vue`（关联订单列 `0`、子地区数叶子 `0`、去掉行内多余的线路数文案、注释去掉 `alert()` 字样）
- `admin-clean/apps/web-antd/src/views/regions/regions-display.ts`（`regionChildCountText` 叶子回 `0`；新增 `regionOrderCountText`）
- `admin-clean/apps/web-antd/src/views/regions/regions-display.test.ts`（叶子断言改 `0`）
- `admin-clean/apps/web-antd/src/views/trade/suppliers/index.vue`、`supplier-display.ts`
- `admin-clean/apps/web-antd/src/views/trade/routes/index.vue`、`route-display.ts`
- `admin-clean/apps/web-antd/src/views/customer/list/index.vue`（行内补详情：`rowDetails` + `enrichRows`；证件号/年龄/生日/备注四列改为真实渲染）、`customer-form-modal.vue`
- `admin-clean/apps/web-antd/src/views/customer/list/customer-row-display.ts`（新增：`computeAge`、`rowDetailCell`、`MISSING_CELL`）+ `customer-row-display.test.ts`（新增 5 个用例）
- `admin-clean/apps/web-antd/src/views/customer/recycle/index.vue`
- `admin-clean/apps/web-antd/src/views/customer/sources/index.vue`

i18n（`business-resources` 命名空间，zh-CN 与 en-US 同步）：

- `admin-clean/apps/web-antd/src/locales/langs/{zh-CN,en-US}/business-resources.json`：补 `regions.expand/collapse/batchConfirm/footNote`、`suppliers.keywordLabel/settlementFilter/createTitle/created/updated/deleted/enabled/disabled/actionFailed/recycleGapNotice/contactRequired/phoneRequired`、`routes.keywordLabel/regionLabel/typeLabel/batchDelete/cancelSelection/selectedCount/batchConfirm/batchDone/batchPartial/createTitle/created/updated/deleted/enabled/disabled/actionFailed/recycleGapNotice/typeRequired/regionRequired/departureRequired/daysRequired`、`customers.keywordLabel/createTitle/created/updated/deleted/actionFailed/exportSelectedEmpty/birthdayGapNote/phoneRequired/sourceRequired`、`customerRecycle.noPurgeNotice`、`customerSources.nameRequired/nameConflict/created/updated/deleted/saveFailed/addChildTitle`。
- 页面文案一律用 `business-resources.<ns>.<key>` 前缀（locales 的 `loadLocalesMapFromDir` 以文件名为前缀，见 `src/locales/index.ts:22-27`）。

测试：

- `src/views/regions/regions.parity.test.ts`
- `src/views/trade/suppliers/suppliers.parity.test.ts`
- `src/views/trade/routes/routes.parity.test.ts`
- `src/views/customer/list/customers.parity.test.ts`
- `src/views/customer/recycle/recycle.parity.test.ts`
- `src/views/customer/sources/sources.parity.test.ts`
- `src/views/customer/list/customer-row-display.test.ts`

## 9. 下一步（未做，需要决策/补采）

1. 补采 `/customers/recycle` 的目标站快照（`evidence/pages/customers_recycle.json`），再校正列集合与脚注文案。
2. 后端补齐第 7 节表格里的 1、3、8、10、11、13 项后，把对应的「缺口弹窗 / 本地筛 / `-`」换掉；替换点已在各页 parity 测试里钉死（`gapActionTitle`、`filterScopeNote`、`exportGapTitle`、`purgeGapTitle`）。
3. 目标站 `suppliers.json`/`routes.json` 的「回收站」是真实页面；拿到端点后这两页的 gap 弹窗应改成真路由。
