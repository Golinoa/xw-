# 线路行程设计方案 · 对抗式复核报告

复核对象：`udone/Docs/design/route-itinerary-design.md`（2027-01-01，625 行）
复核方式：只读核查仓库源码、迁移、契约、测试与脚本；未改业务代码、未改设计原文、未运行测试套件（静态证据为主，命令输出为证）。

---

## 0. 结论

**不可直接进入 M1。** 建议先修完 7 个阻断项（B1–B7），并把 M1 范围收缩为「模板数据模型 + 附件权限四处修正 + 图片挂载键定稿 + 迁移命名/守卫」；订单联动（M3）、图片（M4）、分享（M5）中与订单表结构、审批链、公开页入口相关的部分需先补设计再排期。

方案方向（双层模型、只快照不引用、服务端裁剪分享 payload、不回溯历史订单）是对的，值得保留；问题集中在「仓库事实核对」「整份覆盖与图片挂载自相矛盾」「附件权限与 RPC 权限分支漏改」「审批链与唯一约束不可重复使用」「分享鉴权/附件越权/性能验收与现状冲突」。

---

## 1. 仓库事实逐条核对

### 1.1 核对为真（可保留）

| 文档声称 | 实际证据 |
|---|---|
| `routes` 基础字段与复合唯一 `(id, organization_id)` | `20261115000006_route_master.sql:15-34`、`:32` |
| 刻意不给 `orders` 加 `route_id`，订单只存名称快照 | `20261115000006_route_master.sql:7-11`、`packages/contracts/src/tour-routes.ts:10-17` |
| 订单行程表字段、整单覆盖 RPC、`order_itinerary_ready` ≥1 天 + ≥1 张 stored 图 | `20261201000002_order_itinerary.sql:7-21`、`:98-176`、`:182-202`；原子校验修正见 `20261203000003_itinerary_atomic_replace.sql:49-59` |
| `completed` 下 `replace_order_itinerary` 硬拒、`update_order_with_items` 凭审批放行并 consume | `20261203000003:39-42`、`20261219000020:77-82`、`20261219000019:261-325` |
| 附件四步链路、对象键 `org/{orgId}/{entityType}/{entityId}/{uuid}-{safe_name}`、15MB 硬上限 | `20261219000016_attachment_rules.sql:31-109`（`:64` 15728640、`:91-92` 键） |
| 附件无 route 类实体；`create_tenant_attachment` 的 `else 'order.write'` 分支 | `packages/contracts/src/tenant-attachments.ts:7-18`；`20261219000016:48-52` |
| 权限码 `route.read/route.write`、sales 无 route.write、operator/departure 有 | `packages/contracts/src/permissions.ts:23-24、98-99、153-154`；`20261202000001_role_split.sql:38、46-47` |
| `order_itinerary_ready` 在 confirm/lock 前由 API 调用 | `apps/api/src/modules/orders/routes.ts:611-615`、`order-service.ts:1173-1180` |
| 订单行程编辑只在详情抽屉、297 行、`removeDay` 199-206、上传 134-160 | `admin-clean/apps/web-antd/src/views/trade/order/order-itinerary-section.vue` |
| 线路页 40KB、无详情页；`route-form-modal.vue` 7.5KB | `routes/index.vue`（1267 行 / 40450 字节）、`route-form-modal.vue`（7522 字节） |
| 无 `vuedraggable`/`sortablejs` 依赖 | `admin-clean/apps/web-antd/package.json` 无相关依赖 |
| 仓库无公开分享实现 | 对 contracts/api/admin-clean 搜 `shareToken|publicUrl|share_links|shareLink|share_link` 无业务命中 |
| `company-settings` 附件默认 15MB/10 张、`attachmentPolicyOf` | `packages/contracts/src/company-settings.ts:248-260、308-309` |
| `ORDER_TRIP_STAGES` 与状态维度分离 | `packages/contracts/src/orders.ts:31-77` |
| `route-service.ts` 按线路名聚合 `orderCount/orderAmount` | `apps/api/src/modules/routes/route-service.ts:159-187` |
| `orders` 无行程参数、`rpcBody` 只传 `requested_route_name` | `apps/api/src/modules/orders/order-service.ts:897-929` |
| 没有 `udone/apps/web`（但文档 §6.3 引用了它，见 1.2） | `udone/apps/` 只有 `api/` |

### 1.2 事实错误 / 过期引用

