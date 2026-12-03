# 发版流水线闭环（2026-12-02）

## 改了什么
- 新增 `.github/workflows/release.yml`：tag 触发 → 版本/提交校验 → 复用 ci.yml 门禁 →
  复用 web-antd-deploy.yml 部署 → 线上 `/release.json` 验版 → gh release create。
- `ci.yml` 加 `workflow_call`；`web-antd-deploy.yml` 去掉 main push 触发，改为 `workflow_call`
  + 手动 dispatch（救火），并在 tag 发布时把 `{component,version,tag,commit,releasedAt}` 写进产物。
- `scripts/release/bump.mjs` / `lib.mjs`：后续提示改成双远端 + 等 CI + 轻量 tag。
- `.release/README.md`：发版操作步骤与回滚说明。

## 为什么这么设计
- 单仓双组件，git tag 全局唯一 ⇒ 裸 `v1.0.0` 无法判断发哪个组件，`lib.mjs` 本来就拒绝；沿用 `udone-v*` / `admin-v*`。
- 门禁只保留一份定义（ci.yml），发版复用，避免「发版绿灯」和「日常绿灯」两套规则漂移。
- 生产部署必须是显式动作：main push 只跑 CI；上线只认 tag。数据库迁移继续手动 dispatch，不进闭环。

## 证据与边界
- 探针：`verify.mjs` 对 `udone-v0.1.0` 通过、对 `udone-v9.9.9` 与裸 `v1.0.0` 拒绝；
  线上验版的 JSON 判定做了通过/版本不符双向测试。
- 门禁：脚本单测 14/14；按 CI 的 LF 口径 prettier 全过；YAML 语法解析全过。
- 未验证：GitHub Actions 上的真实端到端（需要推 tag，属不可逆外部动作，未做）。

## 第二批 C2/C3：订单归属与指派（12-03 00:4x）
- 新迁移 `20261203000001_order_ownership.sql`：orders 加 `sales_owner_id` / `departure_owner_id`
  + `assign_order_owners` RPC（乐观锁 + 角色校验：销售只能给 sales/operator/admin，
  计调只能给 departure/operator/admin，跨组织一律拒，成功写审计）。
- 新迁移 `20261203000002_member_display_names.sql`：只读 SECURITY DEFINER 函数从 profiles 取名。
  不放宽 profiles 的 RLS（它只允许本人读），指派框因此能显示成员姓名而不是 userId 前 8 位。
- 契约加 `assignOrderOwners` 端点与归属字段；前端订单详情加指派弹窗，成员列表按角色过滤。
- 复核中我自己引入又当场修掉的 bug：手动清理模板时把 `</Drawer>` 删了，vue-tsc 重跑发现并恢复。
- 门禁：pgTAP 53 文件全过（新增 `order_ownership.sql` 8 断言）、定向单测 102 条过、
  两侧 typecheck 与 eslint 全过、schema 清单重生成（67 迁移）。

## 🔴 B2 调查中发现：E2E 一直测的不是线上前端
- `playwright.config.ts` 的 webServer 启动 `udone/apps/web`，而 `web-antd-deploy.yml`
  生产部署的是 `admin-clean/apps/web-antd/dist`。两套独立前端，后者才有本轮所有新功能。
- 证据：新写的 E2E 用例里「填满剩余」按钮在页面上不存在；grep 确认按钮只在
  `admin-clean/.../finance-application-form-modal.vue:174` 有，`udone/apps/web/src` 没有。
- 这解释了为什么第一批上线后第一次真点就暴露登录字段与空日期问题：E2E 绿的是另一套 UI。
- 已撤销失败的用例与临时配置，未留下垃圾。B2 需要先决定是统一两套前端、还是给 admin-clean
  单独建一套 E2E；未获决策前不强行在错误前端上堆用例。

## 第三批 D1/D4（12-03 13:2x）
- D4 资源安排项：独立表挂应付行，状态/类型/对接记录；不动金额与 payable_id；Worker 校验跨订单。
- D1 凭证发票：扩展附件实体与表 CHECK，权限按 entityType 在 handler 内分级；
  通用附件面板复用到申请列表与订单详情。
- CI run 47042774585 三 job 全绿（质量门禁 / HTTP 集成 / 前端 E2E）。
