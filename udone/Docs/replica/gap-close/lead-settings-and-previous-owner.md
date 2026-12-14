# 线索设置落库 + 公海「原负责人」真实记录

范围：CRM 线索域三处「只做了壳」的功能，改成真读写落库。
- 线索设置页（公海设置）从只读展示改成真读写。
- 公海列表「原负责人」列从恒显示「—」改成展示真实历史负责人。
- 回收站/公海里的「缺口」「需要后端补」叙述全部清掉。

## 一、改造前的事实（可复现）

| 位置 | 改造前 | 后果 |
| --- | --- | --- |
| `admin-clean/apps/web-antd/src/views/crm/leads/settings/lead-settings-config.ts` | `poolTimeoutView()` 返回 `{ days: LEAD_RECYCLE_DAYS, editable: false }` | 天数来自前端常量 7，跟服务端无关联 |
| `.../settings/index.vue` | InputNumber `:disabled="!poolTimeout.editable"` 恒真；保存按钮 `disabled`；三处 `Tooltip($t('leadSettings.gapNote'))` + `data-testid="settings-readonly-gap"` | 页面无法保存任何设置，用户看不到任何真实配置 |
| `.../pool/lead-pool-table.ts` | `originalOwner: ''` | 公海「原负责人」恒为「—」，回收链路丢掉是谁的线索 |
| `.../pool/index.vue` | `stale: days > LEAD_RECYCLE_DAYS`（写死 7） | 服务端改了回收天数，前端标红仍按 7 天 |
| `.../trash/index.vue`、`trash/lead-trash-display.ts` | 头注释声明「leads 表没有 deleted_at，契约里也没有删除/恢复端点」，i18n `leadTrash.noSoftDelete` 在页面上挂着 | 页面上留着「缺口」说明 |
| 数据库 | 没有任何线索设置表；`recycle_stale_leads()` 里 `+ interval '7 days'` 写死，且置空 `owner_id` 前不记录原负责人 | 天数不可配；回收后归属信息不可追溯 |

## 二、改法

### 1. 迁移 `udone/supabase/migrations/20261216000009_lead_settings.sql`（新增）

- 建表 `public.lead_settings`：`organization_id` uuid 主键（`REFERENCES organizations ON DELETE CASCADE`）、`assign_limit int NOT NULL DEFAULT 20 CHECK (BETWEEN 0 AND 1000)`、`auto_recycle_days int NOT NULL DEFAULT 7 CHECK (BETWEEN 0 AND 365)`、`recycle_rule text NOT NULL DEFAULT 'auto' CHECK (IN ('auto','manual'))`、`allow_duplicate_phone boolean NOT NULL DEFAULT false`、`updated_at timestamptz NOT NULL DEFAULT pg_catalog.now()`、`updated_by uuid REFERENCES auth.users ON DELETE SET NULL`。开 RLS，`REVOKE ALL FROM public, anon, authenticated`，只给 `service_role` SELECT —— 所有读写都走 SECURITY DEFINER 函数，不让前端直连表。
- `public.leads` 增列 `previous_owner_id uuid REFERENCES auth.users(id) ON DELETE SET NULL` + 索引 `leads_org_previous_owner_idx (organization_id, previous_owner_id)`。
- `public.get_lead_settings() RETURNS jsonb`（STABLE SECURITY DEFINER，`SET search_path = ''`）：要求 `auth.uid()`/`current_organization_id()` 存在（否则 42501）；无行时返回默认 jsonb（20 / 7 / auto / false / null / null）；有行时 `updated_by` 名字取自 `public.list_member_display_names()`。
- `public.update_lead_settings(requested_assign_limit, requested_auto_recycle_days, requested_recycle_rule, requested_allow_duplicate_phone) RETURNS jsonb`：要 `public.has_permission('settings.manage')`；范围/枚举不合法抛 22023（不静默收敛，避免「点了保存但值被偷偷改」）；`INSERT ... ON CONFLICT (organization_id) DO UPDATE`；`write_audit('lead.settings_updated','lead_settings',NULL,...)`；返回 `get_lead_settings()`（保存即回读，服务端自己先保证一致）。
- `public.recycle_stale_leads(requested_now timestamptz DEFAULT pg_catalog.now())` 重写（签名不变）：读本组织的 `lead_settings`，`threshold_days := coalesce(settings.auto_recycle_days, 7)`；`recycle_rule = 'manual'` 时直接返回 0（手动回收不动数据）；UPDATE 里**先把 `previous_owner_id = lead.owner_id` 落盘**再 `owner_id = NULL`，时间阈值改成 `pg_catalog.make_interval(days => threshold_days)`；事件 detail 用 `pg_catalog.format('超过 %s 天未跟进，回到公海', threshold_days)`，去重条件从 `owner_id IS NOT NULL` 换成 `previous_owner_id IS NOT NULL`。
- 三个函数末尾统一 `REVOKE ALL ON FUNCTION ... FROM PUBLIC` 再 `GRANT EXECUTE ... TO authenticated`，与其他迁移一致。
- 全部用普通 `coalesce(...)`，不写 `pg_catalog.coalesce`（`tests/database/sql-expression-safety.test.ts` 会拦）。