| # | 文档声称 | 实际证据 | 影响 |
|---|---|---|---|
| F1 | §6.3「E2E 目录不存在……若要真开 Playwright，需要单独立项」 | `admin-clean/apps/web-antd/e2e/` 已有 **37 个被 git 跟踪的 e2e spec**（含 `trade-master-data.e2e.ts`、`orders-flow.e2e.ts`、`dropdown-search-bugs.e2e.ts`）；`admin-clean/apps/web-antd/package.json:26` 有 `test:e2e: playwright test`，`@playwright/test` 已装；`playwright.config.ts` 存在 | 误判测试基础设施，导致 M2–M5 验收没有接入既有 E2E，也漏列会被撞红的 e2e 用例 |
| F2 | §6.1「`orders-replica-parity.test.ts` 断言详情抽屉区块顺序与 `OrderItinerarySection` 存在」 | 该测试只断言区块顺序（`:326-334`）与列头，全文 grep `itinerary` / `行程` **零命中**；反而强断言独立建单页 `views/orders/create/index.vue` 的 `pick-route-button` / `quick-route-button`（`:273-287`） | 把不存在的关系当成约束；同时漏掉真正会被撞的建单页断言 |
| F3 | §2.8「现有 7 种实体类型；DB CHECK 在 `20261216100004`」 | 契约确为 7 种（`tenant-attachments.ts:7-18`）；但 DB 最新 CHECK 在 `20261216100005_settings_fields.sql`（由 DO 块重建），已有 **8 种**（含 `company_logo`、`order_contract`）；文档引用的 `20261216100004:107-122` 版本已被覆盖 | 迁移写错会按旧清单重建 CHECK 直接 23514 失败（该迁移注释已记录过一次同类线上事故） |
| F4 | §2.8「必须同时改的两个数据库函数：`tenant_attachment_entity_exists` + `create_tenant_attachment`」 | `complete_tenant_attachment`（`20261216100004:295-299`）与 `delete_tenant_attachment`（`:336-340`）同样有 `else 'order.write'` 分支；`tenant_attachments` 的 SELECT 策略走 `entity_exists`（`:175-186`） | 见 B2：销售可经 PostgREST 直调 RPC 越权完成/删除线路图片 |
| F5 | §6.1「`migration-rpc-contract.test.ts` 按字面量扫描迁移里的 RPC 签名与 GRANT」 | 该测试扫描 API 调用点 `rpc/*` 的 body 键与迁移函数形参（`collectCallSites` / `contractProblems`）；`lastDefinitions` 按 `schema.name` 取最后定义、**不识别重载**；GRANT 只在登录标识符一处字面量断言 | 改签名产生重载时该测试不会报错（见 B3）；「同步断言」说法不准确 |
| F6 | §6.3「`admin-clean` 与 `udone/apps/web` 两套前端」引 `REMAINING_TASKS_2026-12-02.md:26` | `udone/apps/` 下只有 `api/`，`udone/apps/web` 已不存在；该文档日期为 2026-12-02，已过期 | 范围判断（只改 admin-clean）结论仍对，但依据过期 |
| F7 | §3.3 表把 operator 与 departure 都标为计调，且未提 operator 的 `dataScope='own'` | `permissions.ts:104` operator `dataScope: 'own'`；`:159` departure `dataScope: 'all'`；文档注 4 只提了 departure/sales | 可能让 operator 误以为可分享/查看全公司订单；分享权限按数据范围收敛的说明不完整 |
| F8 | §1.1/§1.2「与仓库既有口径完全一致（订单只存线路名称快照）」 | `Docs/REQUIREMENTS.md:62-67` R-ROUTE-01 原文是「历史订单保留线路名称**和关键属性**快照」；实际实现只有 `route_name` | 措辞过度；不影响方案方向，但需求对账时要写清「沿用现行实现」 |
| F9 | §2.4/§2.2 模板天数 1..365 与订单 60 天上限未对账 | `packages/contracts/src/order-itinerary.ts` `replaceOrderItineraryRequestSchema` 的 `days` 为 `.max(60)`；模板 `day_index` CHECK 1..365 | >60 天模板带出后 GET/PUT 无法通过契约校验（见 H1） |
| F10 | §4.1「单文件 15MB 硬上限」隐含契约已对齐 | 契约 `TENANT_ATTACHMENT_MAX_BYTES = 26_214_400`（`tenant-attachments.ts:22`），公司设置 `maxBytes` 允许到 `26_214_400`（`company-settings.ts:82`），DB 函数 15728640（`20261219000016:64`） | 既有不一致；线路图若「吃租户策略」会直接踩到（见 M11） |

---

## 2. 数据模型挑战

### 阻断（必须修完才能进 M1）

**B1 · 模板「整份覆盖」与图片挂载键自相矛盾，且 client_key 未进入模型。**
- 证据：设计 §6.2 #3、决策 5 自认整份覆盖会重建 day 行、图片挂 day id 必失联，推荐 `client_key`；但 §2.2/§2.8 表、§4.1、§2.9 迁移 3 仍写 `route_itinerary_day → route_itinerary_days.id`，M1 迁移设计没有 `client_key` 列，也没有把 `tenant_attachment_entity_exists` 改成按 client_key 校验。
- 影响：M1 按现文实现必然图片全失联；若简单加 `client_key` 但保存仍是 `delete + insert`，day 行 id 仍变，附件 `entity_id` 必须指向 client_key 而不是 day id，且 `replace_route_itinerary` 需要按 client_key upsert（或保留 day 行）才能让 RLS/外键/图片一致。
- 建议：M1 定稿为「`route_itinerary_days.client_key uuid NOT NULL DEFAULT gen_random_uuid()` + 图片实体类型 `route_itinerary_day` 的 `entity_id = client_key`（不是 day.id）+ `tenant_attachment_entity_exists` 按 client_key 查本组织未删线路的天 + `replace_route_itinerary` 按 client_key upsert 并保留旧行 id」；同步改写 §2.8、§4.1、§2.9、M1 验收。

**B2 · 附件权限分支只改 create，漏了 complete/delete（越权删图）。**
- 证据：`20261216100004_masterdata_extra_fields.sql:295-299`（complete）与 `:336-340`（delete）的 `required_permission` 同样是 `customer / settlement / else 'order.write'`；`tenant_attachments` 的 SELECT 策略只按 `entity_exists`（`:175-186`），`create_tenant_attachment` 的 15MB 限制也在 DB 层（`20261219000016:64`）。
- 影响：销售（有 `order.write`、无 `route.write`）可绕过 API 层的 `permissionByEntityType`（`tenant-attachments/routes.ts:29-45`）直调 PostgREST `complete_tenant_attachment` / `delete_tenant_attachment`，完成或删除公司线路模板图；API 层改了 DB 不改，第二道闸形同虚设。
- 建议：四处同步（`entity_exists` / `create` / `complete` / `delete`），或抽一个 `tenant_attachment_required_permission(p_entity_type)` 函数复用；M1 验收 3 增加「直调 RPC 也被拒」的断言。

**B3 · `replace_order_itinerary` 增参未写 `DROP FUNCTION`，旧 2 参重载会残留。**
- 证据：Postgres `CREATE OR REPLACE FUNCTION` 改参数列表会创建新重载、旧 2 参函数仍存在且保留 `GRANT ... TO authenticated`（`20261201000002:209-211`）；仓库已有先例明确要求 DROP：`20261231000001_admin_self_approval.sql` 注释「签名从 4 参增到 5 参：必须 DROP 旧函数，否则 PostgREST 命名调用会因重载不唯一」。`migration-rpc-contract.test.ts` 的 `lastDefinitions` 按函数名取最后定义、不查重载，不会替你兜底。
- 影响：旧函数继续可被调用，绕过审批放行、`p_expected_version` 与 items 校验；PostgREST 命名调用还可能因重载不唯一报错。
- 建议：迁移显式 `DROP FUNCTION IF EXISTS public.replace_order_itinerary(uuid, jsonb);` 再建新签名，新参数带 DEFAULT；在 `migration-rpc-contract.test.ts` 加一条重载断言（可选）；M1 验收 4 的「旧签名兼容」改成「旧调用体（不带新参数）在 DEFAULT 下成功，且不存在旧重载」。

