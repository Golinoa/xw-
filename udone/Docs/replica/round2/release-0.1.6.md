# 生产发布对齐验证（udone v0.1.6 · 2026-12-08）

## 目标（User m00865 / m00882）
线上站点与目标站 1:1 对齐；远程仓库发布版本自动部署，走 GitHub 发版流水线而非本地 wrangler deploy。

## 根因
0.1.5 的 release run 47981253882 失败在复用门禁的 `gates.integration / HTTP 集成（PostgREST）`（29s，exit 1）。
失败步骤「准备 PostgREST 静态二进制」用 `https://api.github.com/repos/PostgREST/postgrest/releases/latest` 拿最新资产直链；
本机与 runner 出口 IP 命中 GitHub core API 匿名限流（HTTP 403 · X-RateLimit-Remaining: 0 · limit 60），curl -fsSL 直接失败。

## 修复
`D:/Coding/UdoneOMS/.github/workflows/ci.yml:190` 的 integration job：
- 新增 `env: POSTGREST_VERSION: v16.7`（与上游当前 release 对齐）。
- 资产 URL 由「API 动态解析」改为确定性直链
  `https://github.com/PostgREST/postgrest/releases/download/${POSTGREST_VERSION}/postgrest-${POSTGREST_VERSION}-linux-static-x86-64.tar.xz`，`curl --retry 3`。
- 已实测该直链 HTTP 200 / 4,520,140 字节，tar -xJf 解压得到 postgrest 可执行文件。
- 本地 `pnpm format:check` 与 `git diff --check` 均 exit 0。

## 发版链（全部实锤）
1. `scripts/release/bump.mjs udone patch`：0.1.5 → 0.1.6（manifest 唯一真源）。
2. commit `0a8fc34f6380e8c931b2c1e3d38c4e7c2bdad6b8` — `fix(ci): udone 0.1.6 — 固定 PostgREST v16.7 修复发版 HTTP 集成门禁`（ci.yml + manifest，6+/6-）。
3. `git push github/origin HEAD:main` 均成功。
4. udone-ci run 125（id 47982486626）：`WORKFLOW_RUN_CONCLUSION_SUCCESS`，1m13s。
5. 打 tag `udone-v0.1.6` 并推送 github/origin 成功。
6. release run 47983498161：`Status Success`，9 个成功图标 / 0 个失败；四个 job（版本校验、质量门禁含 HTTP 集成、Build and deploy to Cloudflare、验证线上版本并记录发布）全绿。

## 线上验证（生产域名）
- `GET /release.json` → `version=0.1.6`, `tag=udone-v0.1.6`, `commit=0a8fc34f...`, `releasedAt=2026-12-08T04:06:05.878Z`。
- `GET /` → `<title>飞途旅游订单系统</title>`，keywords `飞途旅游订单系统`，入口 `/jse/index-index-DhLefMXO.js`（HTTP 200）。
- 线上入口 JS 内实证 `app.name="飞途旅游订单系统"`、`copyright.companyName="飞途"`（品牌改动确实进入生产产物，非仅 HTML 标题）。
- 本地构建 `dist/index.html` 同为 `<title>飞途旅游订单系统</title>`、keywords `飞途旅游订单系统`（入口 hash 本地 Dde_EGUQ / 线上 DhLefMXO，CI 独立构建产物 hash 差异，标题与品牌一致）。

## 1:1 对齐内容均在该 tag 中（git ls-tree 0a8fc34 确认）
- 侧边栏：`routes/modules/{dashboard,crm,business,basic,system}.ts` + `zh-CN/shell.json` + `en-US/shell.json` + `preferences.ts`，并有 `e2e/sidebar-order.e2e.ts` 回归（2 passed）。
- 图表：`views/workbench/dashboard-charts.vue` + `udone/apps/api/src/modules/dashboard/routes.ts`(.test.ts)。
- 侧边栏 1:1 证据见 `sidebar-1to1.md`（84 项 Playwright 全绿）。

## 结论
线上已是目标站品牌与布局；第 2 轮全部改动通过 GitHub 自动发版落到生产，release run 全绿。历史遗留的验证差异（第二租户隔离、完整角色矩阵、目标站 500 链等）不在本次发版范围。
