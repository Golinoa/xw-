# 线路行程：模板 / 实例双层模型与对外分享设计

状态：**已按对抗式复核报告（B1–B7 / H / M）与 owner 决策修订，进入 M1 实施**。范围：设计 + M1（数据模型、迁移、契约、后端接口）。
日期：2027-01-01（修订版）。作者：产品经理视角调研 + 工程修订。

---

## 0. 先说结论与 owner 已拍板决策

1. 现在的最大问题不是「线路页少一个按钮」，而是**行程只有一份，且这份行程长在订单上**。线路（`public.routes`）没有任何行程载体；订单行程（`public.order_itinerary_days`）是逐日文字 + 订单级图片，只能整单覆盖写入。正确模型是**双层**：线路持有「模板行程」，订单持有「实例行程」，两层之间**只做快照，不做引用**。

2. **owner 决策 1（建单与带出事务化）**：建单与从线路模板带出行程放在同一个数据库事务/RPC 内。本设计选择 **方案 B**：不给 `orders` 增加 `route_id` 列，保持「订单只存线路名称快照、不引用线路主数据」的既有口径（`20261115000006_route_master.sql:7-11`、`tour-routes.ts:10-17`）；由 `create_order_with_items` 增加可空入参 `requested_route_id uuid DEFAULT NULL`，在同一事务内把模板快照写入 `order_itinerary_days/items` 并同步写 `source_route_id` / `source_route_version` / `source_day_index` / `source_item_id`。路线不存在/已软删时整个建单事务失败（不会出现「订单建好但行程没带出」的半成品）。

3. **owner 决策 2（模板不做历史版本）**：不做模板版本快照表；只保留**当前模板** + **订单实例快照**。`routes.itinerary_version` 仅作乐观锁与变更计数（仅行程内容变更时 +1，图片/封面不参与），不能还原历史版本；需要「当时那一版」的凭证以订单实例快照为准。

4. **owner 决策 3（分享简化）**：分享链接**不需要访问码**、**不强制过期**（默认长期有效，可显式设置过期时间）、**只统计访问次数**（`view_count`，可加 `last_viewed_at`）；**不做登录、不接微信授权、不记录 openid/用户身份**。公开页只做服务端裁剪后的只读输出。

5. 落地节奏：M1 数据模型与接口（模板两张表 + client_key + routes 增列 + 附件权限四处修正 + order_itinerary_items/6 列 + share_links 表与 RPC + 契约/后端接口）→ M2 线路行程编辑 UI → M3 订单联动 UI/接口 → M4 图片上传 UI 与策略 → M5 公开分享页与图片代理。

---

## 1. 目标与行业惯例

### 1.1 现状证据（仓库实测）

| 事实 | 证据 |
|---|---|
| 线路表只有基础字段，没有行程载体 | `20261115000006_route_master.sql:15-34` |
| 订单行程是逐日文字，整单覆盖 | `20261201000002_order_itinerary.sql:7-21、98-176`；原子校验修正 `20261203000003` |
| 校验只在 confirm / lock 触发 | `order_itinerary_ready` 要求 ≥1 天且 ≥1 张 `order_itinerary` stored 图 |
| 订单创建不带行程 | `order-service.ts:897-929` 只传 `requested_route_name` |
| 线路与订单只靠名称快照关联 | `route-service.ts:158-187`、`20261115000006:7-11` |
| 线路页没有行程入口 | `admin-clean/.../views/trade/routes/index.vue` 只有列表 + 基础字段表单 |
| 行程编辑只在订单详情抽屉 | `order-itinerary-section.vue` |
| 附件多态底座 | `20261201000001_tenant_attachments.sql`、`20261216100004`、`20261216100005`（当前 DB CHECK 已有 **8 种**实体类型，含 `company_logo`、`order_contract`）、`20261219000016` |
| 附件写函数 | `tenant_attachment_entity_exists`、`create_tenant_attachment`、`complete_tenant_attachment`、`delete_tenant_attachment` 四处权限分支 |
| 存储可切换后端 | `Docs/STORAGE_BACKEND_SWITCH.md` |
| 没有公开分享实现 | 全仓无 `share_links` / `shareToken` 业务命中；业务路由全部 `requireAuth()` |
| 锁团后改单审批 | `20261219000019/20_order_modify_*.sql` |
| 既有 E2E 基础设施 | `admin-clean/apps/web-antd/e2e/` 已有 37 个 spec 与 `playwright.config.ts`（复核 F1 修正） |

### 1.2 为什么必须双层

- **同线路反复使用**：一条线路一年出 200 团，模板解决「录一遍用两百次」与公司口径统一。
- **按订单灵活调整**：实例从模板一次快照后独立演进，不污染模板，也不被别人覆盖。
- **实例是凭证对象**：合同附件、出团通知书、导游行程单要求与「当时那一版」一致，因此**订单实例快照**是凭证；按 owner 决策 2，模板只保留当前版本，不保存历史版本表，`itinerary_version` 只是乐观锁/变更计数。

### 1.3 行业惯例对照

| 系统/产品 | 模型 | 启示 |
|---|---|---|
| 传统旅行社 OMS | 产品/线路下挂行程模板，下单拷一份 | 快照是行业默认 |
| ERPNext | Item / BOM 两层 | 单据快照思路可借鉴；本项目按 owner 决策不做模板版本表 |
| 通用 SaaS 行程工具 | Day → Activity 两级 | 「天 → 项」两级足够 |
| 携程/飞猪供应商后台 | 行程 + 每日图片 + 对外 H5 链接 | 图片与分享页是一等公民 |

---

## 2. 数据模型设计

### 2.1 全景关系

```
public.routes (线路，已有)
  ├─ 1:n  route_itinerary_days      (模板·天)  client_key uuid 稳定挂图键
  │        └─ 1:n route_itinerary_items (模板·项)
  ├─ 1:1  cover_attachment_id → tenant_attachments (entity_type='route_cover')
  └─ 1:n  share_links (entity_type='route')

public.orders (订单，已有；不加 route_id)
  ├─ 1:n  order_itinerary_days      (实例·天，已有表 + 6 列扩展)
  │        └─ 1:n order_itinerary_items (实例·项，新表)
  ├─ 1:n  tenant_attachments (entity_type='order_itinerary')
  └─ 1:n  share_links (entity_type='order')

建单事务：create_order_with_items(requested_route_id) → 同事务快照模板 →
          order_itinerary_days.source_route_id/source_route_version/source_day_index、
          order_itinerary_items.source_item_id
快照列全部可空、全部不加外键，只用于「差异对比 / 来源追溯 / 从模板重置」。
```

