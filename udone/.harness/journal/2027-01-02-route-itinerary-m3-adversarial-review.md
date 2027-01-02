# 2027-01-02 M3+P0 提交 220e204 对抗式复核

## 今日完成

- 复核 220e204（44 files，基线 e107b9c）：P0-1~P0-4 与 M3 落地项逐条对代码、迁移与测试取证，未改 src 业务代码、未提交。
- 回归实跑：udone `test`（182 files / 3113 tests 全绿）、`typecheck`、`build`、`schema:check`（138 迁移）、`api:coverage`、`contract:coverage`（287/287）；admin-clean `typecheck`（vue-tsc 0 错）、eslint 改动文件（0 错）、`test:unit`（127 files / 6 failed）。
- e2e 实跑 9 支（orders-flow / business-flows / dropdown-search-bugs / adversarial 1-4 / route-itinerary / trade-master-data）：76 passed + 1 failed（adversarial2:438 供应商第 2 页 500），单跑该条通过，判定并发 flake。
- 新增对抗测试 3 支并实跑，保留失败输出。

## 关键决策

- 结论「有条件通过」：P0-1/P0-2/P0-4、/routes 只读、两处建单入口 keyword 远程搜索均真实落地；但 `replace_order_itinerary` 缺 dataScope（own 越权同类缺口未修）、前端手工保存会抹掉 items/source_*（模板差异与重置链路断）、diff 对刚导入行程误报 changed，三项需修完再合并。
- SQL 运行时行为（锁行、审批消费、建单带出 N 天）只有迁移文本守卫 + API mock 级验证；本机无 supabase/psql/docker，未跑 pgTAP 与集成测试，结论标注为静态推断。

## 遇到的问题

- Playwright 必须 `PLAYWRIGHT_CHANNEL=chrome` + `--output` 指向项目外，否则 vite watcher 触发整页 reload 造成假失败。
- admin-clean 单测 6 红：2 支为并发超时 flake（单跑通过），4 支为基线既有红灯（契约 15MB/8 类型、doc nav、supabase mock 串场），非 220e204 引入。

## 下一步计划

- 必修：replace_order_itinerary 补 dataScope；前端 load/save 补齐 title/summary/transport/items 与 source 字段；diff 指纹对「description 回退为 title」做归一；前端三处写入口携带 expectedVersion。
- 补测试：改单消费后改行程 409、改行程消费后改单 409、sales 直调 copy/save-as-route 被拦的真实 DB 用例（需本地 supabase 栈）。