**B4 · `order_modify_requests` 唯一约束是「全状态唯一」，审批链无法重复使用，且审批是订单级而非操作级。**
- 证据：`20261219000019_order_modify_requests.sql:47` `CONSTRAINT order_modify_requests_one_pending UNIQUE (order_id) DEFERRABLE INITIALLY DEFERRED`（无 `WHERE status='pending'`）；`request_order_modify` 先查 pending 再 INSERT（`:166-178`），批准→consumed 后再次 INSERT 会撞 23505；`order_modify_approved` 只看「是否存在 approved」（`:261-270`），`consume_order_modify` 把该订单所有 approved 置 consumed（`:297-305`）。
- 影响：M3 验收 5「提交并批准后成功一次，第二次再 409」实际做不到（无法提交第二次申请）；且一张用于「改价格/改备注」的批准会被「替换行程」消耗，或反之，审批与操作不对应。
- 建议：把唯一约束改为部分唯一索引 `UNIQUE (order_id) WHERE status = 'pending'`；明确审批消费语义（按操作类型记录，或至少规定「批准单被任一写操作消费」并在 UI 上写明）；M3 依赖此项，属于 M3 前置迁移。

**B5 · `order_itinerary_items` 没有 RLS / GRANT 设计。**
- 证据：§2.5 只列字段与索引，§2.9 迁移 2 只写「建 order_itinerary_items；给 order_itinerary_days 加 6 列；扩充 RPC」，全文未出现该表的 RLS、grant、select 策略；`order_itinerary_days` 的既有写法是 `GRANT SELECT/INSERT/UPDATE/DELETE TO authenticated` + 策略（`20261201000002:27-94`）。
- 影响：默认无 grant 则前端列表（走用户 JWT）读不到 items；若照抄 days 的写策略则 PostgREST 可直写，绕过 `replace_order_itinerary`、版本锁与审计。
- 建议：明确 `order_itinerary_items` 只 `GRANT SELECT` + SELECT 策略（经父订单 RLS 收敛到 `order.read` 与 own 范围），写只走 RPC；并补跨租户/直写拒绝测试。

**B6 · `resolve_share_link` 的鉴权与访问码校验自相矛盾。**
- 证据：§2.7 说「`access_code_hash` 服务端计算，DB 不校验」「公开页走服务端 RPC / service_role」「绝不 grant 给 anon」；但仓库所有 `SECURITY DEFINER` 写/读 RPC 都 `GRANT ... TO authenticated`（如 `20261216100004:468-500`）。
- 影响：若 `resolve_share_link` 也 grant 给 authenticated，任何登录用户可直调 PostgREST 拿 payload，**绕过访问码**；若只 grant service_role，API 必须先读 `share_links` 行校验访问码（需要 service_role 读路径或额外 RPC），设计没有写。`resolve` 若同时更新 `view_count/last_viewed_at`，公开无鉴权写放大也没有节流设计。
- 建议：明确二选一并写进迁移：① `resolve_share_link` 只 grant `service_role`（REVOKE from authenticated/anon），API 用 service_role 读行、校验访问码与过期、再调 resolve；② 访问码校验放进 DB 函数（`p_access_code text`，只存慢哈希），函数返回 `access_required/denied/expired/not_found`；同时规定 `view_count` 更新节流或异步。

**B7 · 公开图片代理未限定附件 `entity_type`，会泄露合同/发票附件。**
- 证据：同一订单 `entity_id` 下同时存在 `order_itinerary`、`order_contract`、`order_invoice` 附件（`20261216100005_settings_fields.sql` 的 CHECK；`tenant-attachments/routes.ts:29-45`）；§4.2 只写「服务端校验 token → 宿主实体 → 附件归属」。
- 影响：持有订单分享 token 的人把 `attachmentId` 换成该订单的合同扫描件/发票附件 ID，经 `/api/public/shared/:token/images/:attachmentId` 可读出合同/发票（隐私与商务信息泄露）。线路侧同理需限定 `route_cover` / `route_itinerary_day`。
- 建议：代理显式白名单 `entity_type`（订单分享只允许 `order_itinerary`，线路分享只允许 `route_cover` / `route_itinerary_day`）+ `status='stored'` + `content_type LIKE 'image/%'` + 组织一致；补一条「用同订单合同附件 ID 请求图片代理 → 404」的集成测试。

### 高

**H1 · 模板 → 订单的字段映射未定义，`description NOT NULL` 与 60 天上限会卡死带出。**
- 证据：模板 `route_itinerary_days.title NOT NULL`、`description` 可空（§2.2）；订单 `order_itinerary_days.description NOT NULL`（`20261201000002:13`）且 `replace_order_itinerary` 要求 description 非空（`20261203000003:55`）；前端按 description 过滤空行（`order-itinerary-section.vue:105`）；契约 `days.max(60)`（`order-itinerary.ts`）。
- 影响：模板天只有 title 没有 description 时，from-route 直接违反 NOT NULL 或写入空行程；>60 天模板带出后无法往返。
- 建议：规定快照映射 `description = description ?? title`（或 `title + summary`），`title/summary/transport` 明确落列；模板天数上限与订单契约统一（或明确订单侧截断/提示）。

**H2 · 图片跨层快照（模板→订单、订单→另存模板、线路导入）完全空白。**
- 证据：模板图挂 `route_*`，订单图挂 `order_itinerary`（`20261201000002:1-3` 注释）；`order_itinerary_ready` 只认订单自己的 stored 图（`:182-202`）；§6.2 #2 也承认模板图不顶替；但 from-route / reset / save-as-route / copy-from 是否复制图、怎么复制（storage 对象复制还是引用）未写；`tenant_attachments.storage_path` 是 UNIQUE（`20261201000001:24`），跨实体共享对象路径会导致删除互相影响。
- 影响：用户从模板带出后确认出团仍被拦（现有 `order-detail-drawer.vue:406-421` 会提示缺图，但文案未说明「模板图不算」）；另存为模板后订单图丢失或产生共享对象删除风险；整份覆盖后旧图成为孤儿对象（存储成本与隐私残留）。
- 建议：明确「带出/另存不复制图片，只复制文字与项」并在 UI 引导上传订单行程图；或明确「复制时服务端 copy 对象并建新附件行」，并定义旧图清理（删天/删线路/覆盖保存后的孤儿回收）。

