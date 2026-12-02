-- B1 岗位拆分：销售 / 计调能入库、能拿到自己的权限，operator 行为不变。
-- 只验证数据库层；前端菜单与按钮在 E2E 里验。
BEGIN;

SELECT
  plan (8);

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

SELECT
  throws_ok (
    $$ INSERT INTO public.organization_members (organization_id, user_id, role) VALUES ('e2000000-0000-4000-8000-000000000001', 'e1000000-0000-4000-8000-000000000001', 'guide') $$,
    '23514',
    NULL,
    'unknown roles are still rejected by the CHECK'
  );

SELECT
  is (
    (
      SELECT
        count(*)
      FROM
        public.organization_role_permissions
      WHERE
        role = 'sales'
    ),
    8::bigint,
    'sales has the eight permissions from the requirement matrix'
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
        count(*) = 2
      FROM
        public.organization_role_data_scopes
      WHERE
        role IN ('sales', 'departure')
        AND data_scope = 'own'
    ) IS TRUE,
    'both new roles keep the own-data scope'
  );

ROLLBACK;
