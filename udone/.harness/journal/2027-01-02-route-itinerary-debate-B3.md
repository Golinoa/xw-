# 2027-01-02 route-itinerary-debate-B3

## 今日完成

- 读完 A 方第三轮收敛 `route-itinerary-debate-A3.md`，逐条核验后写 `route-itinerary-debate-B3.md`（最终确认），未改业务代码、未提交。

## 关键决策

- Q7-a：同意 A3 替代方案（不裸 REVOKE，改为在 copy 函数内加固 dataScope / completed 审批+consume / expectedVersion / write_audit）；机理核实：create_order_with_items 无 DEFINER，INVOKER 下内层 EXECUTE 按调用者校验。
- 基线纠正接受：工作区 lookup-options.ts 已为 LOOKUP_MAX_PAGES=100 + fetchAllPagesDetailed + truncated + 去重 + partial error，diff 实测 +107/-19，14 处调用点均接 lookupTruncated。
- 行号更正不接受：实测 business-flows.e2e.ts 裸返回在 :269（:272-274 是订单详情），routes/index.vue 批量条 :625-653、表头全选 :753-760、行 checkbox :794-801；A3 的对应行号偏移约 +12。
- 结论：双方完全统一，仅剩两条待 owner 拍板（cancelled 分享是否 404；分享联系方式是否只取公司 settings）。

## 遇到的问题

- 行号引用在跨轮次比对中反复偏移，建议后续用函数名/data-testid/锚点文本定位。
- 小遗漏：order-detail-drawer.vue:210 未消费 truncated（影响极小，已写入 WIP 收尾清单）。

## 下一步计划

- 等 owner 对两条遗留问题拍板；实施方按 P0 清单先修 M1 缺陷（routeId 透传、错误映射、copy 加固含加参先 DROP、三处 e2e 夹具）。
