-- B1 岗位拆分：销售 / 计调能入库、能拿到自己的权限，operator 行为不变。
-- 只验证数据库层；前端菜单与按钮在 E2E 里验。
BEGIN;

SELECT
  plan (14);

INSERT INTO
  auth.users (
    id,
    aud,
    role,
    email,
    encrypted_password,
    email_confirmed_at,
    raw_app_meta_data,
    raw_user_meta_data,
    created_at,
    updated_at
  )
VALUES
  (
    'e1000000-0000-4000-8000-000000000001',
    'authenticated',
    'authenticated',
    'role-split-sales@example.test',
    '',
    now(),
    '{}',
    '{}',
    now(),
    now()
  ),
  (
    'e1000000-0000-4000-8000-000000000002',
    'authenticated',
    'authenticated',
    'role-split-departure@example.test',
    '',
    now(),
    '{}',
    '{}',
    now(),
    now()
  ),
  (
    'e1000000-0000-4000-8000-000000000003',
    'authenticated',
    'authenticated',
    'role-split-operator@example.test',
    '',
    now(),
    '{}',
    '{}',
    now(),
    now()
  ),
  (
    'e1000000-0000-4000-8000-000000000004',
    'authenticated',
    'authenticated',
    'role-split-admin@example.test',
    '',
    now(),
    '{}',
    '{}',
    now(),
    now()
  );

INSERT INTO
  public.organizations (id, name, created_by)
VALUES
  (
    'e2000000-0000-4000-8000-000000000001',
    'role split org',
    'e1000000-0000-4000-8000-000000000001'
  );

SELECT
  lives_ok (
    $$ INSERT INTO public.organization_members (organization_id, user_id, role) VALUES ('e2000000-0000-4000-8000-000000000001', 'e1000000-0000-4000-8000-000000000001', 'sales') $$,
    'sales is an accepted member role'
  );

SELECT
  lives_ok (
    $$ INSERT INTO public.organization_members (organization_id, user_id, role) VALUES ('e2000000-0000-4000-8000-000000000001', 'e1000000-0000-4000-8000-000000000002', 'departure') $$,
    'departure is an accepted member role'
  );

SELECT
  lives_ok (
    $$ INSERT INTO public.organization_members (organization_id, user_id, role) VALUES ('e2000000-0000-4000-8000-000000000001', 'e1000000-0000-4000-8000-000000000003', 'operator') $$,
    'legacy operator role is unchanged'
  );

-- 下面几条要用 member.manage 调用 RPC，先放一位管理员进这个组织。
INSERT INTO
  public.organization_members (organization_id, user_id, role)
VALUES
  (
    'e2000000-0000-4000-8000-000000000001',
    'e1000000-0000-4000-8000-000000000004',
    'admin'
  );

SELECT
  throws_ok (
    $$ INSERT INTO public.organization_members (organization_id, user_id, role) VALUES ('e2000000-0000-4000-8000-000000000001', 'e1000000-0000-4000-8000-000000000001', 'guide') $$,
    '23514',
    NULL,
    'unknown roles are still rejected by the CHECK'
  );

-- sales 的权限数：需求矩阵原本是 8 个，20261216000007_guides.sql:128 为销售加了
-- guide.read（排期要能看带团导游），此后是 9 个。原断言写死 8 并带「from the requirement
-- matrix」的说法，guide 域落地后就一直红着——这是既有过期，不是新问题。
-- 改成按具体权限集合断言，避免下次加权限又要回来改数字：
-- 这样「多了什么」是显式的，而不是靠一个总数去猜。
SELECT
  is (
    (
      SELECT array_agg(permission ORDER BY permission)
      FROM public.organization_role_permissions
      WHERE role = 'sales'
    ),
    ARRAY[
      'customer.read',
      'customer.sensitive.read',
      'customer.write',
      'finance.write',
      'guide.read',
      'order.read',
      'order.write',
      'organization.read',
      'route.read'
    ]::text[],
    'sales holds exactly the expected permission set'
  );

