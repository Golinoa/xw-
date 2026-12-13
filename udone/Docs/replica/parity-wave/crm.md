# CRM 线索组 · 1:1 复刻对照（parity-wave）

被复刻对象：有单 ERP 的 CRM 五页（`/leads`、`/leads/list`、`/leads/pool`、`/leads/trash`、`/leads/settings`）。
复刻实现：`admin-clean/apps/web-antd/src/views/crm/leads/**`（Vben Admin 5 + ant-design-vue + 真实后端 RPC）。
证据来源：`udone/Docs/research/evidence/pages/` 下的 `leads.json`、`leads_pool.json`、`leads_trash.json`、`leads_settings.json`（字段 url/title/heading/text/forms/tables/buttons/modals/nav/pills）。

通用验收口径（五页都适用）：

1. 内容区第一块是同一行 CRM 导航（仪表盘 / 线索列表 / 公海 / 回收站 / 设置），第二块是 `h1.crm-title` 标题 + 副标题；实现抽成共用组件 `src/views/crm/leads/crm-page-header.vue`，五页引用同一份，避免五处手抄漂移。
2. 所有按钮/链接必须真的可用：要么走真实路由（`vue-router` push），要么调真实 RPC（`authStore.api.call('<rpc>')`），没有 `alert()`、没有空 `@click`。
3. 所有筛选真的进查询参数（`listLeads` body 的 `stage`/`inPool`/`page`/`pageSize`）。
4. 表头文字与顺序逐列对齐目标站，行数据来自真实字段，缺字段不臆造（显示 `—` 并列缺口）。
5. 四种状态齐：空态、加载中、错误（带重试）、分页；有数据的行态与目标站一致。
6. 文案与品牌名对齐：品牌统一「有单」，页面标题走 `shell.menu.*`，列名走 `leads`/`leadPool`/`leadTrash`/`leadSettings` 词条。
7. 权限门控跟着后端权限走（`authorizationForRole` + `PERMISSIONS.ORDER_READ/ORDER_WRITE/ORGANIZATION_READ`），不是前端硬编码角色名。

---

## 1. /leads 仪表盘

证据：`evidence/pages/leads.json`。

| 目标站有 | 本地实现 | 点击验证 |
| --- | --- | --- |
| 一行 5 个 CRM 导航 + `crm-title` + 日期·成交副标题 | `index.vue` 内联导航（5 个 `class="crm-nav-btn"`）+ `h1.crm-title` | 打开 /leads，逐个点五项导航，URL 分别变成 /leads、/leads/list、/leads/pool、/leads/trash、/leads/settings，当前项高亮为蓝色实心 |
| KPI 四卡：预计成交金额 / 快速跟进 / 已逾期跟进 / 本月成交率（金额 ¥0、比例 0% 也照写） | `dashboardKpis({amount, funnel, leads, now, today})` + `kpiText`（ratio 为 null 显示 0%，money 为 0 显示 ¥0） | 空库时四卡显示 ¥0 / 0 / 0 / 0%；有线索后数字与「线索列表」筛选计数一致 |
| 客户趋势（月度新建） | 面板 + `monthLeads` 聚合改为 `funnel`/`leads` 驱动的真实统计 | 新建一条线索后刷新，当月柱状/计数 +1 |
| 销售漏斗（阶段分布，含已成单/已放弃 + 比例） | `funnelRows` + `formatRatio`，面板名「销售漏斗」 | 把一条线索推到 won/lost，漏斗对应阶段数与占比同步变化 |
| CRM 任务中心 | 真实 API 聚合（今日/逾期/未分配） | 点任务卡进入对应页或筛选结果 |
| AI 工作建议 | `lead-dashboard-display` 的风险规则（`riskLabelKey`） | 有逾期线索时出现「超时」建议条 |
| 今日待跟进客户表（8 列 + 操作，右上「查看全部」，空态 🎉 暂无待跟进客户） | `todayFollowLeads` + `budgetFilled` + `maskPhone`；`data-testid="crm-today-follow-table"`、`crm-today-view-all`、`crm-today-follow` | 点「查看全部」跳 /leads/list；点某行操作跳 /leads/list 并带上该线索 |
| 团队排行榜（前 5，成交/跟进/转化率，空态「暂无排行数据」） | `rankingEntries(leads).slice(0,5)`，`data-testid="crm-ranking"` | 两次跟进不同负责人，排行榜顺序与次数随之变化 |