### 2.2 表 1：`route_itinerary_days`（模板·天）

| 字段 | 类型 | 约束 | 说明 |
|---|---|---|---|
| `id` | uuid | PK, `gen_random_uuid()` | 内部主键；**图片不挂它** |
| `organization_id` | uuid | NOT NULL → `organizations(id)` ON DELETE RESTRICT | 租户隔离 |
| `route_id` | uuid | NOT NULL | |
| `client_key` | uuid | NOT NULL DEFAULT `gen_random_uuid()` | **B1 定稿：模板图片挂载键**，附件 `entity_id = client_key` |
| `day_index` | integer | NOT NULL, CHECK 1..365 | 与 `routes.days` 上限一致 |
| `title` | text | NOT NULL, CHECK 非空, ≤200 | 「第 1 天 · 抵达丽江」标题 |
| `summary` | text | ≤500 | 当日一句话概览 |
| `description` | text | ≤4000 | 当日详述，可空 |
| `accommodation` / `meals` / `transport` | text | ≤200 | 住宿 / 餐食 / 交通 |
| `note` | text | ≤500 | **内部备注，分享页永不输出** |
| `created_by` / `updated_by` | uuid | → `auth.users(id)` ON DELETE RESTRICT | 可空，默认 `auth.uid()` |
| `created_at` / `updated_at` | timestamptz | NOT NULL DEFAULT `now()` | |

约束与索引：

- `UNIQUE (route_id, client_key)` —— 按 client_key upsert 的定位键，也是图片挂载键的归属范围。
- `UNIQUE (route_id, day_index) DEFERRABLE INITIALLY DEFERRED` —— 支持整份覆盖时按 client_key 保留行并重排 `day_index`（事务提交时校验最终唯一）。
- `UNIQUE (id, organization_id)` —— 供 `route_itinerary_items` 复合外键使用。
- `FOREIGN KEY (route_id, organization_id) REFERENCES routes (id, organization_id) ON DELETE CASCADE` —— 防止跨租户传 route_id。
- `INDEX (organization_id, route_id, day_index)`、`INDEX (organization_id, client_key)`。

**写入口与权限（H3）**：`route_itinerary_days` 只 `GRANT SELECT` 给 `authenticated`，SELECT 策略要求同组织 + `route.read` + 父线路 `deleted_at IS NULL`；**不 grant INSERT/UPDATE/DELETE、不建写策略**，写只走 SECURITY DEFINER RPC `replace_route_itinerary`（以及 M3 的 `copy_route_itinerary_from`），RPC 内通过 `public.write_audit` 写审计。

### 2.3 表 2：`route_itinerary_items`（模板·项）

字段：`id`、`organization_id`、`route_id`、`day_id`、`period`（`morning/noon/afternoon/evening/all`，默认 `all`）、`kind`（`activity/transport/meal/hotel/ticket/shopping/free`）、`sort_order`（≥0）、`title`（NOT NULL 非空）、`description`（≤2000）、`start_time`（time 可空）、`duration_minutes`（0..1440）、`is_internal`（默认 false）、`created_by/updated_by`（L1 补齐）、`created_at/updated_at`。

约束与索引：`UNIQUE (day_id, sort_order)`；`FOREIGN KEY (day_id, organization_id) REFERENCES route_itinerary_days (id, organization_id) ON DELETE CASCADE`；`FOREIGN KEY (route_id, organization_id) REFERENCES routes (id, organization_id) ON DELETE CASCADE`；`INDEX (organization_id, route_id, sort_order)`。

**写入口与权限（H3）**：同样只 `GRANT SELECT` + SELECT 策略（同组织 + `route.read` + 父线路未删），写只走 RPC。

**为什么「段」不单独建表**：段语义就是上午/下午/晚上几档分组，用 `period` 枚举挂在项上即可；将来真需要再独立迁移。

### 2.4 表 3：`order_itinerary_days` 扩展（实例·天）

增列（全部可空，存量零回填）：

| 新增列 | 类型 | 说明 |
|---|---|---|
| `title` | text（≤200） | 与模板同义 |
| `summary` | text（≤500） | |
| `transport` | text（≤200） | |
| `source_route_id` | uuid 可空、**无外键** | 来源线路 |
| `source_route_version` | integer 可空 | 带出时模板 `itinerary_version` |
| `source_day_index` | integer 可空 | 对应模板第几天 |

**H1 字段映射（模板 → 订单）**：`description = coalesce(nullif(btrim(template.description), ''), template.title)`（满足订单 `description NOT NULL`）；`title / summary / transport / accommodation / meals / note` 同名落列；模板 `note` 仅内部可见，分享永不输出。订单契约 `days.max` 与模板统一为 **365**（原 60 天上限会卡死长线模板往返）。`travel_date` 仍是实例独有。

### 2.5 表 4：`order_itinerary_items`（实例·项）

与 `route_itinerary_items` 同构，差异：

- `order_id uuid NOT NULL`，复合外键 `(order_id, organization_id) → orders(id, organization_id) ON DELETE CASCADE`；
- 去掉 `route_id`；
- 加 `source_item_id uuid`（可空、无外键），指向模板项；
- `day_id` 复合外键 `(day_id, organization_id) → order_itinerary_days(id, organization_id) ON DELETE CASCADE`（需给 days 补 `UNIQUE (id, organization_id)`）；
- 索引 `UNIQUE (day_id, sort_order)`、`INDEX (organization_id, order_id)`。

**B5 RLS/GRANT 定稿**：`order_itinerary_items` 只 `GRANT SELECT` 给 `authenticated` + SELECT 策略（同组织且经父订单 RLS 收敛到 `order.read` 与 own 数据范围）；**不 grant 写权限、不建写策略**，写只走 `replace_order_itinerary` / 模板带出 RPC，避免 PostgREST 直写绕过版本锁、审计与整份覆盖语义。

### 2.6 `routes` 增列

| 列 | 类型 | 说明 |
|---|---|---|
| `itinerary_version` | integer NOT NULL DEFAULT 0 | 仅**行程内容**保存时 +1；图片/封面不参与（H5 解耦），乐观锁用 |
| `itinerary_updated_at` | timestamptz | 最近一次模板行程内容保存时间 |
| `cover_attachment_id` | uuid 可空 → `tenant_attachments(id)` ON DELETE SET NULL | 封面图指针 |

