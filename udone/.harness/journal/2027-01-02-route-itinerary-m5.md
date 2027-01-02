## 今日完成

- 实施线路行程 M5（对外分享页）后端与公开页：新增 `share-links` 鉴权内模块（列表/创建/撤销）、`public-share` 无鉴权模块（payload 裁剪、图片代理、独立限流桶、noindex/no-store 头）、Worker `/s/*` 独立 `share.html` 入口；新增迁移 `20270103000001_share_links_m5.sql`（读策略放宽含软删宿主 + 订单 own 收敛、订单 cancelled → 404、`verify_share_link` 不计数入口）。
- 契约新增 `packages/contracts/src/share-links.ts` 并注册 5 条 ROUTES；token 对齐现有 43 位小写十六进制实现；同步设计文档说明。
- 补齐测试：share-links 15、public-share 26、迁移静态 6、Worker 分享页 3、契约 3；`wrangler.toml` run_worker_first、`_headers` 与 security/deploy 测试同步。
- 实测：最终 `pnpm -C udone test` 204 文件 / 3359 用例全部通过；`typecheck`/`build`/`schema:check`/`api:coverage`/`contract:coverage`（295/295）/migration-rpc-contract/sql-expression-safety 全绿；schema 已重新生成（142 migrations）。

## 关键决策

- token 不改生成算法，沿用 43 位小写十六进制（约 172 bit 熵），契约 regex `^[0-9a-f]{43}$` 并在设计文档写明。
- 图片代理使用独立 `verify_share_link`，不写 view_count，也不复用 resolve；payload 统一不输出 `note`、内部项与任何客户/销售/成本字段。
- 线路分享永不输出价格；订单分享价格取 `receivable_total`（order options.showPrice 控制）；「联系我们」只取 `company_settings.data` 的 companyName/shortName/contactPhone/address/logoUrl。
- 订单级 `order_itinerary` 图片无逐日挂载，放在 payload 顶层 `images` 相册，逐日 images 为空，不伪造归属；线路分享按 `route_itinerary_day.entity_id = client_key` 挂逐日图。

## 遇到的问题

- Windows 沙箱内 vitest/esbuild 子进程 EPERM、`schema:generate` 写 `.harness` 被拒、eslint 写入受限，均按提示以放宽权限重试后通过；最终验收记录需标注该环境事实。
- `tests/tooling/deploy-config.test.ts` 也断言 `run_worker_first`，与 `security-headers.test.ts` 一并同步后全量测试转绿。
- 本机无 supabase/psql/docker：DB 运行时未实跑，迁移正确性由静态测试与 API mock 覆盖，需如实标注。

## 下一步计划

- 最终重跑 udone 全量测试并提交 M5；真实环境应用迁移 `20270103000001_share_links_m5.sql` 后做一次真库冒烟（resolve/verify 计数节流、软删宿主撤销、订单 cancelled 404）。