## 2. /leads/list 线索列表

证据：**缺失**——`evidence/pages/` 下没有 `leads_list.json`（只有 `leads.json` 仪表盘、`leads_pool.json`、`leads_trash.json`、`leads_settings.json`）。因此本页只做到「顶部结构 1:1 + 原有真实功能不动」，列级对照列为缺口。

| 目标站有 | 本地实现 | 点击验证 |
| --- | --- | --- |
| 一行 5 个 CRM 导航 + `crm-title` 标题 + 描述 | 换成共用 `CrmPageHeader`（`subtitle=$t('leads.description')`） | 打开 /leads/list，五项导航都在、当前项高亮「线索列表」 |
| 线索表（筛选：阶段 / 是否公海 / 分页） | 原有 `filters{stage, inPool, page, pageSize}` 进 `listLeads` body | 选阶段后看 network 的 listLeads body 带上 stage；翻页带 page |
| 新建 / 跟进 / 分配 / 转客户 / 转订单 | `followUpLead`、`claimLead`、`convertLead` 等真实 RPC + 二次确认 | 逐个点开弹窗提交，成功后列表刷新 |

## 3. /leads/pool 公海

证据：`evidence/pages/leads_pool.json`（表头 11 列：姓名 手机 目的地 出发城市 出行日期 预算 阶段 来源 原负责人 创建时间 操作）。

| 目标站有 | 本地实现 | 点击验证 |
| --- | --- | --- |
| 表头 11 列、顺序一致 | `pool/lead-pool-table.ts` 的 `toPoolTableRows` + 模板逐列 `$t('leadPool.colXxx')`；`data-testid="crm-pool-table"` | 打开 /leads/pool 数表头：11 列且顺序如证据 |
| 空态「公海暂无线索」 | `colspan="11"` + `leadPool.emptyNow` | 清空负责人到没有公海线索时，表格中间显示该文案 |
| 认领按钮（真实、带版本号二次确认） | `claimLead{leadId, version}` + `Popconfirm` | 点「认领」→ 确认 → 该行消失（回到我的线索），提示「已认领该线索」 |
| 加载 / 错误 + 重试 / 分页 | `Spin` 由 `loading` 驱动、`data-testid="pool-error"` + 重试按钮、`Pagination` 走 `page/pageSize` | 断网后刷新出现错误条与「重试」；点重试恢复 |
| 目标站没有排序下拉 | 删掉旧 `Select`（`sortIdle/sortCreated`） | 页面上不再出现排序下拉框 |

## 4. /leads/trash 回收站

证据：`evidence/pages/leads_trash.json`（表头 12 列：编号 姓名 手机 目的地 出发城市 出行日期 预算 阶段 来源 负责人 删除时间 操作）。

| 目标站有 | 本地实现 | 点击验证 |
| --- | --- | --- |
| 表头 12 列、顺序一致 | `trash/lead-trash-table.ts` 的 `toTrashTableRows`；`data-testid="crm-trash-table"` | 打开 /leads/trash 数表头：12 列且顺序如证据 |
| 编号列（#XXXXXXXX） | `trashNumber(id)`：uuid 去连字符取前 8 位大写 | 任意行编号可见、与线索 id 前 8 位一致 |
| 删除时间列 | `deletedAt = lastFollowUpAt ?? createdAt`（leads 表无 deleted_at，放弃=stage lost 时写 last_follow_up_at） | 把一条线索改成 lost，再看回收站该行时间=那次跟进时间 |
| 空态「回收站为空」 | `colspan="12"` + `leadTrash.emptyNow` | 没有 lost 线索时显示该文案 |
| 恢复操作 | `followUpLead{detail, leadId, stage:'contacting'}` + `Popconfirm`，文案说明会写一条 stage_changed | 点「恢复」→ 确认 → 行消失，线索回到「需求沟通」 |
| 目标站没有的说明条 | 删掉旧的两条 `alert`（noSoftDelete / restoreHint），口径写进本文件与代码注释 | 页面顶部不再有黄色/蓝色说明块 |

