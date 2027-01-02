# 订单详情抽屉头部按钮溢出修复（真链路 E2E）

## 今日完成

- 定位 `e2e-real/golden-path.e2e.ts:81` 点击 `.ant-drawer-close` 超时根因：M5 在订单详情抽屉 `#extra` 增加「分享给客户」按钮后，操作按钮总宽超出抽屉宽度，antd 默认 `.ant-drawer-extra { flex: none }` 不换行，挤瘪 `.ant-drawer-header-title`，extra 覆盖到左侧关闭按钮上（CI artifact 日志显示 `detail-share-button` 拦截指针事件，截图可见标题竖排被按钮压住）。
- 在 `apps/web-antd/src/views/trade/order/order-detail-drawer.vue` 给 Drawer 加 `root-class-name="oms-order-detail-drawer"`，并补全局样式：标题区 `flex: 0 0 auto` 保持原宽，extra `flex: 1 1 0; min-width: 0` 占剩余宽度，内部 Space 宽度 100% 右对齐换行。

## 关键决策

- 只修布局，不放宽 e2e 业务断言，也不改 e2e 点击方式。

## 遇到的问题

- 本地无 supabase/Postgres 栈，无法本地复跑真链路 e2e，只能静态推理 + CI artifact 取证，待推送后由 CI 真链路 job 验证。

## 下一步计划

- 推送后确认「真链路 E2E（本地栈）」变绿。
