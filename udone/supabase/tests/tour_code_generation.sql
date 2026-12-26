-- 团号自动生成（create_order_with_items 的 end-to-end）。
BEGIN;


SELECT
  plan (6);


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
    'd1000000-0000-4000-8000-000000000001',
    'authenticated',
    'authenticated',
    'tour-gen@example.test',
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
    'd2000000-0000-4000-8000-000000000001',
    'tour gen org',
    'd1000000-0000-4000-8000-000000000001'
  );


INSERT INTO
  public.organization_members (organization_id, user_id, role)
VALUES
  (
    'd2000000-0000-4000-8000-000000000001',
    'd1000000-0000-4000-8000-000000000001',
    'operator'
  );


INSERT INTO
  public.customers (id, organization_id, name, phone, created_by)
VALUES
  (
    'd3000000-0000-4000-8000-000000000001',
    'd2000000-0000-4000-8000-000000000001',
    '团号客户',
    '13900000088',
    'd1000000-0000-4000-8000-000000000001'
  );


SET
  LOCAL ROLE authenticated;


SELECT
  set_config(
    'request.headers',
    '{"x-organization-id":"d2000000-0000-4000-8000-000000000001"}',
    TRUE
  );


SELECT
  set_config(
    'request.jwt.claims',
    '{"sub":"d1000000-0000-4000-8000-000000000001","role":"authenticated"}',
    TRUE
  );


-- 1. 出入团日 + 国家 + 类别：建单成功。
SELECT
  lives_ok (
    $sql$
  SELECT public.create_order_with_items (
    'd3000000-0000-4000-8000-000000000001',
    'active',
    '[]'::jsonb,
    '[]'::jsonb,
    '英国线',
    '2026-12-07'::date,
    '2026-12-14'::date,
    2, 0,
    NULL,
    NULL,
    NULL,
    'GB',
    '01'
  )
  $sql$,
    'creating an order with country and category succeeds'
  );


-- 2. 团号自动生成成 120726-GB01-1。
SELECT
  IS (
    (
      SELECT
        tour_code
      FROM
        public.orders
      WHERE
        organization_id = 'd2000000-0000-4000-8000-000000000001'
        AND departure_date = '2026-12-07'
        AND country_code = 'GB'
        AND product_category_code = '01'
      LIMIT
        1
    ),
    '120726-GB01-1',
    'the tour code is generated from date, country and category'
  );


-- 3. 再建一单同一天同国家同类别：序号变 2。
SELECT
  public.create_order_with_items (
    'd3000000-0000-4000-8000-000000000001',
    'active',
    '[]'::jsonb,
    '[]'::jsonb,
    '另一条英国线',
    '2026-12-07'::date,
    '2026-12-14'::date,
    2,
    0,
    NULL,
    NULL,
    NULL,
    'GB',
    '01'
  );


SELECT
  IS (
    -- 不用 ORDER BY created_at DESC：同一个事务里 now() 是常量，
    -- 两行的 created_at 完全一样，排序结果不确定。改用 tour_code 本身比大小。
    (
      SELECT
        tour_code
      FROM
        public.orders
      WHERE
        organization_id = 'd2000000-0000-4000-8000-000000000001'
        AND departure_date = '2026-12-07'
        AND country_code = 'GB'
        AND product_category_code = '01'
      ORDER BY
        tour_code DESC
      LIMIT
        1
    ),
    '120726-GB01-2',
    'the next order of the same day gets sequence 2'
  );


-- 4. 缺类别时不生成团号（保持 NULL，不报错）。
SELECT
  lives_ok (
    $sql$
  SELECT public.create_order_with_items (
    'd3000000-0000-4000-8000-000000000001',
    'active',
    '[]'::jsonb,
    '[]'::jsonb,
    '缺类别的线',
    '2026-12-09'::date,
    '2026-12-16'::date,
    1, 0,
    NULL,
    NULL,
    NULL,
    'GB',
    NULL
  )
  $sql$,
    'an order without a category is still allowed'
  );


SELECT
  IS (
    (
      SELECT
        tour_code
      FROM
        public.orders
      WHERE
        organization_id = 'd2000000-0000-4000-8000-000000000001'
        AND route_name = '缺类别的线'
      LIMIT
        1
    ),
    NULL,
    'no tour code is generated when the category is missing'
  );


-- 5. 显式传 tour_code 时以它为准（不生成）。
SELECT
  public.create_order_with_items (
    'd3000000-0000-4000-8000-000000000001',
    'active',
    '[]'::jsonb,
    '[]'::jsonb,
    '手工团号线',
    '2026-12-10'::date,
    '2026-12-17'::date,
    1,
    0,
    NULL,
    'MANUAL-001',
    NULL,
    'GB',
    '01'
  );


SELECT
  IS (
    (
      SELECT
        tour_code
      FROM
        public.orders
      WHERE
        organization_id = 'd2000000-0000-4000-8000-000000000001'
        AND route_name = '手工团号线'
      LIMIT
        1
    ),
    'MANUAL-001',
    'an explicitly supplied tour code wins over generation'
  );


ROLLBACK;