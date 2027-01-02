# 2027-01-02 订单行程编辑器 M3 修复（前端）

## 今日完成

- 新增 `order-itinerary-payload.ts`：把加载到的行程原样转成 `replace_order_itinerary` 的提交体，天级补齐 `title/summary/transport` 与 `sourceRouteId/sourceRouteVersion/sourceDayIndex`，条目补齐 `dayIndex/period/kind/title/description/startTime/durationMinutes/isInternal/sourceItemId`。
- 重写 `order-itinerary-section.vue` 的读写链路：load 取全字段与 items，save 提交 `days + items + expectedVersion`；三处写入口（导入 / 重置 / 手工保存）都带当前 `version`（从 GET 响应取回），409 提示「他人已修改，请刷新」。
- 新增单测 `order-itinerary-payload.test.ts`：加载 → 不改直接保存，天级字段、items 与 source_* 完整往返。
- `lookup-options.ts` 的 `lookupTruncatedMessageKey` 参数类型放宽，以接受带 items 的完整结果（复核方测试直接传整份结果）。
- 中英文 locale 补 `dayTitle/summary/transport/items/itemsEmpty/changedByOthers/period.*/kind.*`。
- e2e 行程桩补 `version: 0`（契约升级）。实跑：`vue-tsc --noEmit` 0 错、改动文件 eslint 0 错、`test:unit` 1972 passed / 6 failed（均为基线既有或并发 flake）。

## 关键决策

- 提交体空串统一为 null（契约用 null 表示清空），但有值内容绝不被归一成 null。
- 编辑器只丢掉「title 与 description 都为空」的天，其余一律整份回传；`items` 按界面顺序回传，服务端据此派生 sort_order。
- `expectedVersion` 取自行程 GET 返回的 `version`，不依赖订单详情 drawer 的那份可能过期的版本号。

## 遇到的问题

- `route-itinerary-drawer.test.ts` 在整套并行跑时 2 条超时（5000ms），单跑 3 条全过（2561ms 那条只是慢）——判为并发 flake，与本次改动无关（该文件属于 trade/routes，本次未动）。
- 4 条基线红灯（supabase mock、doc nav、附件策略 15MB/8 类型 ×2）为基线 220e204 既有，本次未修也未改其断言。

## 下一步计划

- 若后续把行程项编辑（增 / 改）做进 UI，需同步补 e2e 覆盖，而不是只靠单测。
