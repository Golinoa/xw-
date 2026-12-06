# 2026-12-07 基础数据 / 系统管理六页：在契约上做行为对齐复刻

## 1. 交付范围

按 lead 分派，负责 `apps/web-antd/src/views/` 下六个目录（regions、statistics、users、roles、
settings/password、docs）与语言包命名空间 `basic-system`。路由已在 `src/router/routes/modules/`
注册完毕，本次不改路由、不改 store、不改 `src/lib/api-client.ts`。

| 文件 | 行数 | 作用 |
| --- | --- | --- |
| `src/views/regions/regions-display.ts` | 120 | 线路按地区聚合成树形表的行 |
| `src/views/regions/index.vue` | 174 | 地区列表页 |
| `src/views/statistics/statistics-display.ts` | 136 | 报表口径（毛利率/单均利润/CSV） |
| `src/views/statistics/index.vue` | 266 | 业绩统计页 |
| `src/views/users/users-display.ts` | 101 | 成员筛选/计数/邮箱校验 |
| `src/views/users/index.vue` | 352 | 用户管理页 |
| `src/views/roles/roles-display.ts` | 144 | 权限矩阵（17 权限 × 5 角色） |
| `src/views/roles/index.vue` | 140 | 角色权限页 |
| `src/views/settings/password/password-display.ts` | 85 | 密码校验与强度 |
| `src/views/settings/password/index.vue` | 111 | 修改密码页 |
| `src/views/docs/docs-display.ts` | 128 | 32 条页面导航 + 枚举/状态词表 |
| `src/views/docs/index.vue` | 181 | 使用帮助页 |
| `src/views/docs/changelog/changelog-display.ts` | 113 | 版本与本次交付清单 |
| `src/views/docs/changelog/index.vue` | 105 | 更新记录页 |

配套 7 个 `*-display.test.ts` 共 116 例（regions 14 / statistics 21 / users 20 / roles 16 /
password 17 / changelog 15 / docs 13）。

## 2. 关键决定

| 决定 | 理由 |
| --- | --- |
| 地区页不做 CRUD，只按 `region` 字段聚合线路 | `@erp/contracts` 没有 regions 端点，`TourRoute.region` 是自由文本。编造 `POST /api/regions` 会在运行期 404，比少一个按钮更糟 |
| 聚合分页拉满再聚合，不逐页聚合 | 树形表要的是全量地区分布；`REGION_PAGE_SIZE=100` + `REGION_MAX_PAGES=20` 封顶，`shouldLoadNextPage()` 单独可测 |
| 无 `region` 的线路归到「未归类」行并置底 | 直接丢弃等于隐藏数据；放在最后一行的 `__unclassified__` 行让缺口可见 |
| 统计页只用 `getTenantReport` 的 overview/finance/byStatus | 契约里没有销售负责人维度和月度趋势端点。销售排行、趋势图、亏损提醒一律不做——样本页有这些块，但它们没有取数来源 |
| 报表日期区间前端先校验再请求 | `reportQuerySchema` 是 `^\d{4}-\d{2}-\d{2}$`；本地 `2026-02-31` 这类日期要通过 `new Date` 回读比对才拦得住 |
| 金额格式化复用 `src/lib/format.ts` | `formatMoney` 已经是 ¥ + 千分位 + 两位小数，页面内另写一套会出现两种显示口径 |
| 成员按 userId 定位，不改成点选 | `PATCH /api/organizations/:id/members/:userId` 就是这个形状；契约如此，界面跟着契约走 |
| 邀请/改角色/停用全部走 authStore | `createInvitation`/`updateMember` 已封装鉴权与 `lastSessionError`，页面自己调 api 会绕开错误归一 |
| 密码页调 `authStore.updatePassword` | 它内部会 `signOut()` 并清会话；页面自己调 `auth.updateUser` 会留下已失效的登录态 |
| 角色页只读 | 契约没有角色 CRUD。做「新建角色」按钮等于做个假按钮 |
| 更新记录页只列本次交付的 7 条路径 | 仓库里没有项目级 CHANGELOG 与发布历史，编造版本号是最容易被推翻的假数据。版本号取 `VITE_APP_VERSION`，未注入时显示「未注入」 |

## 3. 踩到的坑

1. **happy-dom 下 `import.meta.url` 不是 `file:`**：`fileURLToPath` 抛
   `TypeError: The URL must be of scheme file`。docs 测试要真读路由模块与语言包，
   改成按 `process.cwd()` 定位，`existsSync` 不中再退回 `apps/web-antd/` 前缀。
2. **正则抓 `path:` 会把分组容器算成页面**：`/basic` `/system` `/business` `/crm` 只有
   `path` 没有 `component`。改成只匹配带 `component: () => import('#/views/...')` 的记录，
   顺带发现 `/customers/recycle`、`/customers/sources`（`hideInMenu`）是真实页面，已补进导航表。
3. **契约 `permissions` 是字面量元组**：直接 `authorization.permissions.includes(permission)`
   会把形参收窄成 never。先落成 `const granted: readonly Permission[]`，
   `permissionLabelKey` 同理先落成 `readonly string[]`。
4. **`test:unit` 带参数会把全仓测试跑起来**：调试单个文件要用
   `corepack pnpm exec vitest run --dom <路径>`。

## 4. 验证

| 门禁 | 命令 | 结果 |
| --- | --- | --- |
| 单测（全包） | `corepack pnpm --filter @vben/web-antd run test:unit` | 26 文件 323 例全绿（本批交付前为 24 文件 302 例） |
| 类型检查 | `corepack pnpm run typecheck`（包内） | 我的六个目录 0 错误；剩余错误全在他人目录（`src/views/finance/receipts/index.vue`、`src/views/orders/create/index.vue`、`src/router/routes/modules/business.ts` 与 `crm.ts` 指向尚未落盘的视图） |
| 语言包 | 中英 199 键逐键同形 | 页面静态引用键全命中，零缺键零单边键 |

## 5. 边界与缺口

- **regions**：没有地区端点 → 无法新增/改名/删除/设排序；「关联订单数」「订单金额」两列没有
  数据源（`TourRoute` 不带订单聚合），页面上不出现。
- **statistics**：销售负责人排行、月度/年度趋势、线路 TOP10、亏损提醒均无契约端点。
- **users**：`organizationMemberSchema` 只有 `displayName`/`userId`/`role`/`status`，
  没有 email、没有 createdAt → 用户页显示不了邮箱与加入时间，成员名缺失时用 userId 前 8 位。
- **roles**：契约无角色 CRUD、无自定义角色、无权限项 60 项的粒度（实际 17 项），
  目标站的 60/32/41 三个数字在本项目对应 17/11(operator)/8(finance)。
- **docs**：页面导航表由 `docs-display.ts` 手写，靠测试与路由模块交叉校验，路由改了测试会红。
