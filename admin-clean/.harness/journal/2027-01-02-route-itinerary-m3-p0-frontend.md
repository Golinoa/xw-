# 2027-01-02 线路行程 M3 前端与 /routes 只读

## 今日完成

- `order-form-modal.vue` 与 `views/orders/create/index.vue`：线路选择器改 `listRoutes` keyword 远程搜索（防抖 300ms、pageSize 50、自增序号丢弃过期响应），`value=routeId`、`label=名称`，历史 `routeName` 用 `snapshot:<name>` 哨兵钉项；建单提交 UUID → `{routeName, routeId}`、哨兵/自由文本 → `{routeName, routeId: null}`，编辑仅传 routeName；AI 路线匹配/选线路弹窗/快捷加线路/onRouteSaved 同批适配。
- `order-itinerary-section.vue`：新增从模板导入、从模板重置、另存为新线路模板（仅 route.write 可点，sales 置灰提示）、与模板差异对比、模板已更新横幅。
- `/routes` 只读：`PAGE_ACCESS.routes` 改 `[ROUTE_READ]`，`route-access.test.ts` 给 sales/finance 加 `/routes`；`routes/index.vue` 表头/行复选框与批量条按 `canWrite` 门禁；新增 sales 只读 e2e。
- e2e：修 `orders-flow` / `business-flows` 夹具与日期选择器翻月；`dropdown-search-bugs` 线路用例改 keyword 感知桩并断言远程请求/无匹配为空/哨兵回显；adversarial 1–3 线路用例适配远程搜索语义。

## 关键决策

- 远程搜索失败提示用 `shell.common.lookupPartialFailed`；筛选类下拉继续 `fetchAllPagesDetailed` + `option-filter-prop="label"` + truncated/partial 提示与 seq 守卫，不回退 item 14。
- 历史快照钉项在输入关键词时从下拉候选中过滤（`filterOption` 自定义），但保留在 options 中以便关闭搜索后回显名称。

## 遇到的问题

- `:filter-option="false"` 无法隐藏哨兵候选；改为自定义 `filterRouteOption` 后无匹配可为空。
- 既有 adversarial2/3 用例按全量分页语义编写，已改为远程搜索失败/重试与合并提示场景。

## 下一步计划

- M4 图片上传 UI 与 M5 分享页接入时同步相关 e2e 与 `_headers` 守卫。
