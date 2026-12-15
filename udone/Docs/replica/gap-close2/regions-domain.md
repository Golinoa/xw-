# regions-domain：/regions 从「线路自由文本推导」改成真地区主数据

工作区 D:/Coding/UdoneOMS（本任务未执行任何 git 命令）。日期 2026-12-15。

## 0. 一句话结论

`/api/regions` 的 表 → 契约 → 服务 → 路由 → 页面 整条链路打通，`/regions` 页是可增删改的真树；线路表单与新建订单的地区选择改读主数据（保留自由文本兜底）；三处 gap 文案（`regions.gapNotice`、`regions.gapActionTitle`、`business-orders.list.regionGap`）连同模板引用一起删除。后端 regions 38 个用例、订单模块 114 个用例（含 regions）、契约 94 个用例、前端 51 个用例全绿；我改的文件在 eslint / vue-tsc / tsc 下零告警。

## 1. 改动文件（全路径 + 行号）

### 1.1 数据库迁移

- `udone/supabase/migrations/20261216100003_regions.sql`（新文件，151 行）
  - 21-35 建表 `public.regions`；40-42 根级唯一索引 `regions_root_name_key`；45-47 子级唯一索引 `regions_child_name_key`；51 树查询索引 `regions_organization_tree_idx`。
  - 54/57 表与列注释；60 `ALTER TABLE public.regions enable ROW level security;`；63-67 `REVOKE ALL ... FROM public, anon, authenticated;`；72-77 `GRANT SELECT, INSERT, UPDATE, DELETE ... TO authenticated;`；81-86 同权限给 `service_role`；89-151 四条策略 `regions_select_reader` / `regions_insert_writer` / `regions_update_writer` / `regions_delete_writer`。

### 1.2 契约

- `udone/packages/contracts/src/regions.ts`（新文件）：`regionSchema`（含 `path` / `childCount` / `routeCount`）、`createRegionRequestSchema`、`updateRegionRequestSchema`、`regionParamsSchema`、`regionListQuerySchema`、`regionListResponseSchema`、`regionResponseSchema`、`regionDeletedResponseSchema`。
- `udone/packages/contracts/src/routes.ts`：35 与 41-42 新增 import；1232-1262 新增 4 条路由 `listRegions`(1239) / `createRegion`(1245) / `updateRegion`(1251) / `deleteRegion`(1257)。
- `udone/packages/contracts/src/errors.ts`：86 `REGION_NAME_CONFLICT`、93 `REGION_REFERENCED`。
- `udone/packages/contracts/src/errors.test.ts`：28-29 期望对象、57-58 `expectTypeOf` 联合类型同步新增两码（不改这两处测试必红）。
- `udone/packages/contracts/src/index.ts`：34 `export * from './regions';`。

### 1.3 后端

- `udone/apps/api/src/modules/regions/region-service.ts`（新文件，约 470 行）：`RegionRecord`(44) / `RegionCreateInput`(58) / `RegionUpdateInput`(64) / `RegionListFilter`(70) / `RegionListResult`(75) / `RegionRepository`(80)；错误类 `RegionNameConflictError`(93) / `RegionReferencedError`(101) / `RegionParentNotFoundError`(112) / `RegionCycleError`(120)；纯函数 `splitRegionRegionText`(137) / `regionMatchesRoute`(151) / `buildRegionRecords`(187)；仓储 `createSupabaseRegionRepository`(231)。
- `udone/apps/api/src/modules/regions/routes.ts`（新文件）：`regionRoutes`(35)，GET(80) / POST(96) / PATCH(111) / DELETE(129)，每个 handler 都 `requireAuth() + requirePermission()`。
- `udone/apps/api/src/modules/regions/region-service.test.ts`（新文件，22 用例）、`routes.test.ts`（新文件，16 用例）。
- `udone/apps/api/src/middleware/auth.ts`：11 行 import `RegionRepository`，55 行 `REGION_REPOSITORY?: RegionRepository;`（测试注入点）。
- `udone/apps/api/src/index.ts`：26 import `regionRoutes`，92 `app.route('/', regionRoutes);`。注册顺序无风险：`/api/regions` 与 `/api/routes/:routeId` 不同前缀，不会被 `:id` 路由吃掉。

### 1.4 订单筛选（地区筛选从「后端明确不筛」变成真筛）

