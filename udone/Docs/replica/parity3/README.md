# Parity3：完整 1:1 复刻（登录 / 仪表盘，可验证单元 1、2）

## 目标（用户 m01486）

完整 1:1 复刻目标站：UI、后端数据和表单；取代旧口径「视觉可不同」。

## 冻结目标基线

- 登录：D:/Coding/feituOMS/replica/screens/trip-lipseo-public-01/（1440x900，sha256 671cf2b2...），CSS 源 page.html
- 仪表盘：D:/Coding/feituOMS/replica/screens/trip-lipseo-authed-01/（1440x1139，sha256 c163ec0d...），capture.json viewport 1440x900，截图为 fullPage

## 单元 1：登录

- 目标：#f0f2f5 背景、居中 logo、900px 双栏卡片（左 400px 蓝色渐变品牌栏 + 右白表单：欢迎 / 用户名或手机号 / 密码 / 记住我 / 登录按钮）。
- 实现：src/views/_core/authentication/target-login.vue 替换暗色 Vben AuthenticationLogin；core.ts 把 Login 提为顶层路由，绕过 AuthPageLayout。
- 保留语义：aria-label=login、placeholder、authStore.authLogin(values, cb)、router.replace(redirectTarget)、document.title=登录 - 旅行社订单管理系统。
- 资产：public/login/feituoms.png 与 feitu-ico.png 取自目标站（HTTP 200）。
- Ghost 根因：internal/vite-config/.../default-loading.html 注入的 loading div 在 0.8s 淡出期泄露被封锁 .env 的旧品牌；loading 背景改 #f0f2f5、标题色透明；用户名输入框 autofocus + focus-within 图标高亮。
- 像素：mean_abs ~1.73，exact_pct ~80.6%；残余仅焦点环与字体抗锯齿 1-2px。

## 单元 2：仪表盘

- 目标：浅色 Bootstrap 页，左侧栏 7 组 / 25 链接，顶栏 quote + 有效期，4 KPI 卡、审批/收付款卡、趋势 + 状态图、CRM、风险、近期订单。
- 实现：src/layouts/target-shell.vue 替换暗色 Vben 工作台；src/views/workbench/target-dashboard.vue 渲染目标布局与真实数据、Chart.js。core.ts Root -> TargetShell，modules/dashboard.ts -> target-dashboard.vue。
- 真实数据链：getTenantReport / getDashboardOverview / listFinanceApplications / listLeads / listOrders / listAuditEvents / notificationUnreadCount，经 authStore.api.call，受 PERMISSIONS.ORDER_READ / AUDIT_READ 控制。
- 像素：mean_abs 3.3067，exact_pct 88.6132，diff>40 = 48366/1640160（1440x1139）。分区 sidebar 8.10 / navbar 3.20 / content 2.83 / charts 1.93。残余为侧栏字体抗锯齿与 5px 高度。

### 已发现并修复的真实生产缺陷

- 新仪表盘永久显示「仪表盘数据加载失败」。探针显示只有 reports/tenant 与 dashboard/overview 真正发出；finance-applications、leads、orders 在 api-client.ts 的 requestSchema.safeParse 阶段抛 ContractViolationError，请求未发出。
- 根因：三处 pageSize: 1，而 pagination.ts 白名单是 [15,10,20,30,50,100]。生产同样触发永久错误态。
- 修复：target-dashboard.vue 三处 pageSize: 1 -> 15。banner、toast、reload 按钮全部消失；clone 高度 1205 -> 1144，content mean 7.35 -> 2.83，charts mean 3.34 -> 1.93。

### harness 状态对齐（非实现缺陷）

- viewport：目标截图是 viewport 1440x900 的 fullPage；harness 原用 1440x1139 直接截图，已改为 setViewportSize(1440x900) + fullPage:true。
- Chart ready：Chart.js 响应式 resize 约 2s 完成；原 waitForTimeout(900) 过早，改为 waitForFunction 检查两个 canvas 的 Chart.getChart 且 trend.width>300，再等 400ms。
- stub matching：Playwright glob 必须带尾部 ** 才匹配带 query 的请求。
- stub shape：空数据以契约形状回放，parity-dashboard.e2e.ts 保留这些桩作为像素基线。
- CI 可移植性：parity E2E 断言目标 DOM、文案、KPI、侧栏分组、图表就绪与无错误 banner；截图写入 Playwright testInfo.outputPath()，无 Absolute OUT 依赖，根目录 CI 的 1:1 parity E2E 步骤直接执行。

## shell 替换后的回归修复

- notifications：补 aria-label=notifications 和点击打开 NotificationDrawer，并显示未读角标。
- server-error：heading 断言切到 .oms-navbar-user-name；target-dashboard 失败时显示 role=alert 错误态；dedupe 测试从干净状态发 5 个 erp:server-error 事件，断言恰好 1 个 toast。
- 修复后：notifications+server-error 5 passed；parity-login+parity-dashboard 2 passed。

## 产物

- captures/login-{clone.png,clone-dom.json,diff.png,side-by-side.png}
- captures/dashboard-{clone.png,clone-dom.json,diff.png,side-by-side.png}
- 诊断脚本 .wrangler-tmp-clean/diff-login.py 和 pixdash.py（不入仓）
