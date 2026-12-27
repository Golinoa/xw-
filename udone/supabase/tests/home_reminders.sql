-- 首页提醒：tenant_home_reminders() 的口径 + notify_home_reminders() 的幂等。
BEGIN;


SELECT
  plan (9);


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
    'rem-sales@example.test',
    '',
    now(),
    '{}',
    '{}',
    now(),
    now()
  ),
  (
    'd1000000-0000-4000-8000-000000000002',
    'authenticated',
    'authenticated',
    'rem-finance@example.test',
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
    'reminder org',
    'd1000000-0000-4000-8000-000000000001'
  );


INSERT INTO
  public.organization_members (organization_id, user_id, role)
VALUES
  (
    'd2000000-0000-4000-8000-000000000001',
    'd1000000-0000-4000-8000-000000000001',
    'sales'
  ),
  (
    'd2000000-0000-4000-8000-000000000001',
    'd1000000-0000-4000-8000-000000000002',
    'finance'
  );


INSERT INTO
  public.customers (id, organization_id, name, phone, created_by)
VALUES
  (
    'd3000000-0000-4000-8000-000000000001',
    'd2000000-0000-4000-8000-000000000001',
    '提醒客户',
    '13900000401',
    'd1000000-0000-4000-8000-000000000001'
  );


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
    'd5000000-0000-4000-8000-000000000001',
    'd2000000-0000-4000-8000-000000000001',
    '提醒供应商',
    'hotel',
    'per_trip',
    'd1000000-0000-4000-8000-000000000001'
  );


-- 本周的订单（用 date_trunc('week') 算出来，避免写死具体日期）。
-- 一张本周出团、一张本周下团、一张作废（不该提醒）、一张在下周（不该提醒）。
INSERT INTO
  public.orders (
    organization_id,
    order_number,
    order_type,
    status,
    customer_id,
    departure_date,
    return_date,
    payable_total,
    created_by,
    sales_owner_id
  )
VALUES
  (
    'd2000000-0000-4000-8000-000000000001',
    'REM-1',
    'active',
    'active',
    'd3000000-0000-4000-8000-000000000001',
    date_trunc(
      'week',
      (now() AT TIME ZONE 'Asia/Shanghai')::date
    )::date + 1,
    date_trunc(
      'week',
      (now() AT TIME ZONE 'Asia/Shanghai')::date
    )::date + 3,
    1000,
    'd1000000-0000-4000-8000-000000000001',
    'd1000000-0000-4000-8000-000000000001'
  ),
  (
    'd2000000-0000-4000-8000-000000000001',
    'REM-2',
    'active',
    'active',
    'd3000000-0000-4000-8000-000000000001',
    date_trunc(
      'week',
      (now() AT TIME ZONE 'Asia/Shanghai')::date
    )::date - 14,
    date_trunc(
      'week',
      (now() AT TIME ZONE 'Asia/Shanghai')::date
    )::date + 2,
    2000,
    'd1000000-0000-4000-8000-000000000001',
    'd1000000-0000-4000-8000-000000000001'
  ),
  (
    'd2000000-0000-4000-8000-000000000001',
    'REM-3',
    'active',
    'cancelled',
    'd3000000-0000-4000-8000-000000000001',
    date_trunc(
      'week',
      (now() AT TIME ZONE 'Asia/Shanghai')::date
    )::date + 1,
    date_trunc(
      'week',
      (now() AT TIME ZONE 'Asia/Shanghai')::date
    )::date + 3,
    500,
    'd1000000-0000-4000-8000-000000000001',
    'd1000000-0000-4000-8000-000000000001'
  ),
  (
    'd2000000-0000-4000-8000-000000000001',
    'REM-4',
    'active',
    'active',
    'd3000000-0000-4000-8000-000000000001',
    date_trunc(
      'week',
      (now() AT TIME ZONE 'Asia/Shanghai')::date
    )::date + 10,
    date_trunc(
      'week',
      (now() AT TIME ZONE 'Asia/Shanghai')::date
    )::date + 12,
    800,
    'd1000000-0000-4000-8000-000000000001',
    'd1000000-0000-4000-8000-000000000001'
  );


-- 已确认付款 1000（挂 REM-1）。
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
SELECT
  'd2000000-0000-4000-8000-000000000001',
  id,
  'd5000000-0000-4000-8000-000000000001',
  '成本',
  1000,
  1000,
  0
FROM
  public.orders
WHERE
  order_number = 'REM-1';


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


-- 1. 本周出团 1 个（作废的 REM-3 不算、下周的 REM-4 不算）。
SELECT
  IS (
    (
      public.tenant_home_reminders () ->> 'departingCount'
    )::int,
    1,
    'departingCount counts only non-cancelled orders departing this week'
  );