- `udone/apps/api/src/modules/orders/order-service.ts`：931 `quotedInList`、935 `routeNamesForFilter`、1069-1073 在 `buildFilter` 里把 regionId / routeTypeId 解析成线路名后写 `route_name = in.(...)`。
- `udone/apps/api/src/modules/orders/order-service.test.ts`：新增两个用例，删掉旧的「接受 region 但不筛」。

### 1.5 前端

- `admin-clean/apps/web-antd/src/views/regions/index.vue`（533 行，全量重写）：`listRegions`(102) / `createRegion`(184) / `updateRegion`(178,280,285,289) / `deleteRegion`(221,242)；`regionNameTaken`(170) 前端先挡同级重名；`regionParentChoices`(61) 上级候选；`regionSwapTarget`(270) 上/下移；testid `regions-no-permission`(315)、`regions-add`(324)、`regions-search`(333)、`regions-batch-delete`(353)、`regions-form-parent`(500)、`regions-form-name`(511)。
- `admin-clean/apps/web-antd/src/views/regions/regions-display.ts`（469 行）：新增 `RegionRecordRow`(271) / `RegionDisplayRow`(282) / `flattenRegionRecords`(298) / `descendantRegionIds`(365) / `regionParentChoices`(388) / `regionNameTaken`(405) / `regionSwapTarget`(422) / `regionNameChoices`(448)；并修掉「折叠后子树被当成孤立根节点重铺」的缺陷（`markHidden`，326-335 区段）。
- `admin-clean/apps/web-antd/src/views/regions/regions-display.test.ts`（254 行，27 用例）。
- `admin-clean/apps/web-antd/src/views/regions/regions.parity.test.ts`（7 用例，旧断言「树来自 listRoutes / 缺接口明说缺口」翻转为「来自 /api/regions、gap 文案已删、删除被引用要给引用数」）。
- `admin-clean/apps/web-antd/src/views/trade/routes/index.vue`（1267 行）：23 import；145-146 `loadRegions` 用 `regionNameChoices`；157-160 `ensureRegion` 手输新名先 `createRegion`；415 提交前 `await ensureRegion(region)`；944-949 `<datalist id="routes-region-options">` 自由文本兜底。
- `admin-clean/apps/web-antd/src/views/trade/routes/route-form-modal.vue`（225 行）：8 / 192 `AutoComplete`；22 import；54-55 `loadRegions`；63-66 `ensureRegion`；125 提交前建地区（`order-form-modal.vue` 复用本组件，订单里的线路表单同样受益）。
- `admin-clean/apps/web-antd/src/views/trade/routes/routes-region.parity.test.ts`（新文件，4 用例）。
- `admin-clean/apps/web-antd/src/views/trade/order/index.vue`（1489 行）：24 import `flattenRegionRecords`；460 `regionOptions: ref<LookupOption[]>`；511-512 地区选项来自 `listRegions`（value 是 region id，label 按层级缩进）；532-537 历史自由文本名作为兜底项追加；1109 模板按 `region.value` / `region.label` 渲染。

### 1.6 i18n（zh-CN 与 en-US 同步）

- `admin-clean/apps/web-antd/src/locales/langs/{zh-CN,en-US}/business-resources.json` regions 块：**删** `gapNotice` / `gapActionTitle`；**加** `search`(zh 196 / en 196)、`nameDuplicate`(197)、`deleteReferenced`(203)、`batchDeletePartial`(205)、`moveUp`(206)、`nameRequired`(210)、`footNote`(215，改写为「线路数按线路所属地区与地区路径 / 名称匹配统计（含子地区）」)。
- `admin-clean/apps/web-antd/src/locales/langs/{zh-CN,en-US}/business-orders.json`：**删** `regionGap`（原 236 行）、`regionAll`(230) / `routeTypeAll`(231) 保留。
- `admin-clean/apps/web-antd/src/locales/langs/{zh-CN,en-US}/shell.json`：363 `formRegion`、364 `formRegionPlaceholder`、365 `regionFromMaster`。
## 2. 迁移 DDL 要点