**H3 · 审计写入方式与模板表 RLS 口径冲突。**
- 证据：`authenticated` 对 `audit_events` 只有 SELECT（`20261003000000_identity.sql` 的 GRANT 段），写入唯一入口是 `write_audit` RPC（`20261209000003_audit_request_id_redaction.sql`；`order-audit.ts:11-25`）；而设计 §2.9 把 `route_itinerary_days/items` 的 insert/update/delete 策略设为 `route.write`（PostgREST 可直写），§3.4 又要求每次覆盖写审计。
- 影响：直写绕过 `expectedVersion`、整份覆盖与审计；API 直接 INSERT audit_events 会 403。
- 建议：模板两张表照 `tenant_attachments` 口径只 `GRANT SELECT`，写只走 `replace_route_itinerary` / `copy_route_itinerary_from`；审计统一走 `write_audit`（或在 SECURITY DEFINER RPC 内写），meta 键沿用 `order-audit.ts` 的约定。

**H4 · 分享链接列表/token 的订单归属越权。**
- 证据：订单 own 范围是 `coalesce(sales_owner_id, created_by) = auth.uid()`（`20261219000003_order_owner_scope_flip.sql` 的 `orders_select_scoped`）；§2.7 的 `share_links` SELECT 策略只写「同组织 + `route.read`/`order.read` 按 entity_type 分支」，没有归属判定；`token` 本身在行里。
- 影响：销售可读同组织其他销售订单的分享链接与 token（token 即访问凭证），或经 `GET /api/share-links` 拿到他人订单 token；与 §3.3 注 4「own 的销售不能分享别人名下的订单」只覆盖了创建、没覆盖读取。
- 建议：`share_links` 对 `entity_type='order'` 的 SELECT 策略复用 `coalesce(sales_owner_id, created_by)`（EXISTS 子查询）；`GET /api/share-links` 服务层同样按数据范围过滤；列表是否掩码 token 需明确。

**H5 · `itinerary_version` 与图片上传耦合。**
- 证据：§2.6 写「保存行程/图片时 +1」；§3.1 D 用 `expectedVersion` 做乐观锁；§3.2 B 用版本差显示「模板已更新」。
- 影响：另一标签页只换了封面/删了一张日图，就会让正在编辑行程的人保存 409；订单横幅显示「模板已更新」但行程内容没变。
- 建议：拆成 `itinerary_version`（仅行程内容变更时 +1）与图片/封面版本（或图片不参与版本），并在契约里说明。

**H6 · 新建订单有两个入口，设计只改了弹窗；且改 value 为 id 会破坏历史回显。**
- 证据：`order-form-modal.vue` 同时用于新建与编辑（`views/trade/order/index.vue:1612`），`form.routeName` 作为 Select value（`:484`），编辑时把历史 `order.routeName` 钉成 `{label,value: name}`（`:216、248-251`），`onRouteSaved` 也按 name 追加（`:418-421`）；另有独立建单页 `views/orders/create/index.vue`，同样 `form.routeName` 作为 value（`:1311`）、`listRoutes` 拉全量（`:817-822`）、AI 路线匹配按 name 写入（`:437-440`）、快捷建线路回填 name（`:662-665`），且被 `orders-replica-parity.test.ts:273-287` 强断言。
- 影响：只改弹窗会造成两个建单入口语义不一致；编辑历史订单时若线路已改名/软删（订单刻意不引用线路），下拉没有对应 id，可能丢 `routeName` 快照或回显空白。
- 建议：两处入口一并纳入 M3；明确「历史 routeName 不在当前线路列表」时如何钉项（保留按 name 的兼容值或显示只读快照）；`onRouteSaved` 写入新 id + name；`createOrder` 请求仍只传 `routeName`（或按决策 1 走服务端）。

**H7 · 与当前 WIP（item 14 下拉搜索修复）直接冲突，未协调。**
- 证据：当前工作区已改 `order-form-modal.vue`（`git diff`）：线路/导游/供应商下拉改为 `fetchAllPages` 全量 + `option-filter-prop="label"` 本地过滤；新增 `lookup-options.ts` 注释明确写「为什么不改成服务端 keyword 远程搜索」，并有 `lookup-options.test.ts`、`dropdown-search-bugs.e2e.ts`。设计 §3.1 C 与 §6.3 要求线路下拉改远程搜索 + value 改 id。
- 影响：M3 会推翻 item 14 刚定的方案与测试；两条线同时改同一段代码会互相覆盖。
- 建议：先协调：item 14 保留筛选类下拉的 `fetchAllPages`，把「线路选择下拉」显式划给 M3（含远程搜索与 id/value 改造），并约定测试归属；或 M3 不做远程搜索，只改 value 为 id（用当前 `fetchAllPages` 上限 1000 条并提示）。

**H8 · 公开分享页的性能验收与现有 SPA/托管方式冲突。**
- 证据：生产为 Worker 同源托管前端与 API（`admin-clean/apps/web-antd/src/lib/api-client.ts:371-372` 注释；`security-headers.ts` 注释）；现有前端是 Vben + ant-design-vue 单入口；`guard.ts:126-139` 无 token 一律跳登录（把 `/s/:token` 加进 `coreRoutes` 可绕过，但设计未写接入点）；`public/_headers` 与 API `SECURITY_HEADERS` 被 `udone/tests/tooling/security-headers.test.ts:34-41` 强制完全相等，`X-Robots-Tag` 加一边会红；API 响应头管不到静态 HTML。
- 影响：`/s/:token` 若挂在同一 SPA 入口，首屏要加载整个后台 bundle，M5 验收「首屏 ≤200KB / Lighthouse 移动端 ≥80」基本不可能；静态 HTML 的 `noindex` 需要 `_headers` 或 meta，而不是 API 头。
- 建议：改为独立轻量公开入口（独立 HTML/极小 JS，或独立静态页），或在方案中下调验收指标并明确 `/s/:token` 的 router/layout/fallback 接入与 `_headers` 同步改法。

**H9 · 访问码限流依赖现有内存桶，做不到承诺的防爆破。**
- 证据：`apps/api/src/middleware/rate-limit.ts` 是进程内固定窗口，按 `clientKey`（IP，优先 `cf-connecting-ip`）计数，不支持 token 维度；`udone/.harness/CONTRACTS.md` §7 自认限流「只挡单点滥用，不挡分布式攻击」；Workers 多 isolate 不共享计数。
- 影响：4–6 位访问码（10^4–10^6）在分布式/多 isolate 下可被高速枚举；「同 token+IP 5 次/10 分钟」无法实现。
- 建议：要么引入全局存储（Durable Object / KV / D1）做按 token+IP 计数，要么把访问码定位为「礼貌门槛」并强化为 6 位以上+慢哈希+盐，同时接受弱限流；在方案中写明取舍。

