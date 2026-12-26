# 导游两步分类 + 导游管理页

日期：2026-12-18

## 今日完成

**导游两步分类**（提交 `cbc7929`）。客户确认稿 §一（五）表 6 原文：
「导游管理：记录导游信息，填信息时用下拉框**分两步选**：第一步，境内 / 境外；
第二步，地接导游 / 地陪人员 / 领队人员。」

- **迁移 `20261219000015`**：`guides` 加 `scope`（domestic/overseas）与 `role`
  （ground_guide/local_guide/tour_leader）两列，CHECK 锁值域，**可空**。
  `(organization_id, scope, role)` 索引。
- **契约**：`guideScopeSchema` / `guideRoleSchema` + 中文标签 + 两组下拉选项；
  列表、创建、更新、筛选都带。
- **API**：`guides-service` 读写带 `scope`/`role`；列表查询加过滤。
- **前端**：**新建** `GuideListView.vue` 导游管理页（列表 + 两步分类筛选 +
  表单里两个下拉），路由 `/guides` 挂进「供应商管理」分组。
- **测试**：pgTAP 8 条（两个维度可写、值域、可空、按维度筛选、可改）。

## 重要发现

**前端此前完全没有导游页面**，菜单里也没有「导游管理」——后端 guides 模块
（列表 / 创建 / 更新 / 删除 / 报账 / 排期）是完整的，缺的只是前端入口。
查了 `apps/web/src/views` 目录、`router/index.ts`、`nav-config.ts`，三处都没有
任何 guide 痕迹。客户文档明确要求这个子菜单，所以这次一并补上。

**导游的权限是 `guide.read`，不是分组上的 `supplier.read`**——菜单项的
permission 会覆盖分组默认值。不能因为挂在「供应商管理」组下就借用
supplier.read：后端的 guides 模块用的是独立的两套权限。

## 关键决策

- **两列正交而不是一个合并枚举**：属地和职能是两个维度——「境外领队」与
  「境外地接导游」是同一属地不同职能。合成一列要展开成 6 个值，每加一维再乘。
- **两列都可空**：存量导游没有这两项。加 NOT NULL 就得回填一个假的
  「境内/地接导游」——那比空着更糟，那是编造数据。界面显示「—」。
- **第二列叫 `role` 不叫 `type`**：`type` 在这个库里被大量当作「视图/资源类别」
  用（supplier.type / order_type）。导游第二步是**职能**，role 更贴近语义。

## 遇到的问题

- 契约里 `guideSchema` 先用了 `guideScopeSchema`，而后者定义在后面——
  `export const` 没有提升，直接 TypeError。把枚举定义挪到 `guideSchema` 之前。
  中途我还重复插入了一遍枚举措辞，删掉多余的。
- 导游列表与报账列表各有一行 `if (filter.status) params.push(...)` 完全相同，
  `edit` 报「matched 2 times」——必须带上下文选准导游列表那处，
  否则会把 scope/role 越过界加到报账列表上。
- `guides-service.ts` 的文件名是复数，我一开始按 `guide-service.ts` 查不到。

## 下一步计划（推荐）

剩下的客户文档条目：

| 项 | 说明 |
|---|---|
| 附件 15MB / 10 张 | 需要动 storage 与上传链路 |
| 定时提醒（当周出团、已付款/未付款） | 需要一条 cron 或定时查询 |
| 封团后修改的审批流 | 需要动状态机 |
| 发票管理 | 明确不做 |

**推荐先做「附件 15MB / 10 张」**：客户确认稿里已有的规范
（`attachmentPolicy` 已经存在 `DEFAULT_ATTACHMENT_POLICY`），只需要把
上限从现在的值调到 15MB / 10 张，并确认上传链路真的按这个限制走。
比「定时提醒」（要引入新的定时机制）与「审批流」（要动状态机）都小。

## 验证

| 项 | 结果 |
|---|---|
| `pnpm typecheck` | 0 |
| `pnpm test` | 183 files / 3019 tests |
| `pnpm db:local:verify` | 67/67 pgTAP 文件 |
| `pnpm lint` / `format:check` | 通过 |
| `pnpm schema:check` | 121 迁移匹配 |
| 提交 | `cbc7929` |