### 2. 契约 `udone/packages/contracts/src/crm.ts`

- `leadSchema` 在 `ownerName` 后加 `previousOwnerId`/`previousOwnerName`（`z.string().nullable().optional()`）。
- 新增 `LEAD_RECYCLE_RULES = ['auto','manual']`、`leadRecycleRuleSchema`、`leadSettingsSchema`（`assignLimit` 0..1000、`autoRecycleDays` 0..365、`recycleRule`、`allowDuplicatePhone`、`updatedAt`/`updatedByName` 可空）、`updateLeadSettingsRequestSchema`（同上四字段，不含 `updatedAt`/`updatedByName`）与对应类型。
- `udone/packages/contracts/src/routes.ts`：`getLeadSettings`（`GET /api/leads/settings`，response `leadSettingsSchema`）与 `updateLeadSettings`（`PUT /api/leads/settings`，request+response）**注册在 `getLead`（`GET /api/leads/:leadId`）之前**，否则 `/settings` 会被 `:leadId` 抢走。

### 3. 后端 `udone/apps/api/src/modules/crm`

- 新增 `lead-settings-service.ts`：`LeadSettingsRepository` 接口（`get(organizationId)` / `update(input, organizationId)`）、`leadSettingsRepository(environment, token)` 走 `rpc/get_lead_settings` 与 `rpc/update_lead_settings`、`toSettings()` 把 jsonb（对象或单元素数组）收敛成契约形状，缺字段落 `FALLBACK`（20/7/auto/false）。
- `middleware/auth.ts` 的 `ApiEnvironment.Bindings` 加 `LEAD_SETTINGS_REPOSITORY?: LeadSettingsRepository`（测试注入点）。
- `routes.ts` 注册 `GET`（`requirePermission(PERMISSIONS.ORDER_READ)`）与 `PUT`（`PERMISSIONS.SETTINGS_MANAGE`），仓储解析 `env.LEAD_SETTINGS_REPOSITORY ?? leadSettingsRepository(env, authToken)`。
- `lead-service.ts`：`LEAD_COLUMNS` 加 `previous_owner_id`，`LeadRow` 加字段，`toLead()` 输出 `previousOwnerId`/`previousOwnerName`，`ownerNames()` 的 id 集合改成 `rows.flatMap(row => [row.owner_id, row.previous_owner_id])` —— 一次 RPC 同时解析当前负责人与历史负责人，不多打一次请求。

### 4. 前端 `admin-clean/apps/web-antd/src/views/crm/leads`

