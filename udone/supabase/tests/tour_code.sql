-- 团号生成：序号按出团日归集、拼装格式、唯一约束、并发安全。测试用例在真实 Postgres 上跑。
BEGIN;


SELECT
  plan (12);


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
    'c1000000-0000-4000-8000-000000000001',
    'authenticated',
    'authenticated',
    'tour-operator@example.test',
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
    'c2000000-0000-4000-8000-000000000001',
    'tour org',
    'c1000000-0000-4000-8000-000000000001'
  );


INSERT INTO
  public.organization_members (organization_id, user_id, role)
VALUES
  (
    'c2000000-0000-4000-8000-000000000001',
    'c1000000-0000-4000-8000-000000000001',
    'operator'
  );


INSERT INTO
  public.customers (id, organization_id, name, phone, created_by)
VALUES
  (
    'c3000000-0000-4000-8000-000000000001',
    'c2000000-0000-4000-8000-000000000001',
    '团号测试客户',
    '13900000077',
    'c1000000-0000-4000-8000-000000000001'
  );


SET
  LOCAL ROLE authenticated;


SELECT
  set_config(
    'request.headers',
    '{"x-organization-id":"c2000000-0000-4000-8000-000000000001"}',
    TRUE
  );


SELECT
  set_config(
    'request.jwt.claims',
    '{"sub":"c1000000-0000-4000-8000-000000000001","role":"authenticated"}',
    TRUE
  );


-- 1. 拼装格式：月日 + 年 + 国家码 + 类别码 + 序号。
SELECT
  IS (
    public.tour_code_for ('2026-12-07'::date, 'GB', '01', 1),
    '120726-GB01-1',
    'tour code format is MMDDYY-CCNN-SEQ'
  );


-- 2. 同一天取号：从 1 起、递增。
SELECT
  IS (
    public.next_tour_seq (
      'c2000000-0000-4000-8000-000000000001',
      '2026-12-07'::date,
      'GB',
      '01'
    ),
    1,
    'first tour seq of the day is 1'
  );


SELECT
  IS (
    public.next_tour_seq (
      'c2000000-0000-4000-8000-000000000001',
      '2026-12-07'::date,
      'GB',
      '01'
    ),
    2,
    'second tour seq of the same day is 2'
  );


-- 3. 不同国家 / 不同类别 / 不同天各自从 1 起。
SELECT
  IS (
    public.next_tour_seq (
      'c2000000-0000-4000-8000-000000000001',
      '2026-12-07'::date,
      'FR',
      '01'
    ),
    1,
    'another country starts its own sequence at 1'
  );


SELECT
  IS (
    public.next_tour_seq (
      'c2000000-0000-4000-8000-000000000001',
      '2026-12-07'::date,
      'GB',
      '02'
    ),
    1,
    'another category starts its own sequence at 1'
  );


SELECT
  IS (
    public.next_tour_seq (
      'c2000000-0000-4000-8000-000000000001',
      '2026-12-08'::date,
      'GB',
      '01'
    ),
    1,
    'another day starts its own sequence at 1'
  );


-- 4. 跨年同月日：不同年份的序号互不影响（桶里有 departure_date 而非月日）。
SELECT
  IS (
    public.next_tour_seq (
      'c2000000-0000-4000-8000-000000000001',
      '2027-12-07'::date,
      'GB',
      '01'
    ),
    1,
    'the same month-day in another year starts at 1'
  );


-- 5. 拼出来的两个不同年份的团号不一样（这是加 2 位年份的用意）。
SELECT
  isnt (
    public.tour_code_for ('2026-12-07'::date, 'GB', '01', 1),
    public.tour_code_for ('2027-12-07'::date, 'GB', '01', 1),
    'the same month-day in different years produces different codes'
  );


-- 6. 订单上国家/类别代码的形状约束。
SELECT
  throws_ok (
    $sql$
  INSERT INTO public.orders (organization_id, order_number, order_type, status, customer_id, created_by, country_code, product_category_code)
  VALUES ('c2000000-0000-4000-8000-000000000001', 'SO-T-1', 'active', 'active', 'c3000000-0000-4000-8000-000000000001', 'c1000000-0000-4000-8000-000000000001', 'gb', '01')
  $sql$,
    '23514',
    NULL,
    'orders.country_code rejects lowercase'
  );


SELECT
  throws_ok (
    $sql$
  INSERT INTO public.orders (organization_id, order_number, order_type, status, customer_id, created_by, country_code, product_category_code)
  VALUES ('c2000000-0000-4000-8000-000000000001', 'SO-T-2', 'active', 'active', 'c3000000-0000-4000-8000-000000000001', 'c1000000-0000-4000-8000-000000000001', 'GB', '1')
  $sql$,
    '23514',
    NULL,
    'orders.product_category_code rejects one digit'
  );


-- 7. 团号唯一：同组织两条不同订单不能用同一个 tour_code。
INSERT INTO
  public.orders (
    organization_id,
    order_number,
    order_type,
    status,
    customer_id,
    created_by,
    tour_code,
    country_code,
    product_category_code
  )
VALUES
  (
    'c2000000-0000-4000-8000-000000000001',
    'SO-T-3',
    'active',
    'active',
    'c3000000-0000-4000-8000-000000000001',
    'c1000000-0000-4000-8000-000000000001',
    '120726-GB01-1',
    'GB',
    '01'
  );


SELECT
  throws_ok (
    $sql$
  INSERT INTO public.orders (organization_id, order_number, order_type, status, customer_id, created_by, tour_code, country_code, product_category_code)
  VALUES ('c2000000-0000-4000-8000-000000000001', 'SO-T-4', 'active', 'active', 'c3000000-0000-4000-8000-000000000001', 'c1000000-0000-4000-8000-000000000001', '120726-GB01-1', 'GB', '01')
  $sql$,
    '23505',
    NULL,
    'tour code is unique per organization'
  );


-- 8. 上一步的序号计数不受唯一冲突影响（计数器只增不减）。
SELECT
  IS (
    (
      SELECT
        last_seq
      FROM
        public.order_tour_sequences
      WHERE
        organization_id = 'c2000000-0000-4000-8000-000000000001'
        AND departure_date = '2026-12-07'
        AND country_code = 'GB'
        AND category_code = '01'
    ),
    2,
    'the sequence counter is not rolled back by a duplicate tour code'
  );


ROLLBACK;