SELECT
  ok (
    (
      SELECT
        count(*) = 2
      FROM
        public.organization_role_permissions
      WHERE
        role = 'departure'
        AND permission IN ('supplier.write', 'route.write')
    ) IS TRUE,
    'departure can manage suppliers and product master data'
  );

SELECT
  ok (
    (
      SELECT
        count(*) = 0
      FROM
        public.organization_role_permissions
      WHERE
        role IN ('sales', 'departure')
        AND permission IN ('member.manage', 'settings.manage', 'finance.approve')
    ) IS TRUE,
    'neither new role can configure permissions or approve funds'
  );

SELECT
  ok (
    (
      SELECT
        count(*) = 1
      FROM
        public.organization_role_data_scopes
      WHERE
        role = 'sales'
        AND data_scope = 'own'
    ) IS TRUE,
    'sales keeps the own-data scope'
  );

-- 计调于 20261219000004 起改为 all：客户 2026-12-18 确认稿「计调和财务看全部销售订单」。
-- 这条断言原先与 sales 合在一起数「两个都是 own」，改动后必须拆开——
-- 把它们写在一起会让「放宽计调」变成「必须同时放宽销售」，那是错的约束。
SELECT
  ok (
    (
      SELECT
        data_scope = 'all'
      FROM
        public.organization_role_data_scopes
      WHERE
        role = 'departure'
    ) IS TRUE,
    'departure can see all sales orders (20261219000004)'
  );

-- 放宽可见范围不许顺带放宽写权限：这条是改 dataScope 时最容易被顺手破坏的边界。
SELECT
  ok (
    (
      SELECT
        count(*) = 0
      FROM
        public.organization_role_permissions
      WHERE
        role = 'departure'
        AND permission IN ('member.manage', 'settings.manage', 'finance.approve', 'customer.write')
    ) IS TRUE,
    'departure scope widening did not grant extra write permissions'
  );

-- 表级 CHECK 放宽了，但真正被前端调用的是这两个 RPC：它们各自还有一份岗位白名单。
-- 只测 INSERT 测不到 RPC 里的白名单，而线上 400 恰恰来自那里。
SET
  LOCAL ROLE authenticated;


SELECT
  set_config(
    'request.jwt.claims',
    '{"sub":"e1000000-0000-4000-8000-000000000004","role":"authenticated"}',
    TRUE
  );


SELECT
  set_config(
    'request.headers',
    '{"x-organization-id":"e2000000-0000-4000-8000-000000000001"}',
    TRUE
  );


SELECT
  lives_ok (
    $$ SELECT * FROM public.create_organization_invitation('e2000000-0000-4000-8000-000000000001', 'invite-departure@example.test', 'departure') $$,
    'the invitation RPC accepts the departure role'
  );


SELECT
  lives_ok (
    $$ SELECT * FROM public.update_organization_member('e2000000-0000-4000-8000-000000000001', 'e1000000-0000-4000-8000-000000000002', 'sales', 'active') $$,
    'the member update RPC accepts the sales role'
  );


-- 这条规则就是线上「提交的内容不合法」的来源：PostgREST 把它压成 400，
-- 所以 code 必须稳定在 23514，接口层才能据它回 MEMBER_LAST_ADMIN。
SELECT
  throws_ok (
    $$ SELECT * FROM public.update_organization_member('e2000000-0000-4000-8000-000000000001', 'e1000000-0000-4000-8000-000000000004', 'sales', 'active') $$,
    '23514',
    'Organization must retain an active admin',
    'the last active admin cannot be demoted'
  );


SELECT
  throws_ok (
    $$ SELECT * FROM public.update_organization_member('e2000000-0000-4000-8000-000000000001', 'e1000000-0000-4000-8000-000000000004', 'guide', 'active') $$,
    '22023',
    NULL,
    'the member update RPC still rejects unknown roles'
  );


ROLLBACK;