- `settings/lead-settings-config.ts`：`leadSettingsForm()`（读入并夹取范围、白名单校验回收规则）、`leadSettingsPayload()`（只发四字段、提交前再夹一次）、`sameLeadSettings()`（回读比对口径）、`recycleRuleRows()`、`LEAD_SETTINGS_LIMITS`/`LEAD_SETTINGS_DEFAULTS`（与迁移 CHECK 区间一致）。
- `settings/index.vue`：`load()` → `api.call('getLeadSettings')`；`save()` → `api.call('updateLeadSettings', { body: leadSettingsPayload(form) })` **再调一次 `getLeadSettings` 回读**，不一致就 `message.warning($t('leadSettings.readBackMismatch'))` 不报成功；一致才 `saved`。有 `dirty` 判定与 `resetForm`，四控件 `settings-auto-recycle-days`/`settings-recycle-rule`/`settings-assign-limit`/`settings-allow-duplicate-phone` 都是可编辑真控件；阶段卡只展示阶段（服务端枚举，不可增删，明确用锁图标表达而不是放个假按钮）。
- `pool/lead-pool-table.ts`：`originalOwner` → `previousOwner`（取 `previousOwnerName`，不拿 `ownerName` 顶替），阈值参数化（`RecycleThreshold = null | number`，`null` 表示手动回收永不标红）。
- `pool/index.vue`：挂载时 `getLeadSettings` 拿到真实 `autoRecycleDays`/`recycleRule` 再算 `stale`；「原负责人」列渲染 `row.previousOwner`；新增 `data-testid="pool-recycle-note"` 提示行，文案带实际天数。设置读失败只退回默认 7 天/auto（只影响标红，不该让整页不可用）。
- `trash/index.vue`、`trash/lead-trash-display.ts`：只改注释（说明「放弃 = stage lost，恢复 = followUpLead 推回 contacting，服务端记 stage_changed」），逻辑没动。
- i18n zh-CN/en-US 同步：`leadSettings` 删 `gapNote`/`addStage`，新增 18 个键（含 `readBackMismatch`/`saved`/`saveFailed`/`saveNoPermission`/`dirtyHint`/`updatedBy` 等）；`leadPool` 加 `recycleNote`（带 `{days}`）/`recycleManualNote`；`leadTrash` 删 `noSoftDelete`，`colDeletedAt` 改成「放弃时间」语义。

## 三、测试

先红后绿，真实执行，没有桩成功。

- `udone/apps/api/src/modules/crm/lead-settings.test.ts`（6 用例，新增）：GET 回读仓储值；`/api/leads/settings` 不被 `:leadId` 抢；无 `order.read` → 403；PUT 四字段原样进仓储且回读一致；只有 `order.read`+`order.write` 无 `settings.manage` → 403 且 `update` 未调用；`assignLimit: -1` / `autoRecycleDays: 999` → 400 且 `update` 未调用。
- `udone/apps/api/src/modules/crm/lead-settings-service.test.ts`（3 用例，新增）：jsonb → 契约收敛；`null` → `FALLBACK`；请求体键名为 `requested_*`。
- `udone/apps/api/src/modules/crm/member-names.test.ts`（追加 1 用例）：`owner_id` 为空但 `previous_owner_id` 有值时，`previousOwnerName` 解析出名字、`ownerName` 保持 `null`。
- `.../settings/lead-settings-config.test.ts`（重写，11 用例）：默认值、原值进表单、越界夹取、只提交四字段、小数/越界提交前收敛、一致性判定、回收规则选项、阶段行的顺序/颜色/终态标记。
- `.../pool/lead-pool-table.test.ts`（重写，10 用例）：十一列字段、`previousOwner` 取 `previousOwnerName`、`ownerName` 不冒充、`null`/空白 → `''`、阈值 7/30/0/null 四档 `stale`、`toPoolTableRows` 只留公海行且透传阈值。
- `.../crm-subpages.parity.test.ts`（重写）：公海 11 列表头逐列 + `row.previousOwner` + `getLeadSettings` + `pool-recycle-note`；回收站 12 列表头 + 断言页面**不再出现** `noSoftDelete`/`deleted_at`；设置页断言 `leadSettingsForm(`/`leadSettingsPayload(`/`sameLeadSettings(`/`getLeadSettings`/`updateLeadSettings`/`readBackMismatch`/`settings-save`/四控件/`PERMISSIONS.SETTINGS_MANAGE`，且**不含** `gapNote`/`settings-readonly-gap`/`addStage`/`getCompanySettings`。