1. 表：`id uuid PRIMARY KEY DEFAULT gen_random_uuid()`、`organization_id uuid NOT NULL REFERENCES public.organizations (id) ON DELETE RESTRICT`、`name text NOT NULL CHECK (length(btrim(name)) > 0)`、`parent_id uuid`、`sort_order integer NOT NULL DEFAULT 0`、`created_at` / `updated_at timestamptz NOT NULL DEFAULT now()`。
2. **父级不可能跨组织**：复合外键 `FOREIGN KEY (parent_id, organization_id) REFERENCES public.regions (id, organization_id)`，用约束保证而不是靠每个调用点记得传对；另有 `CHECK (parent_id IS NULL OR parent_id <> id)` 挡自指。
3. 唯一性拆成两条**部分唯一索引**：`regions_root_name_key (organization_id, name) WHERE parent_id IS NULL` 与 `regions_child_name_key (organization_id, parent_id, name) WHERE parent_id IS NOT NULL`。只用一条 `(organization_id, parent_id, name)` 的 UNIQUE 会因 NULL 互不相等而允许无限个同名根地区——那正是要防的重复主数据。
4. RLS：`ALTER TABLE public.regions enable ROW level security;` + `REVOKE ALL ON public.regions FROM public, anon, authenticated;` + `GRANT SELECT, INSERT, UPDATE, DELETE ... TO authenticated`（业务走调用方 JWT，不是 service_role）+ 同权限给 `service_role`（运维 / 迁移用）。
5. 四条策略都带 `organization_id = (SELECT public.current_organization_id())`；读用 `(SELECT public.has_permission('route.read'))`，增 / 改 / 删用 `route.write`。**复用 route.read / route.write 是刻意的**：地区是线路的基础资料（`routes.region` 列就在线路上），另立权限常量会让「谁能改地区」与「谁能改线路」出现两个不一致的答案；且这两个权限已由 `20261115000006_route_master.sql:44-52` 种进 `organization_role_permissions`，不需要再种一次。
6. **没有建 RPC 函数**，所以本迁移没有函数级的 REVOKE / GRANT（任务书第 3 条允许「按 RLS 策略放开」）。理由：项目里的 RPC 约定是自己写 plpgsql 函数体（`SET search_path = ''` 等一堆硬规则），而地区 CRUD 全是单表增删改查 + 一次引用计数；直连 PostgREST 表 + RLS 策略少一层函数，就少一次 404 / 500 的机会。引用检查（子地区数、线路名命中数）放服务层，因为要返回结构化的 `details { childCount, routeCount }`。

## 3. 新增 / 变更 API 契约

| 方法 | 路径 | 请求 | 响应 | 错误 |
| --- | --- | --- | --- | --- |
| GET | `/api/regions` | `?keyword=`（≤50） | `{ items: Region[], total }`，**扁平 + 服务端算好的 path** | 401 / 403（缺 route.read） |
| POST | `/api/regions` | `{ name(1..50), parentId?: uuid\|null, sortOrder?: 0..100000 }` | 201 `{ region }` | 400 VALIDATION_ERROR / 404 NOT_FOUND（父级不存在）/ 409 REGION_NAME_CONFLICT / 403 |
| PATCH | `/api/regions/:regionId` | `{ name?, parentId?, sortOrder? }`（至少一个） | 200 `{ region }` | 400（空 PATCH 或成环）/ 404 / 409 REGION_NAME_CONFLICT / 403 |
| DELETE | `/api/regions/:regionId` | — | 200 `{ deletedRegionId }` | 404 / **409 REGION_REFERENCED**（`details = { childCount, routeCount }`）/ 403 |

`Region` 字段：`id`、`name`、`parentId`（null 表示根）、`path`（如 `亚洲/日本`，服务端拼）、`sortOrder`、`childCount`、`routeCount`、`createdAt`、`updatedAt`。

服务层语义（`region-service.ts`）：

- `path` 由服务端沿 `parent_id` 链拼，改名父级后子级 path 自动跟着变（前端不自己拼）。
- `childCount` = 直接子级数；`routeCount` = `routes.region` 与本地区路径上任一段名字相等的线路数（`regionMatchesRoute`：`亚洲` 命中 region 为 `亚洲/日本` 的线路，历史手输的裸名 `日本` 也算命中）。
- 删除前先查两类引用，任一 > 0 抛 `RegionReferencedError` → 409 带引用数，**不发 DELETE**。
- 成环检测：`parentId` 是自己或自己的后代 → `RegionCycleError`（400）。数据库外键只能挡自指，多代互指必须在服务层挡。
- 线路表读失败时 `routeCount` 记 0，列表仍返回——不能因为一个统计失败让整棵树白屏。

## 4. 前端行为变化

