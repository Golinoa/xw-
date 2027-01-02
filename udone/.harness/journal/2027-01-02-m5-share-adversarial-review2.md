# 2027-01-02 M5 分享页修复 b909a10 第二轮对抗复核

## 今日完成
- 复核 b909a10 变更集（9 文件，含 e2e 与两份 journal）：插件按 share.html 跳过注入、main.ts 兜底清理、图片代理 showImages=false 404、m5-share e2e 3 用例。
- 自跑 admin-clean 构建：dist/share.html 中 `__app-loading__`=0、`data-app-loading`=0、`_app.config.js`=0，保留 share-loading 与 /jse/index-share；dist/index.html 三项分别为 1/2/1（后台注入未被误伤）。
- 新增对抗测试 `udone/apps/api/src/modules/public-share/m5-adversarial-review2.test.ts`（6 用例全绿）：线路 route_cover 命中归属时 showImages=false 仍 404、options=null 时 order/route 默认放行 302、showImages=true 302、迁移 ACL 仅 service_role 及 cancelled 静态判定。
- 回归：udone `pnpm test` 206 文件 / 3379 用例全绿；typecheck、schema:check、contract:coverage 295/295 通过；api:coverage 脚本正常输出（有既有保留端点清单）；admin-clean vue-tsc 0 错、share-link-display.test.ts 3/3；e2e m5-share 3/3 + route-itinerary 7/7 全部 ok（Runner 在最后用例后挂住未打印汇总，被超时终止）。

## 关键决策
- 发现既有用例缺陷：routes.test.ts 新增 route showImages=false 用例使用 order_itinerary 附件，因归属不匹配本来就会 404，存在假通过；新测试用匹配的 route_cover 证实开关本身生效。
- 插件 dist 为 gitignored 产物（last write 22:08），当前工作区与本次构建均基于源码重编产物；发布流水线需确保 @vben/vite-config 先构建。

## 遇到的问题
- 沙箱下 esbuild/vitest 子进程 spawn EPERM，测试命令需提权运行。
- e2e 采用 cmd 文件重定向仍出现全部用例 ok 后 runner 不退出（Chrome 渠道 browser.close/webServer 收尾挂住），非产品缺陷但影响 CI 自动化收敛。
- 无 supabase/psql/docker：DB 节流/ACL/cancelled 仅静态 + mock 验证。

## 下一步计划
- 建议修正 routes.test.ts route 用例的附件夹具为匹配本线路的 route_cover；补充 e2e 退出收尾方案（独立 webServer 或改用 chromium channel）。
- 在具备 DB 运行时的环境补 pgTAP/HTTP 集成验证。