**H10 · `save-as-route` 未处理线路唯一名与主数据必填规则。**
- 证据：`routes` 有 `UNIQUE (organization_id, name)`（`20261115000006:33`），且软删行占名（`20261216000001` 恢复函数注释明确 23505→409）；设计默认名「<线路名>-<团号/日期>」，未定义撞名重试/提示、必填字段（前端表单要求类型/地区/出发城市/天数，`routes.parity.test.ts` 有必填断言）、新线路默认 `is_active/group_status`、是否复制图片。
- 影响：另存可能 409 或产出不满足列表/校验的线路。
- 建议：RPC 内生成唯一名（冲突追加序号）或返回 409 让前端改名；明确新线路字段默认值与图片策略。

### 中

- **M1 · `listRoutes` 无行程计数**：列表徽标「6 天 / 18 项」（§3.1 A）需要 `listRoutes` 返回 day/item 计数，但 M2 写「后端无需新增（M1 已足）」，M1 契约清单也未列 `tourRouteSchema`/`listRoutes` 扩展；且 `admin-clean/.../e2e/trade-master-data.e2e.ts:151` 用 `tourRouteListResponseSchema.parse` 造夹具，新增必填字段会撞红（应可选/带默认并同步夹具）。
- **M2 · 线路页「行程」按钮放在 `v-if="canWrite"` 内会导致只读角色看不到**：`routes/index.vue:811` 操作列整块 `v-if="canWrite"`；sales/finance 有 `route.read` 无 `route.write`，与 §3.3「看线路模板行程 ✓」矛盾。
- **M3 · §6.1 表头断言与 §3.1 冲突**：按钮放操作列内不新增列、不会破坏 `routes.parity.test.ts:18-42` 的 11 键顺序；若新增「行程」列才需要改。两处写法需统一。
- **M4 · 软删宿主与 `copy-from`/`from-route`/分享 resolve 的边界未写**：`soft_delete_route` 不做引用检查；模板天会留在表里。RPC 必须显式排除 `deleted_at IS NOT NULL` 的线路；分享链接 resolve 对宿主已软删/停用的线路或订单应返回 404，设计只说 token 过期/撤销。
- **M5 · 分享链接宿主生命周期与版本快照**：`entity_type/entity_id` 无外键，宿主物理删后链接悬空；§3.4 说链接指向线路当前版本，但 §1.2 又强调合同/出团通知书要与「当时那一版」一致——`itinerary_version` 只是计数器，不保存历史版本，无法还原 v3。需要明确是否保存模板版本快照表，或把「版本快照」限定为订单实例快照。
- **M6 · 线路分享价格不能拿 `routes.remark`**：remark 是内部备注（列表「描述」列，`routes/index.vue:795` 直接展示），当对外价格会泄露内部备注；应新增专用公开字段（如 `price_hint`）或明确不支持价格区间。
- **M7 · 访问码哈希与 options 契约缺失**：无算法/盐/比较方式；`options` jsonb 无形状校验；列默认 `'{}'` 但线路/订单默认展示策略不同（线路默认不显示价格、订单默认显示），需在契约/RPC 明确默认合并规则与 `showDayNotes` 的真实语义（`note` 是内部备注，永不输出）。
- **M8 · `expires_at` 可空 = 永久**：应用层「默认 30 天」没有 DB 兜底，漏传即永久公开（订单分享含日期/人数风险高）；建议 RPC 默认 `now()+30d`，仅显式 `longLived` 才允许 null，或加 CHECK。
- **M9 · 附件实际大小未校验**：`completeTenantAttachment` 只 HEAD 存在性、忽略返回的 `byteSize`（`tenant-attachments/routes.ts` complete handler）；签名上传策略无大小/类型限制（`ops/storage/qiniu.ts:116` policy 只有 deadline/scope）；客户端可谎报 `byteSize` 绕过 15MB。公开分享会放大为对外带宽/存储滥用。
- **M10 · 线路图策略与租户策略冲突**：§4.1 说线路图「吃租户策略」，但 §2.8/M4 要求封面单张、每日 ≤6 张；现有 API 只有统一 `policy.maxPerEntity`（`tenant-attachments/routes.ts:193-198`），需像 `ORDER_CONTRACT_ATTACHMENT_POLICY` 一样新增独立策略常量，并在 `permissionByEntityType` 增加 `route_cover/route_itinerary_day/route_itinerary_item` → `ROUTE_READ/ROUTE_WRITE`。
- **M11 · 契约与 DB 硬上限不一致（既有）**：`TENANT_ATTACHMENT_MAX_BYTES=26_214_400`（`tenant-attachments.ts:22`）vs DB 15728640（`20261219000016:64`）vs 公司设置允许到 26_214_400（`company-settings.ts:82`）。线路图「吃租户策略」会踩到，应一并对齐。
- **M12 · 迁移命名与 schema 检查**：设计给的名字 `routes_itinerary_template`、`order_itinerary_items`、`share_links + attachment_route_entities` 不符合 `scripts/db/apply-migrations.mjs` 的 `FILE_PATTERN = /^(\d{14})_([a-z0-9_]+)\.sql$/`（违反 `DATABASE_STANDARDS.md:8`，脚本会直接报配置错误）；`share_links + attachment_route_entities` 不是文件名；新增迁移后 `pnpm schema:check`（`udone/package.json:24`）会因 `.harness/docs/generated/db-schema.md` 未重生成而失败，需 `pnpm schema:generate`，§6.1 未列。
- **M13 · 会撞红的既有测试清单不完整**：除文档列出的，还至少有 `udone/tests/tooling/security-headers.test.ts`（若动响应头）、`udone/tests/database/sql-expression-safety.test.ts`（新 SQL 禁 `pg_catalog.coalesce` 等）、`packages/contracts/src/{tenant-attachments,permissions,orders}.test.ts`、`udone/tests/integration/{routes,tenant-attachments,audit-events}.test.ts`、`admin-clean/.../routes/{route-display,route-masterdata}.test.ts`、`admin-clean/.../order/{lookup-options,order-display,orders-replica-parity}.test.ts`、e2e `trade-master-data.e2e.ts`、`orders-flow.e2e.ts`、`business-flows.e2e.ts`、`audit.e2e.ts`、`dropdown-search-bugs.e2e.ts`、以及 `udone/scripts/api-coverage.mjs` / `contract-test-coverage.mjs`（如 CI 启用）。
- **M14 · M1–M5 拆分重叠/顺序矛盾**：§2.9 说三个迁移文件（含 share_links、附件分支、order 联动 RPC），§5 M1 迁移栏也写「三个迁移文件…4–6 个 RPC」，但 M3 又列后端端点与迁移（审批放行 + `p_expected_version`），M4/M5 又各自列迁移；M1 验收 3 要测 `route_cover` 上传 403，但图片权限分支与 UI 放在 M4。需明确每个迁移/端点唯一归属阶段。
- **M15 · 订单分享默认策略自相矛盾**：§4.2 说订单分享入口默认 `showPrice=true/showContact=true`；决策 3 说「订单分享默认关闭，需逐单显式开启…强制建议设访问码」。且 `showContact` 来源是公司 settings 还是销售个人手机号未定义。
- **M16 · 与确认出团/锁团检查的交互**：`order-detail-drawer.vue:406-421` 的 `checkItinerary` 只查 days 非空 + `order_itinerary` stored 图；模板带出后 items 有但图无，`itinerary-missing-hint` 已存在（`:1060-1065`），但文案与「从模板导入」流程没有说明「模板图不算订单行程图」。