**M1 listRoutes 计数**：`tourRouteSchema` 增加 `itineraryDayCount`（默认 0）、`itineraryItemCount`（默认 0）、`itineraryVersion`（默认 0）、`itineraryUpdatedAt`（可选）。后端通过 RPC `list_route_itinerary_metrics(p_route_ids uuid[])` 补齐计数；字段带默认值，既有 e2e 夹具仍可解析。

### 2.7 表 5：`share_links`（分享链接，按 owner 决策 3 简化）

| 字段 | 类型 | 约束 | 说明 |
|---|---|---|---|
| `id` | uuid | PK | |
| `organization_id` | uuid | NOT NULL → `organizations(id)` | |
| `token` | text | NOT NULL UNIQUE, CHECK `length(token) = 43` | **按现有实现对齐**：两段 uuid 去连字符拼接后截 43 位小写十六进制（约 172 bit 熵，不可枚举）；不是 base64url，DB 生成与契约正则统一为 `^[0-9a-f]{43}$` |
| `entity_type` | text | CHECK IN (`route`,`order`) | 分享范围 |
| `entity_id` | uuid | NOT NULL | 线路 id 或订单 id（多态，RPC 校验宿主） |
| `options` | jsonb | NOT NULL DEFAULT `'{}'`，CHECK 为 object | `{showPrice, showContact, showImages, showDescriptions}`，RPC 校验键集合 |
| `expires_at` | timestamptz | 可空，**无默认值** | NULL = 长期有效；不强制过期（M8 由 owner 决策明确） |
| `revoked_at` | timestamptz | 可空 | 撤销立即失效，保留行 |
| `view_count` | bigint | NOT NULL DEFAULT 0, CHECK ≥0 | 只统计访问次数 |
| `last_viewed_at` | timestamptz | 可空 | 最近访问时间 |
| `created_by` / `created_at` / `updated_at` | uuid / timestamptz | NOT NULL | `updated_at` 补齐（L2） |

**明确删除**：无 `access_code_hash`、无强制 30 天过期默认、无 `first_viewed_at`、无 openid/用户身份字段、无登录/微信授权。

索引：`UNIQUE (token)`；`INDEX (organization_id, entity_type, entity_id)`；`INDEX (expires_at) WHERE revoked_at IS NULL AND expires_at IS NOT NULL`。

**RLS 与授权（B6 / H4）**：

- 表只 `GRANT SELECT` 给 `authenticated`；SELECT 策略要求同组织，且 `entity_type='route'` 时需 `route.read` + 线路属于本组织未删；`entity_type='order'` 时需 `order.read` + 经 `orders` RLS（`coalesce(sales_owner_id, created_by)=auth.uid()` / `dataScope=all`）判定归属，销售读不到他人订单的 token。
- 写全部走 SECURITY DEFINER RPC：`create_share_link` / `revoke_share_link`（GRANT EXECUTE TO `authenticated`, `service_role`；内部校验 `route.write` / `order.write` + 宿主归属/未删 + 订单数据范围）。
- **`resolve_share_link(p_token text)` 只 GRANT EXECUTE 给 `service_role`**（`REVOKE ALL FROM public, anon, authenticated`）。公开端点由 API 用 service_role 调用，任何登录用户都不能经 PostgREST 直调绕过服务端裁剪/限流；返回 `not_found`（不存在/撤销/过期/宿主软删或停用）或 `ok` + 链接元数据。
- **计数节流**：`resolve_share_link` 在命中 `ok` 时更新 `view_count = view_count + 1, last_viewed_at = now()`，但同一 token 距上次计数不足 60 秒时只读不写（降低公开无鉴权写放大；API 层公开端点另设独立限流桶）。

### 2.8 `tenant_attachments` 扩展（B1 / B2 / M10 / M11）

新增三种实体类型（契约 `TENANT_ATTACHMENT_ENTITY_TYPES` 与 DB CHECK 同步放宽；**DB CHECK 必须以现有 8 种为底再追加**，否则 23514 失败）：

| 新实体类型 | `entity_id` 指向 | 用途 | 读权限 | 写权限 |
|---|---|---|---|---|
| `route_cover` | `routes.id` | 线路封面（单选，`routes.cover_attachment_id` 指向） | `route.read` | `route.write` |
| `route_itinerary_day` | **`route_itinerary_days.client_key`**（B1 定稿，不是 day.id） | 每日配图 | `route.read` | `route.write` |
| `route_itinerary_item` | `route_itinerary_items.id` | 单项配图（M4 后置） | `route.read` | `route.write` |

**B2 四处同步**（`tenant_attachment_entity_exists` / `create_tenant_attachment` / `complete_tenant_attachment` / `delete_tenant_attachment`）：

1. `tenant_attachment_entity_exists`：`route_cover` 校验 routes 本组织未软删；`route_itinerary_day` 按 `client_key` 联查 days + routes 校验本组织且线路未软删；`route_itinerary_item` 按 item.id 联查 routes 校验本组织且未软删。
2. 新增公共函数 `tenant_attachment_required_permission(p_entity_type text)`：`customer → customer.write`、`settlement → finance.write`、`route_cover / route_itinerary_day / route_itinerary_item → route.write`、其余 `order.write`；`create` / `complete` / `delete` 三处统一调用它，杜绝「只改 create 漏 complete/delete」的越权删除/确认。
3. API 层 `tenant-attachments/routes.ts` 的 `permissionByEntityType` 同步加三个 route 键 → `ROUTE_READ / ROUTE_WRITE`。
4. 线路图策略独立常量（M10）：`ROUTE_COVER_ATTACHMENT_POLICY`（图片白名单，maxPerEntity=1）、`ROUTE_ITINERARY_DAY_ATTACHMENT_POLICY`（图片白名单，maxPerEntity=6），不吃租户统一 `attachmentPolicy`，避免与「封面 1 张 / 每日 6 张」冲突。
5. **M11 上限对齐**：契约 `TENANT_ATTACHMENT_MAX_BYTES`、公司设置 `maxBytes` 上限、DB `create_tenant_attachment` 硬上限统一为 **15MB（15,728,640）**。

对象键不变：`org/{orgId}/{entityType}/{entityId}/{uuid}-{safe_name}`；`route_itinerary_day` 的 `entityId` 段是 `client_key`。

### 2.9 迁移思路（M12：14 位版本号，实际文件名）