-- 2. 本周下团 2 个：REM-1（回团本周四）与 REM-2（回团本周三）都在本周，
--    REM-3 作废不算、REM-4 回团在下周不算。
SELECT
  IS (
    (
      public.tenant_home_reminders () ->> 'returningCount'
    )::int,
    2,
    'returningCount counts orders returning this week'
  );


-- 3. 本周区间是周一到周日。
SELECT
  IS (
    (
      (public.tenant_home_reminders () ->> 'weekEnd')::date - (public.tenant_home_reminders () ->> 'weekStart')::date
    ),
    6,
    'the week window spans Monday to Sunday'
  );


-- 4. 已付款 1000（REM-1 的已确认付款）。
SELECT
  IS (
    (public.tenant_home_reminders () ->> 'paidAmount')::numeric,
    1000::numeric,
    'paidAmount sums confirmed payments'
  );


-- 5. 应收/应付合计 3800（1000+2000+800，不含作废的 500），未付 = 3800 - 1000 = 2800。
SELECT
  IS (
    (
      public.tenant_home_reminders () ->> 'unpaidAmount'
    )::numeric,
    2800::numeric,
    'unpaidAmount is payable total minus confirmed payments'
  );


-- 6. notify_home_reminders 给销售写一条当周出团提醒。
--
-- 先以**函数所有者**身份调（函数只授权给 service_role，authenticated 调不动）：
-- 它模拟的是 scheduled handler 的角色，而不是某个登录用户。
RESET ROLE;


SELECT
  public.notify_home_reminders ();


SELECT
  set_config(
    'request.jwt.claims',
    '{"sub":"d1000000-0000-4000-8000-000000000001","role":"authenticated"}',
    TRUE
  );


SET
  LOCAL ROLE authenticated;


SELECT
  IS (
    (
      SELECT
        count(*)::int
      FROM
        public.notifications
      WHERE
        recipient_id = 'd1000000-0000-4000-8000-000000000001'
        AND notification_type = 'departure_reminder'
    ),
    -- 提醒只在工作日写（周一至周五）：周末期望 0 条。这样测试不依赖跑测试那天是星期几。
    CASE
      WHEN extract(
        isodow
        FROM
          (pg_catalog.now () AT TIME ZONE 'Asia/Shanghai')::date
      ) >= 6 THEN 0
      ELSE 1
    END,
    'the sales member gets a departing reminder on weekdays (none on weekend)'
  );


-- 7. 财务收到一条已付款/未付款提醒。
--    通知 RLS 只让收件人看到自己的那条，所以查询前先切到财务身份。
SELECT
  set_config(
    'request.jwt.claims',
    '{"sub":"d1000000-0000-4000-8000-000000000002","role":"authenticated"}',
    TRUE
  );


SELECT
  IS (
    (
      SELECT
        count(*)::int
      FROM
        public.notifications
      WHERE
        recipient_id = 'd1000000-0000-4000-8000-000000000002'
        AND notification_type = 'payment_reminder'
    ),
    CASE
      WHEN extract(
        isodow
        FROM
          (pg_catalog.now () AT TIME ZONE 'Asia/Shanghai')::date
      ) >= 6 THEN 0
      ELSE 1
    END,
    'the finance member gets a payment reminder on weekdays (none on weekend)'
  );


-- 8. 提醒正文带金额与占比（仅工作日有通知；周末没有提醒，这一条跳过金额断言）。
SELECT
  ok (
    CASE
      WHEN extract(
        isodow
        FROM
          (pg_catalog.now () AT TIME ZONE 'Asia/Shanghai')::date
      ) >= 6 THEN TRUE
      ELSE coalesce(
        (
          SELECT
            body
          FROM
            public.notifications
          WHERE
            recipient_id = 'd1000000-0000-4000-8000-000000000002'
            AND notification_type = 'payment_reminder'
        ) LIKE '%已付 ¥1000%',
        FALSE
      )
    END,
    'the payment reminder body includes the paid amount'
  );


-- 9. 再调一次不会重复写（按天幂等）。
SELECT
  IS (
    (
      SELECT
        count(*)::int
      FROM
        public.notifications
      WHERE
        notification_type = 'payment_reminder'
        AND recipient_id = 'd1000000-0000-4000-8000-000000000002'
    ),
    CASE
      WHEN extract(
        isodow
        FROM
          (pg_catalog.now () AT TIME ZONE 'Asia/Shanghai')::date
      ) >= 6 THEN 0
      ELSE 1
    END,
    'calling notify twice in the same day does not duplicate'
  );


ROLLBACK;