### 低

- **L1**：`route_itinerary_items` 缺 `created_by/updated_by`（days 有）；`route_itinerary_days.created_by/updated_by` 未写 `ON DELETE RESTRICT`（`routes` 是 RESTRICT，`20261115000006:28-30`）。
- **L2**：`share_links` 缺 `updated_at`；`token` CHECK 40..64 过宽（建议固定 43）；`entity_id` 多态无法外键，需在 RPC 内校验宿主存在与组织。
- **L3**：diff 描述「按天+项标题模糊匹配」与已有 `source_item_id`/`source_day_index` 不一致，建议优先按 source_* 精确匹配、模糊仅兜底；模板只存当前版本，无法展示「v3→v7 改了什么」，横幅文案需改为「与当前模板的差异」。
- **L4**：§3.3 把 operator 与 departure 都标计调且未标 operator `own` 范围（`permissions.ts:104`）。
- **L5**：引用的 `Docs/REMAINING_TASKS_2026-12-02.md:26` 已过期（`udone/apps/web` 不存在）；其余 `Docs/REPLICATION_SPEC.md`、`Docs/replica/gap-close2/*` 未逐一核验，建议保留但标注日期。
- **L6**：`routes.days` 与模板天数软提示方向对；`routes_name_key` 软删占名已由恢复函数处理，但「新建同名线路」与「恢复同名线路」的 409 文案需区分。

---

## 3. 交互链路挑战

1. **建单带出不闭环**：§3.2 A 说 from-route 失败可在订单详情点「从模板导入」重试，但 §3.2 B 只定义了依赖 `source_route_id` 的 `reset-from-route`，附录 A 没有「订单详情选择线路带出」的端点（`POST .../from-route {routeId}` 只在建单后调用一次）。失败后 `source_route_id` 为 NULL，重试入口不存在。需补端点 + 选线路弹窗，或按决策 1 在 `create_order_with_items` 事务内带出。
2. **「另存为新线路模板」与角色表矛盾**：§3.3 说「销售发现的偏差走『订单里改 + 另存为新线路』」，但同表「另存为线路模板 / 从其他线路导入」sales 为 ✗（sales 无 `route.write`，`permissions.ts:124-135`）。文案要改为「由计调/管理员另存」或给销售开受控入口（不建议）。
3. **已锁团审批**：见 B4；且若 `replace_order_itinerary` 接入 `order_modify_approved`，必须与 `update_order_with_items` 一样在成功后调用 `consume_order_modify`，两个写口共用同一审批单，需明确消费语义（建议按操作类型记录或在 UI 提示「批准单将被本次修改消耗」）。
4. **从其他线路导入（`copy-from`）**：需校验源线路同组织且未软删、目标线路 `route.write`、携带目标 `expectedVersion`；图片是否随导入未写（同 H2）。
5. **只读角色入口**：sales/finance 要能打开线路行程抽屉查看（§3.3），但 `routes/index.vue:811` 操作列整块 `v-if="canWrite"`，按钮放里面就看不到（M2）。
6. **既有交互同步改造清单**：新建订单两入口（H6）、编辑订单弹窗历史 routeName 钉项（H6）、订单详情抽屉 `checkItinerary` 与提示文案（M16）、确认出团/锁团（沿用 `order_itinerary_ready`，设计不放宽是对的）、锁团改单审批（B4）、线路列表徽标（M1）。

---

## 4. 图片与分享方案挑战

- **实体类型与存储**：复用 `tenant_attachments` + `tenant-files` 私有桶、对象键带 entity_type、切后端零迁移（`Docs/STORAGE_BACKEND_SWITCH.md:47`）判断正确；但需补 `company_logo` 等 8 种现有 CHECK（F3），并按 B1 定稿 `route_itinerary_day` 的 entity_id 语义。
- **压缩与配额**：前端 canvas 压缩（长边 2048 / WebP 0.82 / ≤800KB）方向合理；但「吃租户策略」与「封面 1 张 / 每日 6 张」冲突（M10），且契约/DB/设置三处上限不一致（M11）；前端压缩不可信，服务端只 HEAD 不校验大小（M9），需补 `head.byteSize` 比对与 content-type 校验。
- **旧图清理**：换封面删旧对象需要 API 先删存储对象再删行（现有 `delete_tenant_attachment` 只删 DB 行并返回 path，由路由层删对象）；整份覆盖保存后不再引用的每日配图、被删线路的图片、失败上传的 pending 行/对象，均未定义清理/回收；`save-as-route`/`from-route` 若共享 storage_path 会互相影响（UNIQUE 且删除会连带）。
- **公开页鉴权**：token 256bit 足够、过期/撤销 404 正确、不暴露 storage 路径正确；但 `resolve_share_link` 授权与访问码校验矛盾（B6）、图片代理附件类型越权（B7）、访问码弱且限流不可靠（H9）、`expires_at` 可空永久（M8）、JSON 响应缓存头未定义（建议 `Cache-Control: private, no-store` 或短 TTL 且撤销即失效）、静态 HTML 的 `X-Robots-Tag` 不生效（H8）。
- **隐私**：裁剪字段列表（成本/利润/供应商/internal/note/客户/订单号/销售）方向正确；`showContact` 来源需确认是公司公开联系方式；订单分享展示真实日期/人数风险高，建议默认强制访问码 + 默认 30 天过期；线路分享价格不要用 `remark`（M6）。