| 迁移文件 | 内容 |
|---|---|
| `20270101000001_route_itinerary_template.sql` | `route_itinerary_days`（含 `client_key`、唯一约束、复合外键、只读 RLS）、`route_itinerary_items`、`routes` 三列、`replace_route_itinerary`、`list_route_itinerary_metrics`、`write_audit` 审计 |
| `20270101000002_order_itinerary_items.sql` | `order_itinerary_days` 加 6 列 + `UNIQUE(id, organization_id)`；`order_itinerary_items`（只读 RLS）；**先 `DROP FUNCTION IF EXISTS public.replace_order_itinerary(uuid, jsonb)`** 再建新签名（`requested_items jsonb DEFAULT NULL, requested_expected_version integer DEFAULT NULL`，B3）；`copy_route_itinerary_to_order` 与 `create_order_with_items` 增 `requested_route_id uuid DEFAULT NULL`（同样先 DROP 旧签名）实现建单同事务带出（决策 1）；`order_modify_requests` 唯一约束改为部分唯一索引 `WHERE status='pending'`（B4） |
| `20270101000003_route_attachment_entities.sql` | `tenant_attachments` CHECK 以 8 种为底追加 3 种 route 类型；`tenant_attachment_entity_exists`、`tenant_attachment_required_permission`、`create/complete/delete_tenant_attachment` 四处同步（B2） |
| `20270101000004_share_links.sql` | `share_links`（简化方案）+ RLS + `create_share_link` / `revoke_share_link` / `resolve_share_link`（B6/H4/M8） |

迁移后必须执行 `pnpm schema:generate` 重新生成 `.harness/docs/generated/db-schema.md`（`pnpm schema:check` 会校验）。

存量数据影响：新增列全部可空/带默认，零回填；存量订单行程无 `source_*`；存量线路 `itinerary_version=0`；`routes.days` 与模板天数不一致只软提示不硬拦。

---

## 3. 交互链路重设计

### 3.1 线路管理：从「只能改名字」到「可以编行程」

- 列表操作列加「行程」按钮（带天数/项数徽标），打开右侧抽屉 `route-itinerary-drawer.vue`。
- 抽屉内本地编辑（天/项增删改、原生 drag-sort + ↑↓ 按钮、复制某天、从其他线路导入），点保存一次 `PUT /api/routes/:routeId/itinerary`，body 携带 `expectedVersion` 与每天稳定的 `clientKey`；版本不符返回 409。
- 保存按 `client_key` upsert 保留 day 行与图片；`itinerary_version` 仅在行程内容保存时 +1，封面/日图上传不 +1（H5）。
- 只读角色（sales/finance，有 `route.read` 无 `route.write`）也能打开抽屉查看：M2 按钮不能放在整块 `v-if="canWrite"` 内（M2 复核项）。

### 3.2 订单侧：从模板带出，之后独立演进

**A. 新建订单（事务化，决策 1）**

- 线路下拉 `value` 为 route id、`label` 为名称，同时写入 `routeName` 快照；创建请求带可选 `routeId`。
- 服务端 `POST /api/orders` → `create_order_with_items(requested_route_id)` 在同一事务内创建订单、明细行、并把模板快照为 `order_itinerary_days/items`（写 `source_route_id/source_route_version/source_day_index/source_item_id`）。失败则整单回滚，不再有「建单后单独 from-route 失败留下无来源行程」的半闭环；不需要额外的建单后 from-route 调用。
- 订单详情「从模板导入/重置」仍可在 M3 调用 `copy_route_itinerary_to_order` 对应端点（源线路同组织且未软删）。

**B. 订单详情（M3）**

- 横幅显示「本行程来自《线路名》v3（当前模板 vN）」；因为不做模板历史版本，差异对比只能是「与当前模板的差异」，文案不写「v3→v7 改了什么」（L3）。
- 按钮：从模板导入/重置（覆盖确认）、另存为新线路模板（需 `route.write`，销售无此权限，文案写明由计调/管理员操作）、差异对比（优先按 `source_day_index/source_item_id` 精确匹配，模糊匹配兜底）。
- 模板保存不批量回写历史订单。
- 图片跨层不复制（模板图不顶替订单行程图），确认出团仍走既有 `order_itinerary_ready`（≥1 天 + ≥1 张订单自己的 stored 图），UI 文案明确提示需上传订单行程图（H2/M16）。

### 3.3 角色与权限

沿用现有权限码，不新增：

| 能力 | admin | operator（通用业务员，dataScope=own） | departure（计调，dataScope=all） | sales（dataScope=own） | finance（dataScope=all） |
|---|---|---|---|---|---|
| 看线路 / 模板行程 | ✓ `route.read` | ✓ | ✓ | ✓ | ✓ |
| 编模板行程 / 上传线路图 | ✓ `route.write` | ✓ | ✓ | ✗ | ✗ |
| 看订单行程 | ✓ | ✓（own） | ✓（all） | ✓（own） | ✓（all） |
| 改订单行程 | ✓ | ✓（own） | ✓（all） | ✓（own） | ✗ |
| 另存为线路模板 / 从其他线路导入 | ✓ | ✓ | ✓ | ✗（由计调/管理员另存） | ✗ |
| 创建线路分享链接 | ✓ | ✓ | ✓ | ✗ | ✗ |
| 创建订单分享链接 | ✓ | ✓（own） | ✓（all） | ✓（own） | ✗ |

分享链接读取按宿主数据范围收敛（H4）：销售读不到他人订单的 token。

### 3.4 状态、并发与审计

| 场景 | 规则 |
|---|---|
| 订单 `booking` | 可自由增删改，不校验完整性 |
| 订单 `active` | 可改，写审计 |
| 订单 `completed` | 默认拒（`ORDER_STATE_CONFLICT`）；M3 接入 `order_modify_approved` 放行一次并 `consume_order_modify` |
| 订单 `cancelled` | 保持现状 |
| 模板并发编辑 | `expectedVersion` 乐观锁 → 409；仅行程内容 +1 |
| 订单行程并发编辑 | `replace_order_itinerary` 新增可选 `requested_expected_version`（M1 已落库；不传保持旧兼容，传了则校验并递增 `orders.version`；M3 前端全面携带） |
| 审批消费语义（B4） | `order_modify_requests` 改为**部分唯一索引 `(order_id) WHERE status='pending'`**，同一订单可反复申请；审批是**订单级**的，**任一写操作（改单或改行程）成功后消费全部 approved 为 consumed**，UI 明示「本次修改将消耗已批准的申请」 |
| 审计 | 统一走 `public.write_audit`（authenticated 无 `audit_events` INSERT 权限）；模板保存写 `action='route.itinerary_replace'`、`entity_type='route'`、meta `{dayCount,itemCount,version}`；订单写 `order.itinerary_replace` |