## 5. /leads/settings 设置

证据：`evidence/pages/leads_settings.json`（公海设置：超时天数；阶段管理：阶段列表 + 添加阶段 + 保存设置）。

| 目标站有 | 本地实现 | 点击验证 |
| --- | --- | --- |
| 区块 1「公海设置」：超时天数 + 说明「超过此天数未跟进，线索自动进入公海」 | `poolTimeoutView()` 取服务端常量 `LEAD_RECYCLE_DAYS`，`data-testid="crm-settings-pool"` | 打开 /leads/settings，天数显示后端真实回收阈值；说明文案一致 |
| 区块 2「阶段管理」：按顺序的阶段清单、颜色点、赢单/输单标记、删除、添加阶段 | `stageConfigRows()`（6 阶段，含 labelKey/color/isWon/isLost/index），`data-testid="crm-settings-stages"` 与 `crm-settings-stage-<stage>` | 数阶段顺序：需求沟通→…→已成单→已放弃；赢单/输单标记只在两个终态出现 |
| 保存设置 | 按钮按目标站位置渲染，因后端无端点而 `disabled`，旁边写明缺口（`data-testid="settings-readonly-gap"`） | 鼠标悬停显示缺口说明，按钮不可点；页面底部文字说明为什么只读 |
| 整页不是公司设置转储 | 删掉旧的 CompanySettings 只读转储（公司名/审批/附件/供应商类型/收款方式/业务字典）与 `getCompanySettings` 调用 | 页面只剩上面两块 CRM 设置，没有公司信息卡片 |

---

## 缺口（真实后端契约不足，不臆造字段）

| 页面 | 缺什么 | 现在怎么显示 | 证据来源 |
| --- | --- | --- | --- |
| /leads/pool | 线索「原负责人」字段：契约 `leadSchema` 只有单个 `owner_id`，回公海时被清空，历史负责人无留痕 | 该列恒显示 `—` | `evidence/pages/leads_pool.json` 表头含「原负责人」；`@erp/contracts` leadSchema |
| /leads/trash | `deleted_at` 与真实删除/恢复端点：leads 表无该列，服务端无 delete/restore RPC | 「删除时间」用 `last_follow_up_at ?? created_at`；「恢复」= `followUpLead` 推回 contacting | `evidence/pages/leads_trash.json`；契约无 deleteLead/restoreLead |
| /leads/trash | 业务单号：线索没有单号字段 | 编号用 id 前 8 位大写（`#3F2A91C4`），仍可回溯原记录 | `evidence/pages/leads_trash.json` 表头「编号」 |
| /leads/settings | `updateLeadSettings` / `createLeadStage` / `deleteLeadStage` 端点：没有 | 输入框与按钮按目标站布局摆好但禁用，页面写明缺口 | `evidence/pages/leads_settings.json` 的表单/按钮；契约无对应 RPC |
| /leads/list | 目标站该页证据缺失（`evidence/pages/` 无 `leads_list.json`），列级 1:1 无法对照 | 顶部结构已对齐，表体沿用既有真实列 | `udone/Docs/research/evidence/pages/` 目录清单 |

## 自测

```
cd admin-clean/apps/web-antd
corepack pnpm exec vitest run src/views/crm/leads --reporter=dot
# Test Files  12 passed (12)
# Tests       187 passed (187)

corepack pnpm exec vue-tsc --noEmit -p tsconfig.json | grep -i 'crm/leads'
# 无输出（线索目录零类型错误）

corepack pnpm exec eslint src/views/crm/leads/{crm-page-header.vue,pool/index.vue,trash/index.vue,settings/index.vue,list/index.vue}
# 退出码 0
```

静态对齐用例：`src/views/crm/leads/crm-dashboard.parity.test.ts`（仪表盘八区块）、`crm-header.parity.test.ts`（导航五项）、`crm-subpages.parity.test.ts`（四张子页页头/表头/空态/真实 RPC/设置页只读缺口）。

已知工具链问题（非本次改动引入）：`*.test.ts` 位于 `src/` 下时 eslint 用 `tsconfig.node.json` 解析并报 `does not include this file`——既有 `crm-header.parity.test.ts` 同样复现，需仓库层把测试文件纳入 tsconfig。
