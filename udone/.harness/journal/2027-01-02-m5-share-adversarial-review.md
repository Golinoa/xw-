# 2027-01-02 M5 分享页提交 03a6c9e 对抗式复核

## 今日完成
- 对 03a6c9e（基线 dffa2a2，35 文件）做只读对抗式复核：逐条核对迁移、API、契约、share.html/Worker、前端弹窗与测试。
- 新增对抗测试 `udone/apps/api/src/modules/public-share/m5-adversarial-review.test.ts`（12 用例，全绿），覆盖合同/发票/非白名单附件走图片代理 404、sales 跨范围创建/撤销转发用户 token、payload 深扫、迁移 ACL 与 cancelled 判定。
- 回归：`udone pnpm test` 204 文件 / 3359 用例全绿；typecheck、schema:check、api:coverage、contract:coverage 退出码 0；admin-clean vue-tsc 0；share-link-display 单测 3/3。

## 关键决策
- 阻断项：构建产物 `admin-clean/apps/web-antd/dist/share.html` 被 Vben `inject-app-loading` 插件注入 `#__app-loading__` 全屏 loading 遮罩与 `/_app.config.js` 主题脚本，而 `src/share/main.ts` 不调用卸载逻辑，公开页会被后台 loading 遮罩盖住（需让插件跳过 share.html 或公开入口自行移除遮罩）。

## 遇到的问题
- 沙箱下 vitest/playwright spawn EPERM，需放宽权限重跑。
- Playwright e2e（route-itinerary / orders-flow / business-flows）290 秒限时内未产出结果，已终止，未取得 e2e 结论。
- 无 supabase/psql/docker，DB 行为（cancelled、60 秒节流并发、authenticated 直调 ACL）只能静态取证 + mock 验证。

## 下一步计划
- 修复 share.html 被注入后台 loading 遮罩的问题后重跑构建与公开页 e2e；补一条 share 弹窗/公开页 e2e；在具备 DB 运行时的环境跑 pgTAP 验证并发节流与 authenticated 直调被拒。