---

## 4. 图片与分享

### 4.1 线路图片上传

| 项 | 方案 |
|---|---|
| 载体 | `tenant_attachments` + `tenant-files` 私有桶 |
| 实体类型 | `route_cover`（`entity_id=routes.id`，单张）、`route_itinerary_day`（**`entity_id=client_key`**，每日 ≤6）、`route_itinerary_item`（M4 后置） |
| 权限 | 读 `route.read`、写 `route.write`；DB 四处函数同步（B2），API `permissionByEntityType` 同步（M10） |
| 策略 | 独立常量 `ROUTE_COVER_ATTACHMENT_POLICY`（图片白名单、1 张）、`ROUTE_ITINERARY_DAY_ATTACHMENT_POLICY`（图片白名单、6 张），不吃租户统一策略；单文件硬上限统一 15MB（M11） |
| 版本 | 图片/封面上传不修改 `itinerary_version`（H5） |
| 校验（M9，M4 落实） | `completeTenantAttachment` 除 HEAD 存在性外比对 HEAD `byteSize`/`contentType` 与入库值 |
| 清理（H2，M4 落实） | 换封面删旧对象；删天/覆盖保存后孤儿对象回收；跨层不共享 storage_path |

### 4.2 对外分享链接（按 owner 决策 3 重写）

**网址形式**：`https://app.example.com/s/<token>`，token 43 字符（按现有迁移实现为小写十六进制，约 172 bit 熵，不可枚举；契约正则 `^[0-9a-f]{43}$`）；分享页走**独立轻量入口 `share.html`**（不挂后台 SPA bundle），由 Worker 在 `run_worker_first` 承接 `/s/*` 并用 `ASSETS.fetch('/share.html')` 返回，不要求登录。

**访问控制（简化）**：

| 项 | 规则 |
|---|---|
| 访问码 | **不做**（无 `access_code_hash`，无校验接口） |
| 过期 | **不强制过期**；`expires_at` 可空，默认 NULL 长期有效，创建时可显式指定；过期返回 404 |
| 撤销 | `revoked_at` 立即生效，同样 404，行保留 |
| 登录/身份 | **不做登录、不接微信授权、不记录 openid/用户身份** |
| 统计 | 仅 `view_count` + `last_viewed_at`；DB 侧 60 秒节流（同一 token 60 秒内不重复计数），不接第三方埋点 |
| 授权清单（B6） | 表只读走 RLS（authenticated，按宿主归属）；`create_share_link`/`revoke_share_link` GRANT authenticated+service_role；`resolve_share_link` **只 GRANT service_role**（REVOKE public/anon/authenticated），公开 API 用 service_role 调用并加独立限流桶 |
| 宿主生命周期（M4） | 线路/订单软删、线路停用（`is_active=false`）、订单删除时 resolve 返回 404；**订单 `cancelled` 后分享链接同样返回 404**（owner 最终口径：取消的行程不能继续对客户展示，resolve 必须判订单状态，不能默默留 200；M5 测试显式覆盖）；`entity_id` 多态由 RPC 校验宿主存在与组织 |
| 内容裁剪 | 服务端生成 payload：不含成本/应付/利润、供应商、`is_internal` 项、`note` 内部备注、订单号、客户姓名/电话/证件、销售姓名；`options` 默认值：线路 `{showPrice:false, showContact:false, showImages:true, showDescriptions:true}`，订单 `{showPrice:true, showContact:true, showImages:true, showDescriptions:true}`；`showDescriptions` 控制公开描述，`note` 永不输出（M7）；线路分享 M5 不展示价格（不复用 `routes.remark`，M6），订单分享展示订单金额；**分享页「联系我们」只取公司 settings 的公开联系方式，绝不展示销售个人手机号**（owner 最终口径，M5 测试逐字段断言） |
| 图片代理（B7） | `/api/public/shared/:token/images/:attachmentId` 必须校验：token 有效 → 宿主一致 → 附件 `entity_type` 白名单（订单分享只允许 `order_itinerary`；线路分享只允许 `route_cover` / `route_itinerary_day`）→ `status='stored'` → `content_type LIKE 'image/%'` → 同组织；任一不满足返回 404，再 302 到短时签名 URL，不暴露 storage 路径 |
| 搜索引擎 | 响应头 `X-Robots-Tag: noindex, nofollow`（API 响应）；公开页静态入口另在 `_headers`/meta 配 noindex（注意 `security-headers.test.ts` 要求 `_headers` 与 API 头同步，M5 一并处理） |
| 性能验收 | M5 公开页使用独立轻量入口，不挂后台 SPA bundle，避免首屏指标与 Vben 主包冲突（H8） |

**分享入口**：线路列表行操作「分享」→ 弹窗（可选有效期、显示项开关）→ 生成并复制；订单详情右上「分享给客户」→ 同上。列表显示访问次数与最近访问时间。

### 4.3 客户看到的页面信息架构

公司抬头 → 线路名/天数/出发地/地区 → 封面大图 → 逐日行程（第 N 天标题、日期（订单分享才有）、配图横滑、按时段排序的项、餐食/住宿/交通、公开描述）→ 费用（可选）→ 联系我们（**只取公司 settings 的公开联系方式，绝不展示销售个人手机号**）→ 页脚（公司名；如显式设了有效期则显示有效期）。不显示成本/利润/供应商/内部备注/订单号/游客名单/销售姓名。

---

## 5. 分阶段实施计划

### M1 · 数据模型与接口（后端为主，本次实施）

