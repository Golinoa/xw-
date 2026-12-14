# 订单操作日志：从说明文字到真表格

状态：已完成（2026-12-14）。范围：订单详情抽屉「操作日志」四列表格 + 其数据链路。

## 结论

抽屉里那张表过去只有一句「缺口：listAuditEvents 没有 entityId 参数，订单模块也不写 audit_events」。
现在这两件事都补上了：订单的创建 / 改单 / 状态迁移 / 批量锁定 / 删除 / 恢复都会写 `audit_events`，
查询按 `entityType='order'` + `entityId` 在服务端收窄，抽屉显示真实的时间 / 操作人 / 动作 / 详情，
没有记录时显示「暂无操作日志」。

## 一、查询契约：entityId

- `udone/packages/contracts/src/audit.ts`：`auditListQuerySchema` 增加 `entityId: z.string().uuid().optional()`。
  注释写明为什么必须走服务端：客户端拿一页再 filter，组织日志超过一页时详情页会静默漏行。
- `udone/apps/api/src/modules/audit/audit-service.ts`：
  - `list` 新增 `if (filter.entityId) query.set('entity_id', \`eq.\${filter.entityId}\`)`；
  - `summarize` 优先读 `metadata.changes`（字符串数组，`join('；')`，截断 300 字符），
    其次才是原有的 `orderNumber` → `from`/`to` → `reason` → action 兜底。
- 新增 `udone/apps/api/src/modules/audit/audit-service.test.ts`（6 用例）：
  entity_id 真的进了查询串、没传时查询串里不出现该参数、changes 摘要、订单号摘要、状态对摘要、无元数据时退回 action。

## 二、写入侧：order-audit.ts

新文件 `udone/apps/api/src/modules/orders/order-audit.ts`：

- `ORDER_AUDIT_ACTIONS = ['order.create','order.delete','order.restore','order.transition','order.update']`
- `recordOrderAudit(client, organizationId, events)`：逐条 POST `rpc/write_audit`，
  body = `{ requested_action, requested_entity_type: 'order', requested_entity_id, requested_metadata }`。
  唯一写入口是库侧 `public.write_audit`（actor / request_id / ip / 设备摘要 / 组织上下文都由它填），
  这一层与前端都不自行 INSERT `audit_events`。写失败只 `console.warn`，**不翻转已成功的业务结果**。
- `loadOrderAuditSnapshots(client, organizationId, orderIds)`：窄查询
  `orders?organization_id=eq.X&id=in.(…)&select=id,order_number,status,departure_date,return_date,adult_count,child_count,receivable_total,payable_total`，
  失败返回空表（日志少几个字段 ≪ 把成功写操作拖成 500）。
- `describeOrderChanges(before, after)`：只比对 `receivableTotal / payableTotal / departureDate /
  returnDate / adultCount / childCount`，输出 `字段 旧值 → 新值`；numeric 去尾零（`12000.00` → `12000`），
  null 显示 `—`；一个字段都没变时返回空数组。

接入点（`udone/apps/api/src/modules/orders/order-service.ts`）：

| 操作 | 动作 | metadata |
| --- | --- | --- |
| create | `order.create` | `{ orderNumber, status }` |
| update | `order.update` | `{ orderNumber, changes? }`（改前快照在 RPC 之前读，空 changes 不落键） |
| transition | `order.transition` | `{ from, to, action, reason? }` |
| batchLock | `order.transition` | `{ from, to: 'completed', action: 'lock', reason? }` |
| softDeleteMany | `order.delete` | `{ orderNumber? }`，只按 RPC 实际返回的 id 逐个记 |
| restore | `order.restore` | `{ orderNumber }`，恢复后重新读快照才拿得到单号 |

所有写入都在业务 RPC 成功之后；`softDeleteMany` / `batchLock` 只记 RPC 真正动到的行，
不按入参数量造日志。`assignOwners` / `upsertArrangement` / `reconcile` 未接审计——不在本次验收范围内。

## 三、迁移：20261216000003_order_audit_entity.sql

```sql
ALTER TABLE public.audit_events ADD COLUMN IF NOT EXISTS entity_id uuid;
CREATE INDEX IF NOT EXISTS audit_events_entity_created_at_idx ON public.audit_events (
  organization_id, entity_type, entity_id, created_at DESC
);
```

`entity_id` 从平台骨架阶段就存在（`20261003000000_identity.sql:34`），这里只是兜底写一次；
真正缺的是索引：原来只有 `(organization_id, created_at DESC)`，按对象查等于整组织扫一遍再过滤。
本迁移不加策略、不加函数、不动权限——「谁能读审计」仍由 `audit.read` 与既有 RLS 决定。

## 四、前端抽屉

