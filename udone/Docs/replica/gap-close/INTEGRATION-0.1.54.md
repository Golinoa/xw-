# 0.1.54 集成清单（lead 维护）

## 已交付
- order-audit-log：audit_events 索引 + entityId 收窄 + 订单六条写路径落审计 + 抽屉真表格（后 86 / 前 86 例）
- sup-routes-recycle：20261216000001，软删列 + restorable 策略 + 4 个 SECURITY DEFINER 函数；前端真回收站弹窗（后 117 / 前 16）
- local-tour-roster：20261216000006，group_tour_bookings 补 status/source + 名单汇总与改状态函数；报名管理页真名单+分页（后 14 / 前 35）

## 待回
- receipt-refund（20261216000004）
- guides-domain（20261216000007）
- cust-gaps（20261216000008）
- lead-gaps（20261216000009）

## 集成时必办
1) 修 contracts/errors.test.ts：guides 新增 GUIDE_INVALID / GUIDE_NAME_CONFLICT / GUIDE_EXPENSE_STATE_CONFLICT 未同步断言
2) vue-tsc 7 条红：crm/leads/settings(188,18)、finance/applications(1308,70)(1312,71)、applications/trash(262,62)(263,24)(266,63)、contracts/routes.ts(429,3) TS6133
3) 迁移顺序执行：0001 → 0003 → 0004 → 0006 → 0007 → 0008 → 0009（走 apply-db-migrations 的 apply/history/history-apply 三步）
4) 真库验证：供应商恢复撞名 23505 → 409；in_use 分支；报名登记→名单→改 cancelled→汇总变化
5) 订单审计补 assignOwners / upsertArrangement / reconcile 三条路径（本轮 agent 未接）
6) 全量门禁：后端 vitest+typecheck+lint+format+schema:check；前端 vitest+vue-tsc+eslint+build；tracked e2e 100 条
7) 生产 UI 探针逐条点：回收站(供应商/线路/客户purge)、订单日志、退款、报名名单、导游排期/报账、线索设置、公海原负责人
- lead-gaps：20261216000009，lead_settings 表 + get/update_lead_settings（settings.manage 门控 + write_audit + 保存即回读），leads 加 previous_owner_id 并在转公海前落盘；线索设置四控件可真编辑、公海「原负责人」真显示（后 35 / 前 203）
- receipt-refund：20261216000004，finance_applications 扩 kind='refund' + refund_of 复合外键 + create_finance_refund（FOR UPDATE 锁原收款、在途退款占额度）+ 三个额度函数三分支 + notify_application_decision 退款分支；前端 confirmRefund 真提交、删 refundGap；db-schema.md 已重新生成（96 migrations）。后 111 / 前 168 例通过。
  · 集成待办：udone/apps/web 的 finance-application-display.ts 仍按两值 Record 渲染，退款会显示 undefined 标签，必须同步；fund_accounts 余额口径不含 refund，需定口径。
- cust-gaps：20261216000008，purge_customers(uuid[]) 事务内校验订单引用（不过滤 orders.deleted_at）返回 OBJECT_REFERENCED + blockedCustomers；GET /api/customers/export 与 list 共用 buildFilterParameters、EXPORT_MAX_ROWS=5000、手机/邮箱始终打码；前端 CSV 下载 + 双确认彻底删除（后 50 / 前 41）
- 集成新发现：permissions.ts 新增 guide.read/guide.write 后 roles-display.test.ts 硬编码 17 项与分组列表都过期（现 19 项、缺 guide 组），roles 页 i18n 需补 basic-system.roles.groupGuide 与 permission.guide_read/guide_write，否则界面显示原始码
- 已修：udone/apps/web 的 finance-application-display.ts 改 Record<FinanceApplicationRecordKind> 并加 refund:'退款'（租户端退款单不再空标签），@erp/web vue-tsc EXIT=0