| 项 | 内容 |
|---|---|
| 迁移 | 四个 14 位版本迁移（§2.9）；模板两表 + client_key + routes 三列 + 附件四处权限修正 + share_links 简化表/RPC + order_itinerary_items/6 列 + B3 DROP 重建 + B4 部分唯一索引 + 建单事务带出 |
| 契约 | 新增 `packages/contracts/src/route-itinerary.ts`；扩展 `order-itinerary.ts`（items、title/summary/transport/source*、expectedVersion、days.max=365）、`tenant-attachments.ts`（3 个 route 类型 + 独立策略 + 15MB 对齐）、`tour-routes.ts`（行程计数字段）、`orders.ts`（create 可选 `routeId`）、`routes.ts`（ROUTES 注册 GET/PUT route itinerary） |
| 后端 | 新 `apps/api/src/modules/route-itinerary/`（GET/PUT `/api/routes/:routeId/itinerary`）；`order-itinerary` 扩展 items/新列/expectedVersion；`routes/route-service` 补行程计数；`tenant-attachments` 新实体类型权限分支与策略；`orders` 建单透传 `requested_route_id` |
| 前端 | 不做 UI（不触碰 item 14 正在改的 admin-clean 文件） |
| 测试 | route-itinerary 单测/契约测试；order-itinerary 路由单测更新；tenant-attachments 路由单测补 route 类型；route-service 单测补计数 RPC；数据库迁移文本守卫；集成测试补充（需本地 PostgREST 栈）；`migration-rpc-contract.test.ts` 兼容验证 |

**M1 验收（修订版）**：

1. `GET/PUT /api/routes/:routeId/itinerary` 往返（含 items）；`clientKey` 往返保持稳定；`expectedVersion` 不符返回 409。
2. 跨租户：A 组织 token 读 B 组织线路行程 → 404/空；传别人的 routeId 建天/保存 → 被 RLS/复合外键/RPC 拒绝。
3. 销售（无 `route.write`）调 `PUT /api/routes/:routeId/itinerary` → 403；上传 `route_cover` → API 403；**直调 PostgREST RPC `create/complete/delete_tenant_attachment` 对 route 类型同样被 `permission_denied` 拒绝**（B2）。
4. `replace_order_itinerary`：不带 `items/expectedVersion` 的旧调用体在 DEFAULT 下成功；**不存在旧 2 参重载**（B3 已显式 DROP）；`order_itinerary_items` 直写被拒（只读授权，B5）。
5. 建单传 `routeId`：同事务生成订单 + 订单行程快照（`source_route_id/version/day_index/item_id` 正确），模板不存在/已软删时整单回滚；不传 `routeId` 行为不变。
6. `listRoutes` 返回 `itineraryDayCount/itineraryItemCount/itineraryVersion`（默认值不破坏既有夹具）。
7. `pnpm -C udone test`、`pnpm -C udone typecheck`、`pnpm -C udone build`、`pnpm schema:check` 全绿；`route-parity.test.ts` 双向对账通过。

### M2 · 线路行程编辑 UI

抽屉 + 只读角色入口（按钮不放在 `v-if="canWrite"` 整块内）+ 原生拖拽 + i18n；`routes.parity.test.ts` 若新增列需同步；验收：空线路加 3 天保存往返、拖拽与 ↑↓ 改序、并发 409、`vue-tsc`/`eslint` 零告警。

### M3 · 订单行程联动

前端两处建单入口统一（含历史 routeName 回显钉项，协调 item 14 WIP）、订单详情横幅/重置/另存/差异；后端 from-route/reset-from-route/save-as-route/diff 端点；`replace_order_itinerary` 接 `order_modify_approved` 放行与消费（B4）；模板图不顶替订单图的文案提示。验收：建单带出 N 天；改实例不影响模板；锁团无审批 409、审批后成功一次并 consumed，可再次申请。

### M4 · 图片

封面选择器/每日配图上传/压缩；`ROUTE_*_ATTACHMENT_POLICY` 接入 API；HEAD 大小与 content-type 校验；旧图清理；切七牛回归。验收：4MB JPEG 压缩后 ≤800KB 且 HEAD 一致；换封面删旧对象；PDF 被拒；`order_itinerary_ready` 口径不变。

### M5 · 分享页

`share-links` 鉴权内模块 + `public-share` 无鉴权模块（独立限流桶，service_role 调 `resolve_share_link`）；公开路由 `/s/:token` 走独立 `share.html` + Worker `run_worker_first` 承接 `/s/*`（H8，同步 `security-headers.test.ts`）；新建 `public/robots.txt`；图片代理白名单（B7）与不计数校验入口；测试：撤销/过期/宿主软删 404、**订单 `cancelled` → 404**、payload 逐字段不含敏感字段且「联系我们」只取公司公开 settings、合同/发票附件 ID 走图片代理 404、访问计数节流、noindex、`_headers` 同步。

---

## 6. 风险与遗留

### 6.1 已知会被撞的测试（M13 补全）

| 测试 | 撞点 |
|---|---|
| `apps/api/src/contracts/route-parity.test.ts` | 新端点必须同时进 `ROUTES` 与 Hono；漏一边红 |
| `tests/tooling/migration-rpc-contract.test.ts` | 扫描 API 调用点 body 键与迁移形参；**不识别重载**，改签名必须显式 DROP 旧函数（B3）；`create_order_with_items` 在动态 body 白名单 |
| `tests/database/sql-expression-safety.test.ts` | 新 SQL 禁止 `pg_catalog.coalesce(...)` 等表达式构造 |
| `tests/tooling/security-headers.test.ts` | `public/_headers` 与 API `SECURITY_HEADERS` 必须完全一致（M5 动响应头时） |
| `packages/contracts/src/*.test.ts` | `tenant-attachments`、`orders`、`permissions` 等契约测试 |
| `tests/integration/{routes,tenant-attachments,audit-events}.test.ts` | 新列/新实体类型/新 RPC 的集成行为 |
| `apps/api/src/modules/{routes,tenant-attachments,order-itinerary}/*.test.ts` | 仓储/路由单测（新增 fetch/RPC 断言） |
| `admin-clean/.../{routes,order}/*.test.ts` 与 e2e（`trade-master-data`、`orders-flow`、`business-flows`、`audit`、`dropdown-search-bugs`） | 前端 M2/M3 时同步；M1 不改前端 |
| `scripts/api-coverage.mjs` / `contract-test-coverage.mjs` | 如 CI 启用需同步覆盖率清单 |

### 6.2 与既有口径的冲突点（已裁决）

1. **建单与带出**：选方案 B，不给 orders 加 route_id；`create_order_with_items` 接收 `requested_route_id` 同事务快照并写 `source_route_id`，与「订单不引用线路」不冲突。
2. **模板图片挂载键（B1）**：定稿 `client_key uuid`，附件 `entity_id = client_key`，`replace_route_itinerary` 按 client_key upsert 保留 day 行；实例图片仍挂订单 `order_itinerary`。
3. **模板版本**：不做历史版本表（owner 决策 2）；凭证以订单实例快照为准。
4. **`order_itinerary_ready`**：不放宽，仍要求订单自己 ≥1 张 stored 图；模板图不顶替，M3 补 UI 提示。
5. **模板表只读**：只 GRANT SELECT + SELECT 策略，写走 RPC，审计走 `write_audit`（H3）。
6. **分享**：无访问码、无强制过期、无登录/openid，只记 view_count/last_viewed_at；`resolve_share_link` 只 grant service_role（B6）。

