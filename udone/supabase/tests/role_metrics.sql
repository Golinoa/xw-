-- 首页岗位指标（tenant_role_metrics）。
--
-- 验证口径：按创建日的订单数（作废单单列不进合计）、按出团日的行程阶段、
-- 已确认收付款与未收未付、已封团未封团、数据范围按 RLS 收窄。
BEGIN;


SELECT
  plan (11);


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
    'metric-sales@example.test',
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
    'metric-finance@example.test',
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
    'metric org',
    'e1000000-0000-4000-8000-000000000001'
  );


INSERT INTO
  public.organization_members (organization_id, user_id, role)
VALUES
  (
    'e2000000-0000-4000-8000-000000000001',
    'e1000000-0000-4000-8000-000000000001',
    'sales'
  ),
  (
    'e2000000-0000-4000-8000-000000000001',
    'e1000000-0000-4000-8000-000000000002',
    'finance'
  );


INSERT INTO
  public.customers (id, organization_id, name, phone, created_by)
VALUES
  (
    'e3000000-0000-4000-8000-000000000001',
    'e2000000-0000-4000-8000-000000000001',
    '指标测试客户',
    '13900000111',
    'e1000000-0000-4000-8000-000000000001'
  );


-- 应付行必须挂供应商（supplier_id 是 NOT NULL）。
INSERT INTO
  public.suppliers (
    id,
    organization_id,
    name,
    type,
    settlement,
    created_by
  )
VALUES
  (
    'e5000000-0000-4000-8000-000000000001',
    'e2000000-0000-4000-8000-000000000001',
    '指标测试供应商',
    'hotel',
    'per_trip',
    'e1000000-0000-4000-8000-000000000001'
  );


-- 四张单，覆盖：正常（已封团 + 团中）、未出团、已取消、已回团。
INSERT INTO
  public.orders (
    id,
    organization_id,
    order_number,
    order_type,
    status,
    customer_id,
    departure_date,
    return_date,
    adult_count,
    created_by,
    created_at,
    receivable_total,
    payable_total
  )
VALUES
  (
    'e4000000-0000-4000-8000-000000000001',
    'e2000000-0000-4000-8000-000000000001',
    'SO-M-1',
    'active',
    'completed',
    'e3000000-0000-4000-8000-000000000001',
    '2026-12-20',
    '2026-12-25',
    2,
    'e1000000-0000-4000-8000-000000000001',
    '2026-12-01T00:00:00Z',
    1000,
    600
  ),
  (
    'e4000000-0000-4000-8000-000000000002',
    'e2000000-0000-4000-8000-000000000001',
    'SO-M-2',
    'active',
    'active',
    'e3000000-0000-4000-8000-000000000001',
    '2026-12-15',
    '2026-12-18',
    2,
    'e1000000-0000-4000-8000-000000000001',
    '2026-12-02T00:00:00Z',
    2000,
    1200
  ),
  (
    'e4000000-0000-4000-8000-000000000003',
    'e2000000-0000-4000-8000-000000000001',
    'SO-M-3',
    'active',
    'cancelled',
    'e3000000-0000-4000-8000-000000000001',
    '2026-12-10',
    '2026-12-12',
    1,
    'e1000000-0000-4000-8000-000000000001',
    '2026-12-03T00:00:00Z',
    500,
    300
  ),
  (
    'e4000000-0000-4000-8000-000000000004',
    'e2000000-0000-4000-8000-000000000001',
    'SO-M-4',
    'active',
    'active',
    'e3000000-0000-4000-8000-000000000001',
    '2026-12-05',
    '2026-12-08',
    1,
    'e1000000-0000-4000-8000-000000000001',
    '2026-12-04T00:00:00Z',
    800,
    500
  ),
  -- 第 5 张单：财务建的，销售自己看不到。用来验证 own 数据范围真的收窄了。
  (
    'e4000000-0000-4000-8000-000000000005',
    'e2000000-0000-4000-8000-000000000001',
    'SO-M-5',
    'active',
    'active',
    'e3000000-0000-4000-8000-000000000001',
    '2026-12-28',
    '2026-12-30',
    1,
    'e1000000-0000-4000-8000-000000000002',
    '2026-12-05T00:00:00Z',
    900,
    500
  );


-- 已确认收款 700（挂 SO-M-1），已确认应付 400。
INSERT INTO
  public.order_receivables (
    organization_id,
    order_id,
    name,
    amount,
    confirmed_amount,
    pending_amount
  )
VALUES
  (
    'e2000000-0000-4000-8000-000000000001',
    'e4000000-0000-4000-8000-000000000001',
    '团费',
    1000,
    700,
    0
  );


INSERT INTO
  public.order_payables (
    organization_id,
    order_id,
    supplier_id,
    name,
    amount,
    confirmed_amount,
    pending_amount
  )