- `/regions`：真树渲染（`flattenRegionRecords` 按 `sortOrder` + 名称排兄弟，折叠 / 展开、层级缩进）；工具条「添加地区 / 搜索 / 批量删除 / 取消选择」；行内「编辑 / 子地区 / 上移 / 下移 / 删除」。
  - 上 / 下移不引入拖拽依赖：交换两个兄弟的 `sortOrder`（相等时一个 +1 一个 -1 拉开差值）→ 两次 `updateRegion`。
  - 前端先用 `regionNameTaken` 挡同级重名（省一次 409 往返），服务端仍是权威（409 → `nameDuplicate` 提示）。
  - 批量删除逐条删并统计 `done/blocked`，被引用的跳过并报数（`batchDeletePartial{done,blocked}`），不会半路抛错中断。
  - 删除 409 时从 `error.details` 读 `childCount` / `routeCount`，提示「还有 N 个子地区、M 条线路在用」。
  - 上级下拉 `regionParentChoices` 排除自己与全部后代（否则保存时才吃一个 400 成环，用户不知道哪一步错）。
- `/trade/routes`：表单「所属地区」改成 `AutoComplete`（列表页是 `<input list=datalist>`），候选来自 `listRegions` 的地区名（线路表 `region` 是可空自由文本列，存名字不存 id）；**仍允许手输**，保存时 `ensureRegion` 先 `createRegion({ name })` 落主数据；重名或权限不足时忽略并照存线路——不能因为建地区失败丢掉用户填的线路。
- `/trade/orders`：地区筛选的值改为 region **id**（label 按层级缩进），服务端展开子树 → 线路名 → `route_name in (...)`；历史上不在地区树里的自由文本名仍以 `{ label: name, value: name }` 兜底，老链接 / 老数据不会选不中。

## 5. 测试名称与真实命令输出

### 5.1 后端 regions

`cd D:/Coding/UdoneOMS/udone && corepack pnpm exec vitest run apps/api/src/modules/regions`：

```
✓ src/modules/regions/region-service.test.ts (22 tests)
✓ src/modules/regions/routes.test.ts (16 tests)
Test Files  2 passed (2)
      Tests  38 passed (38)
```

关键用例名（任务书点名的四类都在）：

- 树构建：`path 从根拼到自身，顶级没有 parentId 字段`、`子地区数按直接子级算，孙子不计入祖父`、`线路引用数：前缀命中大区、末段命中国家、未知地区不计数`、`父级在结果里缺失时把该行当根，不让一条脏数据毁掉整张列表`。
- 创建子级：`建子级时请求体带 parent_id 与 organization_id，返回的记录能算出 path`、`父级不在本组织时抛 RegionParentNotFoundError，且不发 POST`。
- 重名 409：`唯一索引冲突翻成 RegionNameConflictError（根级同名与同父级同名同一出口）`、`重名回 409 REGION_NAME_CONFLICT 并带名字`。
- 被引用删除 409：`有子地区时抛 RegionReferencedError（childCount>0），不发 DELETE`、`被线路按名称引用时抛 RegionReferencedError（routeCount>0）`、`被引用时回 409 REGION_REFERENCED 并带两类引用数`。
- 其余：`把父级设成自己的后代时抛 RegionCycleError，且不发 PATCH`、`父级设成自己也是成环`、`没有任何引用时发 DELETE 并返回 true`、权限 `没有 route.read 时 403` / `只有 route.read 时 403`（写接口）/ `没有令牌时 401`。

### 5.2 订单模块（地区 / 线路类型筛选）

`corepack pnpm exec vitest run apps/api/src/modules/orders apps/api/src/modules/regions`：

```
✓ apps/api/src/modules/orders/order-service.test.ts (20 tests)
✓ apps/api/src/modules/orders/calendar-routes.test.ts (20 tests)
✓ apps/api/src/modules/orders/routes.test.ts (36 tests)
✓ apps/api/src/modules/regions/region-service.test.ts (22 tests)
✓ apps/api/src/modules/regions/routes.test.ts (16 tests)
Test Files  5 passed (5)
      Tests  114 passed (114)
```

新增两条用例：`filters orders by the region subtree through route names`（stub 出 亚洲 / 日本 父子与 region=日本、region=海南 的两条线路，断言只筛到 `route_name=in.(东京五日)`）与 `narrows to an empty set when no route matches the region`（断言 `route_name=in.(00000000-0000-0000-0000-000000000000)`，而不是静默返回全部订单）。

### 5.3 契约

`corepack pnpm exec vitest run packages/contracts`：

