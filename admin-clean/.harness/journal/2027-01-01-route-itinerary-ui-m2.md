# 线路行程编辑 UI（M2）

## 今日完成

- 新增 `src/views/trade/routes/route-itinerary-editor.ts`：行程草稿纯逻辑（天/项重排、⊑↓、复制某天、删中间天重编号、保存前校验、草稿 → PUT 请求体）。`dayIndex` / `sortOrder` 不进本地草稿，一律由数组下标派生，所以保存后 `day_index` 天然连续无空洞。
- 新增 `route-itinerary-editor.test.ts`（12 个用例）与 `route-itinerary-drawer.test.ts`（3 个用例，只读/可写两种形态）。
- 新增 `route-itinerary-drawer.vue`：按天分组编辑（新增/删除/复制/原生 draggable 拖拽/⊑↓/天内项增删改排序），保存走 `PUT /api/routes/:routeId/itinerary` 并携带 `expectedVersion`；409 单独提示「他人已修改，请刷新」，不自动覆盖本地草稿。
- `routes/index.vue` 操作列加「行程」入口：入口用 `v-if="canRead"` 单独渲染，不放进 `v-if="canWrite"` 块；无写权限时抽屉只读。
- 「从其他线路导入」用 `listRoutes` 的 keyword 服务端搜索（pageSize=20），不拉全量线路；导入后逐天换 `clientKey` 再追加。
- i18n：`business-resources.json` 的 `routes.itinerary` 子键 zh-CN / en-US 同键补齐（68 个键）。
- 新增 `e2e/route-itinerary.e2e.ts`（4 个用例）；`routes.parity.test.ts` 加一条「入口不在 canWrite 块里」的结构断言（未新增表头列）。
- 验证：相关单测 47/47；`vue-tsc --noEmit` 零错；eslint（routes 目录 + 新 e2e）零告警；e2e `route-itinerary` 4/4、`trade-master-data` 4/4 全绿。

## 关键决策

1. **拖拽不引库**：用原生 `draggable` + `dragstart/dragenter/dragover/drop/dragend`；e2e 用显式事件序列驱动（`dispatchEvent` + `DataTransfer`），因为 Playwright 的 `dragTo` 走鼠标合成，Chromium 不保证为 `draggable` 元素补出 `dragstart`。
2. **导入走客户端拼接**：M1 只落了 GET/PUT itinerary，`copy-from` 后端端点并未落地（契约 `ROUTES` 里没有），所以导入 = `listRoutes` 关键字搜索 + 读目标线路行程 + 换 `clientKey` 追加 + 一次 PUT。没有凭空调用不存在的接口。
3. **只读入口的 e2e 改用组件测试**：`router/route-access.ts` 的 `PAGE_ACCESS.routes = [route.write]`（已被 `route-access.test.ts` 钉住），销售/财务根本进不了 `/routes`。抽屉的只读形态因此用 `@vue/test-utils` 挂载组件验证，没有为了测试放宽页面访问矩阵。
4. **复制某天换 `clientKey`**：`clientKey` 是模板每日图片的挂载键，复制/导入若沿用源键会让两条线路共用同一批图片。

## 遇到的问题

- 全量单测有 4 个失败，均与 M2 无关：`settings-form.test.ts` / `lead-settings-display.test.ts` 是 M1 把附件上限改成 15MB、白名单加宽后未同步的旧断言；`docs-display.test.ts` 漏了 `/product-categories` 等 3 个路由的导航条目；`lib/supabase.test.ts` 依赖环境变量（本机 `.env.local` 配了 Supabase 就会建出客户端）。本次未动这几个文件。
- 本机 `admin-clean` 的 `@playwright/test`（1.64.1）与 `playwright`（1.60.0）版本错配，根 `node_modules/@playwright/test/cli.js` 会报「test() was called here」；改用 `apps/web-antd/node_modules/@playwright/test/cli.js` + `PLAYWRIGHT_CHANNEL=chrome` 可正常跑。
- 另一个 worker 的 e2e 产物（`review-artifacts*/`）写在 vite 监听目录内，会触发整页 reload 干扰并发跑测；本次用独立端口（`E2E_PORT=5399`）+ 把 Playwright 输出目录挪到 `apps/web-antd` 之外规避。

## 下一步计划

- M3：订单侧从模板带出/重置/另存/差异对比；若确认要「销售能只读看线路行程」，需重新评估 `PAGE_ACCESS.routes` 并同步 `route-access.test.ts`（本次未改）。
- M4：封面/每日配图上传，`route_cover` / `route_itinerary_day` 的真实挂图加入抽屉；目前 `clientKey` 往返稳定已就位。