---

## 5. 实施计划与测试影响

- **M1 范围**：按现文 M1 同时包含模板模型、订单 items/6 列、from-route/reset/save-as-route/diff RPC、share_links、附件分支，实际是 M1+M3+M4+M5 的数据库部分；建议 M1 收缩为「模板两张表 + routes 3 列 + client_key + 附件四处权限修正（B2）+ 迁移命名/schema 生成」，订单联动与分享各自阶段的迁移单列（M14）。
- **验收可测性**：M1 验收 3（销售 403）需补「直调 PostgREST RPC」断言（B2）；验收 4（旧签名兼容）依赖 B3 的 DROP+DEFAULT；M5 验收 5（首屏 ≤200KB / Lighthouse ≥80）与 SPA 现状冲突（H8）；M4 验收 1（byteSize 与 HEAD 一致）目前没有 HEAD 大小比对（M9）。
- **依赖顺序**：M1→M2→M3 与 M1→M4→M5 的图基本合理；但 M4 的图片挂载键（client_key）必须在 M1 定稿（B1），否则 M4 返工；M3 的审批依赖 B4 的前置修复。
- **守卫脚本**：`route-parity.test.ts` 会自动对账 ROUTES 与 Hono 路由（新增 11+ 端点必须两边都登记，公开端点 `/api/public/shared/*` 也进 ROUTES，且需用 `respond()` 或明确绕过并写 response schema，否则撞 `response-guard`/`route-parity`）；`migration-rpc-contract.test.ts` 不识别重载（B3）；`schema:check` 需重新生成 db-schema（M12）；`sql-expression-safety.test.ts` 禁 `pg_catalog.coalesce`；`security-headers.test.ts` 强制 `_headers` 与 API 头完全一致。
- **与 item 14 冲突**：见 H7，必须在 M3 前协调。

---

## 6. 决策点挑战

**决策 1（orders 是否加 route_id）**：方案 A 的代价被低估——建单与带出分两次请求，失败时 `source_route_id` 也没有，无法追溯与重试；两个建单入口都要各加一次调用（H6）。建议至少给 `orders` 加可空 `route_id`（无外键或 `ON DELETE SET NULL`，与 `source_route_id` 同语义），或在 `create_order_with_items` RPC 内一次性接收 `routeId` 并同步写 `source_route_id`（事务内原子）；存量只回填唯一匹配，其余留空，不必全量回填。

**决策 2（模板改动是否回溯）**：不回溯正确，保留。需补：模板只存当前版本，`itinerary_version` 不能还原历史版本，若合同/出团通知书要「当时那一版」，要么把凭证限定为订单实例快照，要么新增模板版本表（被忽略的决策点）。

**决策 3（分享页价格 / 订单分享）**：方向对，但① 线路价格不要用 `routes.remark`（M6），应新增专用公开字段；② 「订单分享默认关闭」与 §4.2 默认 `showPrice=true/showContact=true` 矛盾（M15）；③ 需新增决策：订单分享是否强制访问码/强制 30 天过期/是否允许长期链接；`showContact` 是否只取公司公开联系方式；是否展示真实日期与人数。

**附带决策 4（锁团改行走审批）**：方向正确，但依赖 B4（唯一约束改为 pending 部分唯一 + 审批范围/消费语义），否则不可实现；且需处理「同一批准单被改单与改行程两个写口共用」的消耗语义。

**附带决策 5（模板图片挂载键）**：正确且是阻断项；建议直接定为 `client_key uuid`（`entity_id = client_key`，`tenant_attachment_entity_exists` 按 client_key 查）或统一挂 `route.id` + 相对天序；并同步改写 §2.8 表、§4.1、迁移 3、M1 验收；保存语义从「delete+insert」改为按 client_key upsert（或明确保留 day 行 id）。

**建议新增的决策点**：① 模板版本历史是否保存（合同/出团通知书凭证要求）；② 建单与带出是否事务化（orders.route_id 或 RPC 内带出）；③ 公开分享在宿主软删/停用/改名后的失效与快照策略；④ 订单分享的强制访问码/过期/脱敏边界；⑤ 图片跨层复制策略（from-route/reset/save-as-route/copy-from 是否复制对象、配额与孤儿清理）；⑥ 公开端点限流的全局存储方案（DO/KV/D1 或接受弱限流并强化访问码）；⑦ `itinerary_version` 与图片/封面版本分离。

---

## 7. 问题清单（按严重度汇总）