### 6.3 已知问题关联（复核修正）

- **E2E 基础设施已存在**：`admin-clean/apps/web-antd/e2e/` 有 37 个被跟踪 spec 与 Playwright 配置（复核 F1）；M2–M5 验收应接入既有 E2E。
- **`udone/apps/web` 已不存在**：`udone/apps/` 只有 `api/`（复核 F6），只改 `admin-clean`。
- **item 14 冲突（H7）**：当前 WIP 在 `order-form-modal.vue` 等文件用 `fetchAllPages` + 本地过滤；M1 不碰这些文件，M3 前须与 item 14 协调线路下拉的远程搜索与 id/value 改造。
- **`routeCount/orderCount` 按名称匹配**：不改现有 `orderCount` 语义。

### 6.4 存量数据影响

新增列全部可空/默认，不回填；存量订单无 `source_*`；存量线路 `itinerary_version=0`；附件只放宽 CHECK 不动存量行；权限不新增权限码。

---

## 7. 决策点（已拍板）

### 决策 1：`orders` 要不要加 `route_id`？

**已定：方案 B（不加 `orders.route_id`）**。`create_order_with_items` 增可空 `requested_route_id`，同事务快照模板并写 `order_itinerary_days.source_route_id`。理由：保持既有「订单只存名称快照、不引用线路主数据」口径；同时满足 owner 要求的「建单与带出同事务/RPC」，不会出现订单建成但行程缺失的半闭环。

### 决策 2：模板改动是否回溯 / 是否保存模板历史版本？

**已定：不回溯；不保存模板历史版本表**（owner）。只保留当前模板 + 订单实例快照；`itinerary_version` 仅乐观锁/变更计数；模板保存只影响后续新建订单，历史订单通过显式「重置」更新。

### 决策 3：分享页规则？

**已定（owner）**：不需要访问码；不强制过期（默认长期有效，可显式设置）；只统计访问次数（`view_count`，可加 `last_viewed_at`，60 秒节流）；不做登录、不接微信授权、不记录 openid/用户身份。线路分享 M5 不展示价格（不复用 `remark`），订单分享按 options 展示金额/公司公开联系方式。**订单 `cancelled` 后分享链接返回 404**（不默默留 200）；分享页「联系我们」**只取公司 settings 的公开联系方式，绝不展示销售个人手机号**。

### 决策 4：已锁团订单改行程走不走审批？

**已定：走**，复用 `order_modify_requests`。前置修复 B4：唯一约束改部分唯一索引 `WHERE status='pending'`；审批为订单级，任一写操作成功后消费全部 approved；UI 明示。

### 决策 5：模板图片的挂载键？

**已定：`route_itinerary_days.client_key uuid`**，附件 `entity_id = client_key`；`replace_route_itinerary` 按 client_key upsert 保留 day 行；`tenant_attachment_entity_exists` 按 client_key 联查线路校验。

---

## 8. 辩论收敛结论（2027-01-02，A3 + B3 已统一）

辩论文档：`route-itinerary-debate-A.md` / `-A3.md` / `-B.md` / `-B2.md` / `-B3.md`。以下为双方最终一致结论与优先级清单，owner 对两条遗留口径已拍板：

1. **订单 `cancelled` 的分享链接返回 404**（不能默默留 200）：`resolve_share_link` 需判订单状态，`cancelled` → `not_found` → 公开端点 404；写入设计与 M5 测试预期（见 §4.2 宿主生命周期）。
2. **分享页「联系我们」只取公司 settings 的公开联系方式，绝不展示销售个人手机号**（见 §4.2 内容裁剪、§4.3）。

### 8.1 已统一结论表（Q1–Q8）

| 议题 | 状态 | 关键落点 |
|---|---|---|
| Q1 线路下拉 | 已统一 | 筛选类下拉保留 `fetchAllPagesDetailed`（≤100 页、truncated/partial 提示）+ `option-filter-prop="label"`；订单建单/编辑两处线路选择器改 `listRoutes` keyword 远程搜索（防抖 300ms、pageSize 50）+ `value=routeId` + `label=名称` + 自增序号丢弃过期响应；历史 `routeName` 快照用 `snapshot:<name>` 哨兵钉项（选中只提交 `routeName`、`routeId=null`）；四个写入点同批改；`dropdown-search-bugs` 改 keyword 感知桩 |
| Q2 `/routes` 放开 | 已统一 | `PAGE_ACCESS.routes → [ROUTE_READ]`；`list_route_metrics` 在 RPC 内加 dataScope（own 只聚合 `coalesce(sales_owner_id, created_by)=auth.uid()` 的订单）；`routes/index.vue` 复选框与批量操作条补 `v-if="canWrite"`；`route-access.test.ts` 给 sales/finance 加 `/routes`；补 sales 只读 e2e |
| Q3 12 个既有 e2e | 已统一 | 修 3 处夹具、不回退契约：`orders-flow.e2e.ts:231` 补 `items: []`；`business-flows.e2e.ts:268-270` 补 `items: []`；`business-flows.e2e.ts:237` `maxBytes` 改 `15 * 1024 * 1024` |
| Q4 B1–B7 | 已统一 | B1/B2/B3/B5 已落实；B4 部分；B6 DB 层落实；B7 未落实 |
| Q5 分享页 | 已统一 | 独立 `share.html` + Worker `run_worker_first` 承接 `/s/*`；不计数校验入口；`no-store`/`X-Robots-Tag` 只加公开模块；新建 `public/robots.txt` |
| Q6 建单事务 | 已统一 | DB 同事务成立；API 漏传 `routeId` + 错误映射折叠 → P0 |
| Q7 另存/审批 | 已统一 | 另存仅 `route.write`；`replace_order_itinerary` 与 reset RPC 在同一 RPC 内完成「for update 锁行 → completed 判 `order_modify_approved` → 写入 → `consume_order_modify`」；`request_order_modify` 遇未消费 approved 直接 409（`modify_request_already_approved`，文案「已有未使用的批准，请先完成本次修改」） |
| Q8 M4 依赖 | 已统一 | 与 M3 无硬依赖可并行，M5 在 M4 后；M4 前先定 `headObject` content type、maxPerEntity 兜底、孤儿清理、`rekeyDay` 上传时机 |