VALUES
  (
    'e2000000-0000-4000-8000-000000000001',
    'e4000000-0000-4000-8000-000000000001',
    'e5000000-0000-4000-8000-000000000001',
    '成本',
    600,
    400,
    0
  );


SET
  LOCAL ROLE authenticated;


SELECT
  set_config(
    'request.headers',
    '{"x-organization-id":"e2000000-0000-4000-8000-000000000001"}',
    TRUE
  );


-- 财务（all）：看全部 5 张单（1 张作废，4 张有效）。
SELECT
  set_config(
    'request.jwt.claims',
    '{"sub":"e1000000-0000-4000-8000-000000000002","role":"authenticated"}',
    TRUE
  );


SELECT
  IS (
    (
      public.tenant_role_metrics ('2026-12-01'::date, '2026-12-31'::date) ->> 'orderCount'
    )::int,
    4,
    'finance sees 4 non-cancelled orders (cancelled excluded from the count)'
  );


SELECT
  IS (
    (
      public.tenant_role_metrics ('2026-12-01'::date, '2026-12-31'::date) ->> 'cancelledCount'
    )::int,
    1,
    'the cancelled order is counted separately'
  );


SELECT
  IS (
    (
      public.tenant_role_metrics ('2026-12-01'::date, '2026-12-31'::date) ->> 'sealedCount'
    )::int,
    1,
    'sealedCount counts completed orders'
  );


SELECT
  IS (
    (
      public.tenant_role_metrics ('2026-12-01'::date, '2026-12-31'::date) ->> 'unsealedCount'
    )::int,
    3,
    'unsealedCount counts the non-completed non-cancelled orders'
  );


-- 已确认收款 700，未收 = 应收合计(1000+2000+800+900) - 700 = 4000
SELECT
  IS (
    (
      public.tenant_role_metrics ('2026-12-01'::date, '2026-12-31'::date) ->> 'receivedAmount'
    )::numeric,
    700::numeric,
    'receivedAmount is the confirmed receipt total'
  );


SELECT
  IS (
    (
      public.tenant_role_metrics ('2026-12-01'::date, '2026-12-31'::date) ->> 'uncollectedAmount'
    )::numeric,
    4000::numeric,
    'uncollectedAmount is receivable total minus confirmed receipt'
  );


-- 行程阶段（按出团日，需与今天比较；这里用 2026-12 的固定日期，
-- 但 today 是运行时——只要不依赖具体今天，用「相对今天」的日期更稳。
-- 这里验证三个阶段计数之和等于非作废的 4 单（作废单不进阶段统计）。
SELECT
  IS (
    (
      public.tenant_role_metrics ('2026-12-01'::date, '2026-12-31'::date) ->> 'notDepartedCount'
    )::int + (
      public.tenant_role_metrics ('2026-12-01'::date, '2026-12-31'::date) ->> 'inTripCount'
    )::int + (
      public.tenant_role_metrics ('2026-12-01'::date, '2026-12-31'::date) ->> 'returnedCount'
    )::int,
    4,
    'the three trip stages partition the non-cancelled orders'
  );


-- 销售（own）：只看自己负责的。这些单的 created_by 都是销售本人，
-- 而 sales_owner_id 未指派 → coalesce 落到 created_by → 他看到 3 单。
-- 这验证的是「own 范围按 coalesce(sales_owner_id, created_by) 判定」——
-- 与 20261219000003 的 RLS 同口径。
SELECT
  set_config(
    'request.jwt.claims',
    '{"sub":"e1000000-0000-4000-8000-000000000001","role":"authenticated"}',
    TRUE
  );


SELECT
  IS (
    (
      public.tenant_role_metrics ('2026-12-01'::date, '2026-12-31'::date) ->> 'orderCount'
    )::int,
    3,
    'a sales user sees the orders they created (coalesce fallback)'
  );


-- 无参数时也不能炸（区间为整月）。
SELECT
  lives_ok (
    $$ SELECT public.tenant_role_metrics('2026-12-01'::date, '2026-12-31'::date) $$,
    'the metrics function returns for a valid range'
  );


-- 区间外的日期不计数。
SELECT
  set_config(
    'request.jwt.claims',
    '{"sub":"e1000000-0000-4000-8000-000000000002","role":"authenticated"}',
    TRUE
  );


SELECT
  IS (
    (
      public.tenant_role_metrics ('2027-01-01'::date, '2027-01-31'::date) ->> 'orderCount'
    )::int,
    0,
    'orders created outside the range are not counted'
  );


-- weekDepartingCount 至少要是个数（不依赖今天，只断言它存在且非负）。
SELECT
  ok (
    (
      public.tenant_role_metrics ('2026-12-01'::date, '2026-12-31'::date) ->> 'weekDepartingCount'
    )::int >= 0,
    'weekDepartingCount is present and non-negative'
  );


ROLLBACK;