-- 供应商细分（sub_type）：地接四类 / 门票三渠道。
--
-- 验证：值域受限（只允许那 7 个）、可空（其他类型没有细分）、
-- 按 sub_type 筛选、地接四类与门票三渠道各自独立。
BEGIN;


SELECT
  plan (7);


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
    'a1000000-0000-4000-8000-000000000001',
    'authenticated',
    'authenticated',
    'subtype-operator@example.test',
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
    'a2000000-0000-4000-8000-000000000001',
    'subtype org',
    'a1000000-0000-4000-8000-000000000001'
  );


INSERT INTO
  public.organization_members (organization_id, user_id, role)
VALUES
  (
    'a2000000-0000-4000-8000-000000000001',
    'a1000000-0000-4000-8000-000000000001',
    'operator'
  );


SET
  LOCAL ROLE authenticated;


SELECT
  set_config(
    'request.headers',
    '{"x-organization-id":"a2000000-0000-4000-8000-000000000001"}',
    TRUE
  );


SELECT
  set_config(
    'request.jwt.claims',
    '{"sub":"a1000000-0000-4000-8000-000000000001","role":"authenticated"}',
    TRUE
  );


-- 1. 地接四类各自可写。
INSERT INTO
  public.suppliers (organization_id, name, type, sub_type)
VALUES
  (
    'a2000000-0000-4000-8000-000000000001',
    '张三（个人司导）',
    'ground',
    'ground_vehicle'
  ),
  (
    'a2000000-0000-4000-8000-000000000001',
    'XX车队',
    'ground',
    'ground_fleet'
  ),
  (
    'a2000000-0000-4000-8000-000000000001',
    'XX餐厅',
    'ground',
    'ground_catering'
  ),
  (
    'a2000000-0000-4000-8000-000000000001',
    '远海地接',
    'ground',
    'ground_agency'
  );


SELECT
  IS (
    (
      SELECT
        count(*)::int
      FROM
        public.suppliers
      WHERE
        organization_id = 'a2000000-0000-4000-8000-000000000001'
        AND sub_type LIKE 'ground_%'
    ),
    4,
    'the four ground sub types can be stored'
  );


-- 2. 门票三渠道各自可写。
INSERT INTO
  public.suppliers (organization_id, name, type, sub_type)
VALUES
  (
    'a2000000-0000-4000-8000-000000000001',
    'XX官网',
    'ticket',
    'ticket_official'
  ),
  (
    'a2000000-0000-4000-8000-000000000001',
    'XX平台',
    'ticket',
    'ticket_platform'
  ),
  (
    'a2000000-0000-4000-8000-000000000001',
    'XX公司',
    'ticket',
    'ticket_company'
  );


SELECT
  IS (
    (
      SELECT
        count(*)::int
      FROM
        public.suppliers
      WHERE
        organization_id = 'a2000000-0000-4000-8000-000000000001'
        AND sub_type LIKE 'ticket_%'
    ),
    3,
    'the three ticket sub types can be stored'
  );


-- 3. 值域受限：枚举外的值被 CHECK 拒（23514）。
SELECT
  throws_ok (
    $sql$
  INSERT INTO public.suppliers (organization_id, name, type, sub_type)
  VALUES ('a2000000-0000-4000-8000-000000000001', '非法细分', 'ground', 'ground_unknown')
  $sql$,
    '23514',
    NULL,
    'an unknown sub_type is rejected'
  );


-- 4. sub_type 可空：机票/酒店/其他视图没有细分。
SELECT
  lives_ok (
    $sql$
  INSERT INTO public.suppliers (organization_id, name, type)
  VALUES ('a2000000-0000-4000-8000-000000000001', 'XX航空', 'flight')
  $sql$,
    'a supplier without sub_type is allowed'
  );


-- 5. 按 sub_type 筛选：ground_vehicle 只有 1 条。
SELECT
  IS (
    (
      SELECT
        count(*)::int
      FROM
        public.suppliers
      WHERE
        organization_id = 'a2000000-0000-4000-8000-000000000001'
        AND sub_type = 'ground_vehicle'
    ),
    1,
    'filtering by sub_type returns only matching suppliers'
  );


-- 6. 改动 sub_type 可成功。
SELECT
  lives_ok (
    $sql$
  UPDATE public.suppliers SET sub_type = 'ground_fleet' WHERE name = '张三（个人司导）'
  $sql$,
    'sub_type can be changed'
  );


-- 7. 改完后 ground_vehicle 为 0（已全部转走）。
SELECT
  IS (
    (
      SELECT
        count(*)::int
      FROM
        public.suppliers
      WHERE
        organization_id = 'a2000000-0000-4000-8000-000000000001'
        AND sub_type = 'ground_vehicle'
    ),
    0,
    'after the change no ground_vehicle supplier remains'
  );


ROLLBACK;