```
✓ packages/contracts/src/errors.test.ts (2 tests)
✓ packages/contracts/src/permissions.test.ts (2 tests)
✓ packages/contracts/src/index.test.ts (4 tests)
Test Files  12 passed (12)
      Tests  94 passed (94)
```

### 5.4 前端

`cd D:/Coding/UdoneOMS/admin-clean && corepack pnpm exec vitest run apps/web-antd/src/views/regions apps/web-antd/src/views/trade/routes`：

```
✓ apps/web-antd/src/views/trade/routes/routes.parity.test.ts (8 tests)
✓ apps/web-antd/src/views/regions/regions-display.test.ts (27 tests)
✓ apps/web-antd/src/views/regions/regions.parity.test.ts (7 tests)
✓ apps/web-antd/src/views/trade/routes/routes-region.parity.test.ts (4 tests)
✓ apps/web-antd/src/views/trade/routes/route-masterdata.test.ts (5 tests)
Test Files  5 passed (5)
      Tests  51 passed (51)
```

新增用例：`flattenRegionRecords`（兄弟排序 + 层级、折叠后子树不留残影、父级缺失当根、父子互指不死循环）、`descendantRegionIds / regionParentChoices`（隔代后代、排除自己与后代）、`regionNameTaken`（同级重名、别级同名、编辑自己、空名交给必填）、`regionSwapTarget`（两端返回 null、只在同级里找）、`regionNameChoices`；`routes-region.parity.test.ts` 断言线路表单从 `listRegions` 取候选、`ensureRegion` 出现在 `createRoute` 之前、列表页有 `routes-region-options`、`formRegionPlaceholder` / `regionFromMaster` 中英同键。

`/trade/orders` 本来没有前端单测文件，也没有新增（任务书禁止新增 e2e）：该页改动由后端 `order-service.test.ts` + `vue-tsc` 覆盖，模板改动仅是把 option 的 key/value 从字符串改为 `region.value` / `region.label`。

### 5.5 门禁命令的真实输出

```
# 前端 eslint（规则 7 的口径，cwd=D:/Coding/UdoneOMS/admin-clean）
corepack pnpm exec eslint apps/web-antd/src
  → 5 problems，全部在我域外：
    customer/list/customer-detail-drawer.vue:13  perfectionist/sort-imports
    customer/list/index.vue:26,795            sort-imports / multiline-html-element-content-newline
    finance/attachment-panel.vue:16           perfectionist/sort-union-types
    trade/suppliers/index.vue:831             multiline-html-element-content-newline
  我改的文件（views/regions/**、views/trade/routes/**、views/trade/order/index.vue）：0 problem
  （先 `eslint apps/web-antd/src/views/regions apps/web-antd/src/views/trade/routes --fix` 只对我自己的文件做修复，全仓 --fix 没跑）

# 前端类型 cwd=D:/Coding/UdoneOMS/admin-clean/apps/web-antd
corepack pnpm exec vue-tsc --noEmit --skipLibCheck
  → 仅剩 customer 域 3 条：
    src/views/customer/list/customer-form-modal.vue(31,38): TS2305 has no exported member CUSTOMER_GENDER_ORDER
    src/views/customer/list/customer-form-modal.vue(101,30): TS7006 implicit any
    src/views/customer/list/customer-form-modal.vue(101,53): TS2345 string | undefined
  → 我改的文件 0 条（中途曾出现 order/index.vue 与 routes/index.vue 的 TS2307 相对路径写错，已改为 ../../regions/regions-display 后消失）

# 后端类型 cwd=D:/Coding/UdoneOMS/udone
corepack pnpm --filter @erp/api typecheck
  → 仅剩别人域 2 条：
    src/modules/company-settings/routes.test.ts(3,28): TS2307 Cannot find module node:crypto
    src/modules/customers/customer-metrics.test.ts(64,20): TS2554 Expected 2-5 arguments, but got 1
  → regions / orders / contracts 我的文件 0 条

# schema 清单（新表必须进清单，否则 tooling 测试红）
node scripts/generate-db-schema.mjs --check
  → "Schema inventory matches 101 migration(s)."
.harness/docs/generated/db-schema.md 新增行：
| 20261216100003_regions.sql | public.regions | — | regions_root_name_key, regions_child_name_key, regions_organization_tree_idx | regions_select_reader, regions_insert_writer, regions_update_writer, regions_delete_writer | — |

# 迁移 / rpc 守卫
corepack pnpm exec vitest run tests/tooling/migration-rpc-contract.test.ts
  → 11 passed / 1 failed
  红的是 balances 域：跳过的调用点只有已审计的那几类 → 多出 adjust_account_balance、create_fund_account
  （来源 apps/api/src/modules/balances/balance-service.ts:103,121 未进 DYNAMIC_BODY_ALLOWLIST），不是我改的文件

# SQL 格式
node scripts/format-sql.mjs --check  （仓库现状：101 个迁移里 67 个会被它重排，含 20261216000007_guides.sql，所以它不是门禁）
  → 我的迁移按仓库手写风格：语句间空两行、关键字大写、GRANT 一行写完
```

