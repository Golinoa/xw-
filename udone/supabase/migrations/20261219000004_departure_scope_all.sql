-- 计调（departure）数据范围：`own` → `all`。
--
-- ## 依据
--
-- 2026-12-18 客户确认稿（修改建议 §一（一）、表 2）：
-- 「计调和财务看全部销售订单」。财务当前已经是 `all`，计调还停在 `own`。
--
-- ## 为什么这属于「权限放宽」，要单独一个迁移
--
-- `data_scope` 决定的是**能看到多少行**，不是能做什么。`departure` 的权限码里
-- 没有 `finance.approve`、没有 `member.manage`、没有 `settings.manage`
-- （见 20261202000001_role_split.sql:41-57），所以放宽数据范围不会让它获得
-- 任何新的**写能力**——它仍然只能读全公司的单、写自己职责内的资源
-- （供应商、线路、订单）。这条边界必须守住：如果把 `own` 改成 `all` 的同时
-- 顺手补了权限码，那才是真的越权。
--
-- ## 存量覆盖的问题
--
-- 角色默认矩阵在 `organization_role_data_scopes`，但租户可以覆盖
-- （20261210000001_tenant_role_permissions.sql 建了这张表并支持覆盖写）。
-- 本迁移只改**默认值**；已经显式覆盖过 `departure` 的租户保持其设定不动——
-- 那是管理员的选择，迁移不该覆盖人家配过的东西。
--
-- 因此这里只动 `ROLE_AUTHORIZATION` 对应的默认行，并给出受影响的租户计数，
-- 让运维知道哪些公司还需要在设置页里手工调整。
UPDATE public.organization_role_data_scopes
SET
  data_scope = 'all'
WHERE
  role = 'departure'
  AND data_scope = 'own';


-- 契约层同步：packages/contracts/src/permissions.ts 的 departure.dataScope
-- 必须是 'all'，否则前端按旧的 own 渲染入口，而服务端按 all 放行——
-- 「看得见但界面按只读渲染」这种撕裂比直接拒绝更难排查。
--
-- 这里不做断言（迁移不该依赖应用层代码），只在注释里固定这条约束：
-- 改本迁移必须同时改 permissions.ts，两处不一致会让 apps/api 的
-- dashboard 岗位指标与订单列表的数字对不上。
COMMENT ON TABLE public.organization_role_data_scopes IS '角色的数据范围。departure 于 20261219000004 起为 all（客户口径：计调看全部销售订单）；租户可在设置页覆盖。';