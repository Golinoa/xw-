# 生产环境初始管理员账号

日期：2026-12-01 00:5x
触发：用户「创建初始的管理员账户」，并同意的另一件事是把每 2 小时的自动化巡检暂停。

## 1. 做了什么

生产 Supabase（`uxshseqgleiqyopnmomt`）里建了第一个真实账号，并让它成为组织管理员：

| 对象 | 值 |
| --- | --- |
| auth 用户 | `admin@udone.app`（邮箱已验证，id `c06c380e-…`） |
| 组织 | `云策教务`（`7c448f21-b953-4060-9f56-a7b6bceeffb0`） |
| 成员关系 | role=`admin`、status=`active` |
| 显示名 | `profiles.display_name` = 系统管理员 |

## 2. 为什么不用「注册后再建组织」的正规链路

`POST /api/organizations` 的设计是「已登录用户创建自己的组织」，但 `requireAuth` 里的
`verify()` 要先调 `get_current_auth_context` 拿成员关系，**没有成员关系就返回 null → 401**。
也就是说：没有组织就没有成员，没有成员就建不了组织 —— 首租户天然是鸡生蛋问题。

所以第一步走 `auth/v1/admin/users`（service_role，等价于控制台里手动建用户），
第二步按 `create_organization_with_owner` 函数体里那两条 INSERT 写库
（organizations + organization_members）。**没有改任何代码**，也没有绕过 RLS 之外的业务规则：
RPC 与这两条 INSERT 写的是同一份数据。

## 3. 验证证据（端到端，不是「建完就算」）

1. 密码登录：`POST /auth/v1/token?grant_type=password` → 200，拿到 access_token。
2. `GET /api/me`（生产 Worker）→
   `{"userId":"c06c…","memberships":[{"organizationId":"7c44…","organizationName":"云策教务","role":"admin"}]}`
3. `GET /api/customers`（带 `X-Organization-ID`）→ `{"items":[],"total":0,...}` 200
   ⇒ 权限校验（admin 的 `customer.read`）通过，RLS 也放行。

## 4. 没做 / 留个记号

- **没有建运营后台（`/ops/`）账号**：那是另一套身份体系（`ops.operators` + `ops.roles` +
  `ops.permissions`），三张表都没有种子数据，权限目录要先落一份。需要的话另做。
- **生产 auth 里还有 6 个测试用户**（`task1-*` / `task7-smoke-*`，10-03～10-05 联调留下的），
  它们没有成员关系、登录进去也看不到任何数据。没删，等用户点头。
- 初始密码是随机生成的，交付时给了用户，**建议首次登录后立刻改掉**（我在临时目录里的
  密码文件已删除）。
- **范围外发现（未修）**：`audit-service.ts` 与 `lead-service.ts` 查
  `profiles?organization_id=eq.…`，但 `profiles` 表**没有 `organization_id` 列**
  （线上实测 `400 42703 column profiles.organization_id does not exist`）。
  两处都有 `.catch(() => [])` 兜住，所以不会 500，但审计页「操作人」和线索「负责人」
  会退化成显示 id 片段而不是姓名。要么给 profiles 加列并随成员写入，要么改成按 id 查 —— 需要定口径。