## 6. 期间发现并修掉的两个真 bug（值得记一笔）

1. **折叠失真**：`flattenRegionRecords(records, collapsed)` 原实现折叠父级后不再遍历子树，末尾那段「把环里节点补回列表」的兜底循环会把未访问的子级当成孤立根节点重新铺成一级行——折叠一个地区，它的子地区会凭空出现在列表最末尾。已加 `markHidden` 把「故意不画」和「走不到」分开，用例 `折叠某个父级后，它的子级不再出现但父级仍在` 守住。
2. **嵌套模板字符串把迁移守卫带崩**：`quotedInList` 最初写成嵌套模板字符串 + 正则（内层反引号 + `/"/g`）。`tests/tooling/migration-rpc-contract.test.ts` 的 `maskLiterals` 是靠字符状态机扫字面量的，嵌套反引号让它错位，于是 **order-service.ts 后半段 8 个订单侧 RPC 调用点全部消失**（表现：「8 个订单侧 RPC 全部被解析到」失败、白名单变空壳、防假绿用例也失败，共 4 条红）。改成 `split/join` 后回到 11 passed / 1 failed（剩下的与本次改动无关）。教训：这个仓库里给 RPC body 拼字符串不要用嵌套模板字面量。

## 7. 遗留风险与未做部分

1. **迁移没在真实 Postgres 上跑过**：本会话没有可用的 Supabase 实例或 psql，验证只到「`generate-db-schema.mjs` 能解析出表 / 索引 / 策略」+ tooling 测试 + 服务层 mock 仓储这一层。上线前需要在 staging 执行迁移后对 `GET /api/regions`、`POST /api/regions`（根级同名 / 同父级同名各一次）、`DELETE`（有子地区 / 被线路引用 / 无引用）做一轮冒烟，重点确认两条部分唯一索引在 NULL 语义下的真实行为。
2. **routeCount 是名称匹配的近似值**：`routes.region` 仍是自由文本（历史订单与线路必须保留当时的写法），所以统计口径是「线路 region 等于本地区路径上任一段」。若同一名字在不同父级下重复出现（两个「日本」），统计会合并计数；目标站也是按名字算（证据页里关联订单全 0），但这不等于外键语义。
3. **订单筛选的内存展开有上限**：`routeNamesForFilter` 拉 `regions` 1000 行、`routes` 2000 行，超出后地区子树或线路名会截断（截断后仍能筛，只是可能少命中）。当前组织规模远低于上限；单组织线路 > 2000 时需要改成 RPC 侧 join。
4. **线路表单「所属地区」存名字不存 id**：为兼容既有 `routes.region` 列与历史订单快照，没做 `region_id` 外键迁移（那是独立一次迁移，涉及回填 + 订单快照，30 分钟内做不完且风险高）。副作用：改地区名不会自动改线路上的旧名，那条线路会落到「自由文本兜底项」里，直到有人重选一次。
5. **前端没有渲染级测试**：`/regions` 与线路表单的验证是「源码片段断言 + 纯函数单测 + vue-tsc」，没有挂载组件（仓库现有测试都不渲染，避免与 playwright 抢端口），也没有新增 e2e（任务书禁止）。
6. **订单金额列仍是固定的「-」**：目标站该列也全是「-」（关联订单全 0）；本任务只把「关联订单」换成真实 `routeCount`，订单金额聚合不在范围内，`regionOrderCountText` 之外的金额占位保持不变。
7. 收尾状态：`regions.gapNotice` / `regions.gapActionTitle` / `business-orders.list.regionGap` 三个键与其模板引用已全仓删除（`grep -rn "gapNotice|gapActionTitle|regionGap"` 只剩 `guide-fund-records.parity.test.ts:46` 的负向断言，属别人域）。