### 8.2 优先级清单（合并两方）

**P0（M3 前，M1 缺陷，本次实施）**

1. `orders/routes.ts` 建单处理器漏传 `routeId: input.routeId` → 补上并补 API 单测断言 RPC body 含 `requested_route_id`。
2. `order-service.ts` 把一切 400/409 折叠成 `OrderCustomerInvalidError` → 按错误码/消息区分，`route_not_available` 单独映射 `ROUTE_NOT_AVAILABLE` 并给可读提示。
3. `copy_route_itinerary_to_order` 越权（SECURITY DEFINER + GRANT authenticated，无 dataScope/completed/审批/审计）：保留函数不裸 REVOKE（`create_order_with_items` 是 SECURITY INVOKER，裸撤权会让建单 permission denied），函数体内补 dataScope（own 只允许 `coalesce(sales_owner_id, created_by)=auth.uid()`）、completed 时 `order_modify_approved` 判定并 `consume_order_modify`、可选版本乐观锁、`write_audit`（action `order.itinerary_from_route`，meta 含 `source=create|reset`、`previousDayCount`、`previousItemCount`）；加参前先 `DROP FUNCTION IF EXISTS public.copy_route_itinerary_to_order(uuid, uuid);` 再建新签名，避免重载与 PostgREST 命名调用歧义。
4. 修 3 处既有 e2e 夹具，不回退契约；修完 `orders-flow` 与 `business-flows` 全绿。

**P1（M3 内，本次实施）**

5. 两处建单入口远程搜索 + `value=routeId` + `snapshot:` 哨兵 + 四个写入点（`order-form-modal.vue`、`views/orders/create/index.vue`），以及 `order-itinerary-section.vue` 的模板导入/重置/另存/差异横幅。
6. `replace_order_itinerary` 接审批放行/消费；新增 reset RPC 同口径（同 RPC 内完成锁行、审批判定、写入、消费）。
7. 另存为模板权限（仅 `route.write`）与撞名 409（或 RPC 内追加序号）。
8. `request_order_modify` 遇未消费 approved → 409 `modify_request_already_approved`。
9. `PAGE_ACCESS.routes` + `list_route_metrics` dataScope + 复选框/批量条门禁。

**P2（M5 前）**

10. `run_worker_first` 与 `security-headers.test.ts` 同批改；11. 新建 `public/robots.txt`；12. 不计数校验入口；13. `share_links` 软删宿主可撤销；14. 图片代理 `entity_type` 白名单 + 合同附件 ID → 404 用例；15. `complete_tenant_attachment` 权限检查挪到 stored 短路之前（保留「已 stored 且有写权限 → 幂等 success」）；16. 分享页联系人只取公司 settings 公开信息、订单 cancelled 分享 404（M5 落实并测试）。

**P3（M4 前定稿）**

17. `headObject` 扩 contentType（两个存储实现）；18. DB 层 maxPerEntity 兜底；19. 孤儿清理归属（删天/覆盖保存/删线路/换封面）；20. `rekeyDay` 上传时机（先保存天再传图或临时键持久化）。

### 8.3 owner 最终口径摘要

- 订单 `cancelled` 后分享链接返回 404（resolve 判订单状态，cancelled → 404；不默默留 200；写入设计与 M5 测试预期）。
- 分享页「联系我们」只取公司 settings 的公开联系方式，绝不展示销售个人手机号。
- 沿用已定：无访问码、不强制过期、只统计访问次数（`view_count` / `last_viewed_at`，60 秒节流）、不做登录/微信授权。
- 同时采纳发散细节：筛选类下拉保留 `fetchAllPages`（`fetchAllPagesDetailed`）；建单/编辑线路选择器走 keyword 远程搜索 + `value=routeId` + `snapshot:<name>` 哨兵；分享页走独立 `share.html` + Worker 承接 `/s/*`。

---

## 附录 A：端点清单（新增/扩展）

| 方法 | 路径 | 权限 | 阶段 |
|---|---|---|---|
| GET | `/api/routes/:routeId/itinerary` | `route.read` | M1 |
| PUT | `/api/routes/:routeId/itinerary` | `route.write` | M1 |
| GET | `/api/orders/:orderId/itinerary` | `order.read` | M1 扩展 items/新列 |
| PUT | `/api/orders/:orderId/itinerary` | `order.write` | M1 扩展 items/expectedVersion |
| POST | `/api/orders`（body 增可选 `routeId`） | `order.write` | M1 扩展（同事务带出） |
| POST | `/api/routes/:routeId/itinerary/copy-from` | `route.write` | M2 |
| POST | `/api/orders/:orderId/itinerary/from-route` / `reset-from-route` / `save-as-route` | `order.write`（save-as 另需 `route.write`） | M3 |
| GET | `/api/orders/:orderId/itinerary/diff` | `order.read` | M3 |
| POST/GET/DELETE | `/api/share-links`、`/api/share-links/:linkId` | 按 entityType 的 read/write + 数据范围 | M5 |
| GET | `/api/public/shared/:token` | 无鉴权（独立限流桶） | M5 |
| GET | `/api/public/shared/:token/images/:attachmentId` | 无鉴权 + 白名单（B7） | M5 |

## 附录 B：主要仓库事实与文件

- 迁移：`20261115000006_route_master.sql`、`20261201000001_tenant_attachments.sql`、`20261201000002_order_itinerary.sql`、`20261203000003_itinerary_atomic_replace.sql`、`20261216100004_masterdata_extra_fields.sql`、`20261216100005_settings_fields.sql`、`20261219000016_attachment_rules.sql`、`20261219000019/20_order_modify_*.sql`、`20261231000001_admin_self_approval.sql`（DROP 旧函数先例）
- 契约：`packages/contracts/src/{order-itinerary,tenant-attachments,tour-routes,orders,routes,permissions,company-settings}.ts`
- 后端：`apps/api/src/modules/{route-itinerary,order-itinerary,routes,tenant-attachments,orders}/`、`apps/api/src/index.ts`、`apps/api/src/lib/{contract,rest-client}.ts`
- 守卫/脚本：`tests/tooling/migration-rpc-contract.test.ts`、`tests/database/sql-expression-safety.test.ts`、`apps/api/src/contracts/route-parity.test.ts`、`scripts/db/apply-migrations.mjs`、`scripts/generate-db-schema.mjs`
