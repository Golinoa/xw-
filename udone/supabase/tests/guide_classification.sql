-- 导游两步分类（scope / role）。
--
-- 验证：属地两个值、职能三个值、值域受限、可空、按 scope/role 筛选、可改。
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
    'b1000000-0000-4000-8000-000000000001',
    'authenticated',
    'authenticated',
    'guide-class@example.test',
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
    'b2000000-0000-4000-8000-000000000001',
    'guide class org',
    'b1000000-0000-4000-8000-000000000001'
  );


INSERT INTO
  public.organization_members (organization_id, user_id, role)
VALUES
  (
    'b2000000-0000-4000-8000-000000000001',
    'b1000000-0000-4000-8000-000000000001',
    'operator'
  );


SET
  LOCAL ROLE authenticated;


SELECT
  set_config(
    'request.headers',
    '{"x-organization-id":"b2000000-0000-4000-8000-000000000001"}',
    TRUE
  );


SELECT
  set_config(
    'request.jwt.claims',
    '{"sub":"b1000000-0000-4000-8000-000000000001","role":"authenticated"}',
    TRUE
  );


-- 1. 属地与职能各自可写。
INSERT INTO
  public.guides (organization_id, name, scope, role)
VALUES
  (
    'b2000000-0000-4000-8000-000000000001',
    '境内地接导游',
    'domestic',
    'ground_guide'
  ),
  (
    'b2000000-0000-4000-8000-000000000001',
    '境外地陪',
    'overseas',
    'local_guide'
  ),
  (
    'b2000000-0000-4000-8000-000000000001',
    '境外领队',
    'overseas',
    'tour_leader'
  );


SELECT
  IS (
    (
      SELECT
        count(*)::int
      FROM
        public.guides
      WHERE
        organization_id = 'b2000000-0000-4000-8000-000000000001'
        AND scope IS NOT NULL
    ),
    3,
    'the guide scope can be stored'
  );


-- 2. 职能三个值都能存。
SELECT
  IS (
    (
      SELECT
        count(*)::int
      FROM
        public.guides
      WHERE
        organization_id = 'b2000000-0000-4000-8000-000000000001'
        AND role IS NOT NULL
    ),
    3,
    'the guide role can be stored'
  );


-- 3. 属地值域受限：CHECK 拒绝非枚举值（23514）。
SELECT
  throws_ok (
    $sql$
  INSERT INTO public.guides (organization_id, name, scope)
  VALUES ('b2000000-0000-4000-8000-000000000001', '非法属地', 'moon')
  $sql$,
    '23514',
    NULL,
    'an unknown guide scope is rejected'
  );


-- 4. 职能值域受限。
SELECT
  throws_ok (
    $sql$
  INSERT INTO public.guides (organization_id, name, role)
  VALUES ('b2000000-0000-4000-8000-000000000001', '非法职能', 'driver')
  $sql$,
    '23514',
    NULL,
    'an unknown guide role is rejected'
  );


-- 5. 两列可空：存量导游没有分类是允许的。
SELECT
  lives_ok (
    $sql$
  INSERT INTO public.guides (organization_id, name)
  VALUES ('b2000000-0000-4000-8000-000000000001', '未分类导游')
  $sql$,
    'a guide without classification is allowed'
  );


-- 6. 按属地筛选。
SELECT
  IS (
    (
      SELECT
        count(*)::int
      FROM
        public.guides
      WHERE
        organization_id = 'b2000000-0000-4000-8000-000000000001'
        AND scope = 'overseas'
    ),
    2,
    'filtering by scope returns only matching guides'
  );


-- 7. 按职能筛选。
SELECT
  IS (
    (
      SELECT
        count(*)::int
      FROM
        public.guides
      WHERE
        organization_id = 'b2000000-0000-4000-8000-000000000001'
        AND role = 'tour_leader'
    ),
    1,
    'filtering by role returns only matching guides'
  );


-- 8. 可以改分类。
SELECT
  lives_ok (
    $sql$
  UPDATE public.guides SET scope = 'overseas', role = 'local_guide' WHERE name = '境内地接导游'
  $sql$,
    'the classification can be changed'
  );


ROLLBACK;