## 今日完成

- 对 `udone/Docs/design/route-itinerary-design.md` 做只读对抗式复核，产出 `udone/Docs/design/route-itinerary-design.review.md`（事实核对 + 7 阻断 / 10 高 / 16 中 / 6 低 + 决策点挑战 + 结论）。
- 未改业务代码、未改设计原文、未提交。

## 关键决策

- 结论：方案不可直接进 M1；先修 7 个阻断项（client_key 与整份覆盖矛盾、附件 complete/delete 权限分支漏改、`replace_order_itinerary` 增参未 DROP 旧重载、`order_modify_requests` 全状态唯一、`order_itinerary_items` 无 RLS、`resolve_share_link` 授权与访问码矛盾、公开图片代理未限定 entity_type）并收缩 M1 范围。

## 遇到的问题

- 设计文档多处引用过期/不实：E2E 目录已存在（admin-clean 37 个 tracked spec）、`orders-replica-parity` 未断言 OrderItinerarySection、DB CHECK 最新在 `20261216100005`（8 种实体含 company_logo）、`udone/apps/web` 已不存在。
- 与当前 WIP item 14 冲突：order-form-modal 已按 `fetchAllPages` + 本地过滤修复（lookup-options.ts 明确拒绝远程搜索），M3 要改远程搜索 + id/value 需先协调。

## 下一步计划

- 交回协调者；由 owner/PM 按报告修订设计并决定决策点（模板版本历史、建单事务化、分享访问码/限流存储、图片跨层复制、版本号拆分）。