- `admin-clean/apps/web-antd/src/views/trade/order/order-detail-drawer.vue`：
  `loadLogs` 的 body 增加 `entityId: orderId`，删掉客户端 `.filter((event) => event.entityId === orderId)`
  （客户端过滤会把「后端漏写一条」变成「抽屉少一行但看起来正常」）；动作列走
  `orderLogActionLabel(row.action, $t)`；空态只显示 `$t(ORDER_LOG_EMPTY_KEY)` / 加载失败文案，
  删除 `logsGap` 那行说明；删除本地 `LOG_ACTION_KEYS` / `logActionText`。
- `order-display.ts` 新增可单测的纯函数：`ORDER_LOG_ACTION_LABEL_KEYS`（同时认后端新写的
  `order.create/update/transition/delete/restore` 与库侧触发器历史写的
  `order.status_changed/amount_changed/created/deleted/updated`）、`ORDER_LOG_EMPTY_KEY`、
  `orderLogActionLabel(action, translate)`（未登记动作原样返回，绝不渲染空行）。
- i18n `zh-CN` / `en-US` `business-orders.json`：删 `logsGap`，加 `logActionAmountChanged`、`logActionRestored`，保持字母序。
- 测试：`order-display.test.ts` 新增 `describe('订单操作日志')` 4 用例（新动作中文化、历史动作兼容、
  未登记动作原样、空态 key 一致）；`orders-replica-parity.test.ts` 把「标注接口缺口」断言换成
  真表格断言（`entityId: orderId`、`orderLogActionLabel(row.action, $t)`、`ORDER_LOG_EMPTY_KEY`、`not.toContain('logsGap')`）。

## 五、验证证据（本机实跑）

| 检查 | 命令 | 结果 |
| --- | --- | --- |
| 后端单测 | `cd udone && corepack pnpm exec vitest run apps/api/src/modules/orders apps/api/src/modules/audit` | 5 文件 / 86 用例通过 |
| 前端单测 | `cd admin-clean/apps/web-antd && corepack pnpm exec vitest run src/views/trade/order` | 4 文件 / 86 用例通过 |
| 后端 lint | `eslint` 6 个改动文件 | 0 问题 |
| 格式化 | prettier（后端 6 文件）、oxfmt（前端 6 文件）、sql-formatter 单文件 | 完成；`format-sql --check` 不再列出该迁移 |
| 后端 typecheck | `pnpm --filter @erp/api typecheck` | 仅剩他人 WIP 错误：`routes/recycle-bin.test.ts`（`listDeleted`/`restore`）、`suppliers/routes.test.ts`（`listDeleted`） |
| 前端 typecheck | `pnpm --filter @vben/web-antd typecheck` | 仅剩他人 WIP：`udone/packages/contracts/src/routes.ts(424,3) TS6133 guideExpenseDecisionParamsSchema` |

改动的文件：

- `udone/packages/contracts/src/audit.ts`
- `udone/apps/api/src/modules/audit/audit-service.ts`
- `udone/apps/api/src/modules/audit/audit-service.test.ts`（新增）
- `udone/apps/api/src/modules/orders/order-audit.ts`（新增）
- `udone/apps/api/src/modules/orders/order-service.ts`
- `udone/apps/api/src/modules/orders/order-service.test.ts`
- `udone/supabase/migrations/20261216000003_order_audit_entity.sql`（新增）
- `admin-clean/apps/web-antd/src/views/trade/order/order-detail-drawer.vue`
- `admin-clean/apps/web-antd/src/views/trade/order/order-display.ts`
- `admin-clean/apps/web-antd/src/views/trade/order/order-display.test.ts`
- `admin-clean/apps/web-antd/src/views/trade/order/orders-replica-parity.test.ts`
- `admin-clean/apps/web-antd/src/locales/langs/zh-CN/business-orders.json`
- `admin-clean/apps/web-antd/src/locales/langs/en-US/business-orders.json`

## 六、注意与遗留

- 前端测试必须从 `admin-clean/apps/web-antd` 目录跑：`orders-replica-parity.test.ts` 用
  `process.cwd()` 拼 locale 路径（注释已写明「用例从 apps/web-antd 目录跑」）。从 `admin-clean` 根跑会
  `ENOENT ... src/locales/langs/zh-CN/business-orders.json`。这次一并把「小节标题带合计金额」改成
  `compact()` + 正则匹配——原断言按字面匹配一行源码，oxfmt 拆行后假红。
- `oxlint` 在这四个前端文件上仍有 19 条既有告警（`prefer-template`、`no-non-null-assertion`、
  `consistent-type-specifier-style`、`vitest/valid-expect`），全部是改动前就存在的写法，本次未新增。
- `recordOrderAudit` 串行写：一次批量删除 50 单 = 50 次 RPC。日志量级远低于业务写，暂不并发化；
  若将来批量操作变大，应改成库侧单次批量插入而不是在这里加 Promise.all。
- 未写审计的写路径：`assignOwners`、`upsertArrangement`、`reconcile`。任务口径只要求
  创建 / 状态迁移 / 金额日期更新 / 删除 / 恢复。