### 阻断（进 M1 前必须修）
1. **B1** 模板整份覆盖与 `route_itinerary_day` 挂 day.id 自相矛盾；client_key 未进入模型/迁移/附件校验。证据：§2.2/§2.8/§4.1/§2.9 与 §6.2 #3、决策 5 冲突。影响：模板图片必失联或返工。修复：定稿 client_key 或 route.id 挂载 + 按 client_key upsert + 同步改文档/迁移。
2. **B2** 附件权限只改 create，漏 `complete_tenant_attachment`（`20261216100004:295-299`）与 `delete_tenant_attachment`（`:336-340`）。影响：销售可直调 RPC 越权完成/删除线路图。修复：四处同步或抽公共函数，补直调拒绝测试。
3. **B3** `replace_order_itinerary` 增参未 DROP 旧函数（先例 `20261231000001`）。影响：旧重载残留绕过审批/版本；PostgREST 重载不唯一。修复：显式 DROP + 新参数 DEFAULT + 重载断言。
4. **B4** `order_modify_requests` 的 `UNIQUE (order_id)`（`20261219000019:47`）全状态唯一，审批链不可重复；审批是订单级非操作级。影响：M3 验收 5 不可达、批准单被误消耗。修复：改部分唯一索引 + 明确消费语义。
5. **B5** `order_itinerary_items` 无 RLS/GRANT 设计。影响：读不到或 PostgREST 可直写绕过 RPC/审计。修复：补 SELECT 策略与只读授权，写只走 RPC。
6. **B6** `resolve_share_link` 授权与「DB 不校验访问码」自相矛盾。影响：authenticated 直调绕过访问码；或 API 无法先校验。修复：只 grant service_role 或把访问码校验放进函数，写死 GRANT 清单。
7. **B7** 公开图片代理未限定附件 entity_type。影响：订单 token 可读合同/发票附件。修复：白名单 entity_type + stored + image/* + 同组织，补越权测试。

### 高
8. **H1** 模板→订单字段映射缺失（description NOT NULL、title/summary 落列、60 天契约上限）。
9. **H2** 图片跨层快照/复制/旧图清理未设计；模板图不满足订单 `order_itinerary_ready` 的 UI 引导缺失。
10. **H3** 审计只能走 `write_audit`（authenticated 无 INSERT），模板表 RLS 允许 PostgREST 直写绕过版本/审计。
11. **H4** `share_links` 读策略/列表 API 未按订单 own 归属收敛，销售可读他人订单 token。
12. **H5** `itinerary_version` 与图片上传耦合导致 409 与「模板已更新」误报。
13. **H6** 新建订单两入口只改弹窗；value 改 id 破坏历史 routeName 钉项与 `onRouteSaved`。
14. **H7** 与 WIP item 14（fetchAllPages + 本地过滤，`lookup-options.ts` 注释明确拒绝远程搜索）直接冲突。
15. **H8** 公开页挂在同源 Vben SPA 入口，首屏/Lighthouse 验收不现实；`/s/:token` 接入 guard、SPA fallback、静态 HTML noindex、`_headers` 同步均未写。
16. **H9** 限流是进程内按 IP 固定窗口（`rate-limit.ts`），做不到 token+IP 5 次/10 分钟；访问码 4–6 位弱。
17. **H10** `save-as-route` 未处理 `routes` 名称唯一（含软删占名）与必填字段/默认值/图片。

### 中
18. **M1** `listRoutes` 缺行程计数；e2e 夹具会因新增必填字段撞红。
19. **M2** 线路页操作列整块 `v-if="canWrite"`，只读角色看不到「行程」入口。
20. **M3** §6.1 表头断言说法与 §3.1 操作列按钮方案冲突。
21. **M4** 软删线路/订单被 `copy-from`/`from-route`/分享 resolve 引用的边界未写。
22. **M5** 分享链接宿主生命周期与模板版本快照（`itinerary_version` 不能还原历史）未定义。
23. **M6** 线路分享价格复用 `routes.remark` 会泄露内部备注。
24. **M7** 访问码哈希算法/盐/比较方式、`options` 校验与默认合并规则缺失。
25. **M8** `expires_at` 可空 = 永久，无 DB 兜底。
26. **M9** `completeTenantAttachment` 不校验 HEAD 大小/类型，可谎报 byteSize 绕过 15MB。
27. **M10** 线路图「吃租户策略」与封面 1 张/每日 6 张冲突；需独立策略常量与 `permissionByEntityType` 新键。
28. **M11** 契约 25MB / DB 15MB / 设置 25MB 上限不一致（既有）。
29. **M12** 迁移命名不符合 `apply-migrations.mjs` 的 14 位版本号规则；未列 `pnpm schema:generate`。
30. **M13** 撞红测试清单不完整（见 §5，含 37 个既有 e2e 与多个契约/集成/守卫测试）。
31. **M14** M1–M5 迁移与 RPC 归属重叠、顺序矛盾。
32. **M15** 订单分享默认策略两处矛盾；`showContact` 来源未定义。
33. **M16** 确认出团/锁团检查与模板带出的交互提示未同步。

### 低
34. **L1** 模板 items 缺 created_by/updated_by；days 外键未写 ON DELETE RESTRICT。
35. **L2** `share_links` 缺 updated_at；token CHECK 过宽；多态 entity_id 需 RPC 校验宿主。
36. **L3** diff 模糊匹配与 source_* 字段不一致；横幅「模板已更新」只能对比当前模板。
37. **L4** 角色表 operator/departure 混称且未标 operator own 范围。
38. **L5** 过期文档引用（`REMAINING_TASKS_2026-12-02.md:26` 的 `udone/apps/web` 已不存在）。
39. **L6** 软删线路同名新建/恢复的 409 文案区分。

---

## 8. 方案中正确、值得保留的部分

1. **双层模型（模板编辑对象 / 实例凭证对象）+ 只快照不引用**：与仓库既有的 `orders.route_name` 快照口径一致（`20261115000006:7-11`、`tour-routes.ts:10-17`），也符合旅游行业惯例；方向正确。
2. **识别到整份覆盖会重建 day 行导致图片失联，并提出 `client_key` 方向**（§6.2 #3、决策 5）：全文最有价值的发现，只需贯彻到模型与迁移。
3. **不新增权限码，复用 `route.read/route.write/order.read/order.write`**；sales 不能改模板的取舍正确（`permissions.ts:124-135` 无 route.write；operator/departure 有，`20261202000001:38、46-47`）。
4. **不放宽 `order_itinerary_ready`（仍要求订单自己 ≥1 张 stored 图）**，坚持既有闸口，正确。
5. **分享页服务端裁剪 payload、过期/撤销返回 404 而非 403、不暴露 storage 路径、图片代理、noindex 不收录、不做水印/防右键、不做自定义短码、不做服务端 PDF**：取舍务实，方向正确（需按 B6/B7/H8/H9 补齐实现细节）。
6. **模板保存不批量回写历史订单**（决策 2）：避免一次误点改掉在途团，正确。
7. **复用 `tenant_attachments` 多态底座与对象键，切 Supabase/七牛零迁移**（`Docs/STORAGE_BACKEND_SWITCH.md:47`）：正确。
8. **复用 `write_audit`、`audit_events_entity_created_at_idx`、`order_modify_requests` 的方向**：正确（但需先修 B4）。
9. **分阶段思路与并行关系（M4/M5 可并行）、不新增拖拽依赖（原生 draggable + 保留 ↑↓ 按钮）、线路导入用 keyword 远程搜索**：思路合理（与 item 14 现状冲突需协调，见 H7）。
10. **风险自白（§6.2 #3、§6.3 测试影响）** 体现了诚实；其中 E2E 判断已过期，其余可保留并补全。

---

## 9. 复核方法与限制

- 本报告所有仓库事实均通过读取文件、grep 与只读 git 状态核对；未修改业务代码、未修改设计原文、未提交任何改动。
- 未运行测试套件与构建（只读复核）；引用的测试行为来自源码阅读。
- 未核验 `Docs/REPLICATION_SPEC.md`、`Docs/replica/gap-close2/*` 等背景文档的逐行内容，仅核验了与设计结论直接相关的 `REMAINING_TASKS_2026-12-02.md` 片段。