## 四、实测结果

```
# udone（只跑改动相关 + 迁移守卫）
npx vitest run apps/api/src/modules/crm tests/tooling/migration-rpc-contract.test.ts tests/database/sql-expression-safety.test.ts
→ 5 files / 31 tests passed

# admin-clean/apps/web-antd
npx vitest run --dom src/views/crm/leads
→ 12 files / 203 tests passed（含本次重写的 3 个文件）
```

`migration-rpc-contract.test.ts` 校验 `rpc/update_lead_settings` 的 body 键与迁移形参逐一对齐（`requested_*` 四个，无多余键、无缺键）；`sql-expression-safety.test.ts` 校验迁移里没有 `pg_catalog.coalesce` 之类限定写法。

## 五、仓库里与本改动无关的两处既有红灯（交给对应负责人）

在 `udone` 跑全量 `npx vitest run` 有 2 个失败，都不是本次改动引入：

1. `packages/contracts/src/errors.test.ts`：`ERROR_CODES` 多出 `GUIDE_EXPENSE_STATE_CONFLICT`/`GUIDE_INVALID`/`GUIDE_NAME_CONFLICT`（导游模块加的码没同步改这条断言）。
2. `tests/tooling/harness-config.test.ts` → `generate-db-schema.mjs --check` 报 `.harness/docs/generated/db-schema.md` 过期。该清单里连 `20261216000007_guides.sql` 的 `guides` 表都没有，属于本次之前的迁移就没重新生成；本次新增的 `lead_settings` 会让它继续过期。修法是 `pnpm schema:generate` 后提交生成物，但该文件是多条迁移共同产物、且此刻有其他并行改动在跑，未擅自覆盖。

前端字典门禁 `src/locales/langs.test.ts` 此刻也跑不成，原因同样不在本模块：`en-US/business-resources.json` 是坏 JSON（`node` 解析报 `Expected ',' or '}' after property value`，两次运行报的行号还不同——534 / 476，说明正被并行改动实时写入）；另外 `views/local-tours/registrations/index.vue` 引用了 20 个 `business-orders.registrations.*` 键但字典里没有（本地团报名模块在建）。本次只动了 `leadSettings`/`leadPool`/`leadTrash` 六份文件，逐个 `JSON.parse` 全通过，键集合中英一一对应、无空值、`{days}` 占位符两边一致。

## 六、附加核查（类型与静态检查）

- `npx vue-tsc --noEmit -p tsconfig.json`（`admin-clean/apps/web-antd`）：本次改动引入的唯一一处报错已修 —— `settings/index.vue` 里 `Select` 的 `@change` 回调原签名是 `(value: LeadRecycleRule) => void`，ant-design-vue 传的是 `SelectValue`（含 `undefined`），改成 `(value: unknown)` + `value === 'manual' ? 'manual' : 'auto'` 白名单收敛，顺带删掉不再使用的 `LeadRecycleRule` 类型导入。复跑后 CRM 线索相关文件零报错。
- 复跑后剩下的 vue-tsc 报错都不在本模块：`src/views/customer/list/customer-export.test.ts`、`src/views/customer/recycle/purge-display.test.ts`（引用还没落盘的 `./customer-export`、`./purge-display`）、`src/views/finance/applications/{index,trash}.vue`（`refund` 未进 `Record<'receipt'|'payment'>`）、`udone/packages/contracts/src/routes.ts:429`（`guideExpenseDecisionParamsSchema` 声明未使用）。这些都是并行在建模块的半成品。
- `npx oxlint src/views/crm/leads` 用默认预设报 36 条（多为 `eslint(prefer-template)`），命中位置全在本轮之前就存在的代码（`list/index.vue:187-188/368`、`trash/index.vue:64`、`lead-display.ts:113`、`index.vue` 多处、`crm-dashboard.parity.test.ts` 多处），本模块基线如此；仓库真正的门禁是根目录 `lint: vsh lint`，不按目录直调 oxlint，因此未按这个默认预设去改存量代码（会扩大改动面到未分配文件）。

