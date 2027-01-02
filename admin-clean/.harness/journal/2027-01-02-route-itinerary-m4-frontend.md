# 2027-01-02 线路行程 M4 前端（封面 + 每日配图 + 压缩）

## 今日完成

- `src/lib/image-compress.ts`：canvas 压缩（长边 2048 / WebP 0.82 / 目标 ≤800KB，超了先降质量再降边长），附纯逻辑与依赖注入单测。
- `src/views/trade/routes/route-image-upload.ts`：压缩 → create → 直传 → complete 的单一上传入口；批量签名预览地址。
- `route-cover-field.vue`：单张 16:9 裁切预览、选择/更换/移除；换封面先 `setRouteCover(null)` 摘旧再传新。
- `route-day-images.vue`：每天 ≤6 张、前移/后移（持久 sort_order）/删除、上传中与失败态；未保存的天只提示「先保存再传图」。
- 线路行程抽屉接入封面区与每天的配图区；图片/封面操作不调用行程保存，不改 `itinerary_version`。
- i18n：zh-CN / en-US 的 `business-resources.routes.itinerary` 新增 cover*/images* 键。
- e2e：`route-itinerary.e2e.ts` 增加封面与每日配图的桩与 2 条 M4 用例；7/7 通过。
- 单测/组件测试 9 例通过；vue-tsc 0 错；改动文件 eslint 0 告警。补提交 M3 第四轮复核遗留的 diff-key 对抗测试与 journal。

## 关键决策

- 封面替换顺序由策略固定（maxPerEntity=1）决定：先摘旧再传新，不产生第二张。
- 每日配图排序交完整有序 id 列表给后端，部分列表会被 RPC 拒。
- 压缩在浏览器侧完成，`byteSize`/`contentType` 用压缩后的真实值，服务端 HEAD 对账才能通过。

## 遇到的问题

- 批量并发跑 10 个 e2e 套件触发 `ERR_INSUFFICIENT_RESOURCES`（环境内存），分批单跑通过。
- `src/lib/supabase.test.ts` 一例因 `.env.local` 配了 Supabase 环境而失败，属既有环境相关基线，与本次改动无关。

## 下一步计划

- M5 分享页消费线路封面与每日配图（图片代理白名单）。
- 如需在抽屉里直接显示列表页封面缩略图，再给 `tourRouteSchema` 增 `coverAttachmentId`。
