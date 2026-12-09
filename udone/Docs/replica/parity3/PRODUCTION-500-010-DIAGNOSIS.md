# 0.1.10 生产两个 500 的诊断与修复

## 现象

0.1.10 发版后，生产环境 /local-tours（散拼团产品）与 /local-tours/registrations（报名管理）页面顶部出现「服务暂时不可用，请稍后重试」红 toast。用运营账号登录的浏览器实测捕获到两个 500：

- `GET /api/company-settings` → 500 INTERNAL_ERROR
- `GET /api/group-tours` → 500 INTERNAL_ERROR

两页的浅色 OMS 结构与数据表格正常渲染，问题纯粹在后端 500。

## 根因 1：company_settings 缺表级 SELECT

`get_company_settings()` 是 `LANGUAGE sql STABLE` 的默认 SECURITY INVOKER 函数，函数体以调用者身份 `SELECT FROM public.company_settings`。原迁移 20261118000003 只 `GRANT EXECUTE ON FUNCTION` 给 authenticated，没有表级 GRANT。PostgREST 在 RLS 判定之前先做表权限检查，authenticated 直接访问 company_settings 表抛 42501，Worker 映射为 500。写路径 `update_company_settings()` 是 SECURITY DEFINER，所以保存功能正常，只有读取失败。

生产直查证据：

```
POST /rest/v1/rpc/get_company_settings → 403 {"code":"42501","message":"permission denied for table company_settings","hint":"GRANT SELECT ON public.company_settings TO authenticated;"}
```

修复：新增迁移 `20261209000004_company_settings_select_grant.sql`，仅 `GRANT SELECT ON public.company_settings TO authenticated;`。写权限仍只经 SECURITY DEFINER 的 RPC，不会绕过版本校验与审计。

## 根因 2：团期查询读了不存在的列

`apps/api/src/modules/group-tours/routes.ts` 的 `load()` 对 `group_tour_departures` 查询 select 中含 `name,route_summary,price,is_active`。这四列属于 `group_tour_products`，`group_tour_departures` 表并不存在这些列。生产直查完整 select 返回：

```
400 {"code":"42703","message":"column group_tour_departures.name does not exist"}
```

简单 `select=id` 返回 200，表级授权与 RLS 没问题。`load()` 被 GET listGroupTours 以及全部写操作（upsert 产品/团期、createGroupTourBooking）复用，所以整个 group-tours 模块都受影响。

修复：查询改为 PostgREST 关系嵌入 `group_tour_products(name,route_summary,price,is_active)`，`DepartureRow` 类型与映射同步从嵌入对象取 isActive/name/price/routeSummary。生产验证新查询 `200 []`（当前租户没有团期数据，但列解析通过）。

## 门禁

- 权威 vitest：88 files / 1082 tests passed
- vue-tsc --noEmit --skipLibCheck：0
- API tsc --noEmit：0
- prettier --check：0；git diff --check：0
- schema:generate → 80 migrations，schema:check 一致
- udone build 成功

## 发版与生产验证（已完成）

- commit 07d8810「fix(api): repair production company-settings and group-tours 500s」与 0f02fb9「chore(release): bump udone to 0.1.11」，已推 github 与 gitee 的 main + replica/udone-oms。
- CI run 48270120379（0f02fb9）success；tag udone-v0.1.11 推两远端；Release run 48272390752 success。
- 迁移 apply run 48272076467 报同款版本号对齐假失败（DDL 已生效）；history-apply run 48272273144 success、verify run 48272394545 success。
- 生产直查：company_settings 表 200、get_company_settings RPC 200；group_tour_departures 关系嵌入查询 200。
- 生产 release.json = 0.1.11 / udone-v0.1.11 / 0f02fb9 / releasedAt 2026-12-09T09:40:08.523Z。
- 浏览器实测（运营账号）：/local-tours heads=[散拼团产品] bodyBg rgb(245,247,251) omsTables=1 antTables=0 err=0 loadFail=0；/local-tours/registrations heads=[报名管理] 同浅色 omsTables=1 err=0 loadFail=0；BAD_500=[]。红 toast 消失。
