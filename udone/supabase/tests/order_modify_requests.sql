-- 封团后修改申请：提交 / 审批 / 放行一次 / 消耗。
BEGIN;


SELECT
  plan (10);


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
    'mod-sales@example.test',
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
    'mod-admin@example.test',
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
    'modify org',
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
    'admin'
  );


INSERT INTO
  public.customers (id, organization_id, name, phone, created_by)
VALUES
  (
    'e3000000-0000-4000-8000-000000000001',
    'e2000000-0000-4000-8000-000000000001',
    '修改客户',
    '13900000501',
    'e1000000-0000-4000-8000-000000000001'
  );


-- 一张已封团（completed）的订单。
INSERT INTO
  public.orders (
    id,
    organization_id,
    order_number,
    order_type,
    status,
    customer_id,
    adult_count,
    created_by
  )
VALUES
  (
    'e4000000-0000-4000-8000-000000000001',
    'e2000000-0000-4000-8000-000000000001',
    'MOD-1',
    'active',
    'completed',
    'e3000000-0000-4000-8000-000000000001',
    2,
    'e1000000-0000-4000-8000-000000000001'
  );


-- 一张进行中（active）的订单：用来验证「非封团订单不能申请修改」。
INSERT INTO
  public.orders (
    id,
    organization_id,
    order_number,
    order_type,
    status,
    customer_id,
    adult_count,
    created_by
  )
VALUES
  (
    'e4000000-0000-4000-8000-000000000002',
    'e2000000-0000-4000-8000-000000000001',
    'MOD-2',
    'active',
    'active',
    'e3000000-0000-4000-8000-000000000001',
    2,
    'e1000000-0000-4000-8000-000000000001'
  );


SET
  LOCAL ROLE authenticated;


SELECT
  set_config(
    'request.headers',
    '{"x-organization-id":"e2000000-0000-4000-8000-000000000001"}',
    TRUE
  );


SELECT
  set_config(
    'request.jwt.claims',
    '{"sub":"e1000000-0000-4000-8000-000000000001","role":"authenticated"}',
    TRUE
  );


-- 1. 封团订单没有批准申请时，直接改被拦（ORDER_STATE_CONFLICT）。
SELECT
  IS (
    (
      SELECT
        error_code
      FROM
        public.update_order_with_items (
          'e4000000-0000-4000-8000-000000000001',
          1,
          'e3000000-0000-4000-8000-000000000001',
          'active',
          '[]'::jsonb,
          '[]'::jsonb
        )
    ),
    'ORDER_STATE_CONFLICT',
    'a completed order cannot be modified without an approved request'
  );


-- 2. 提交修改申请成功。
SELECT
  lives_ok (
    $$ SELECT public.request_order_modify('e4000000-0000-4000-8000-000000000001', '客户换酒店') $$,
    'the sales member can request a modification'
  );


-- 3. 同订单不能重复提交 pending 申请。
SELECT
  throws_ok (
    $$ SELECT public.request_order_modify('e4000000-0000-4000-8000-000000000001', '重复申请') $$,
    '23505',
    NULL,
    'a duplicate pending request is rejected'
  );


-- 4. 申请还是 pending（还没批，订单不该放行）。
SELECT
  IS (
    (
      SELECT
        error_code
      FROM
        public.update_order_with_items (
          'e4000000-0000-4000-8000-000000000001',
          1,
          'e3000000-0000-4000-8000-000000000001',
          'active',
          '[]'::jsonb,
          '[]'::jsonb
        )
    ),
    'ORDER_STATE_CONFLICT',
    'a pending request does not unlock modification'
  );


-- 5. 销售（没 settings.manage）不能审批。
SELECT
  throws_ok (
    $$ SELECT public.decide_order_modify((SELECT id FROM public.order_modify_requests WHERE order_id = 'e4000000-0000-4000-8000-000000000001'), 'approve') $$,
    '42501',
    NULL,
    'a sales member cannot approve their own request'
  );


-- 6. 老板（admin）批准。
SELECT
  set_config(
    'request.jwt.claims',
    '{"sub":"e1000000-0000-4000-8000-000000000002","role":"authenticated"}',
    TRUE
  );


SELECT
  lives_ok (
    $$ SELECT public.decide_order_modify((SELECT id FROM public.order_modify_requests WHERE order_id = 'e4000000-0000-4000-8000-000000000001'), 'approve') $$,
    'the admin approves the request'
  );


-- 7. 批准后放行：现在能改。
SELECT
  set_config(
    'request.jwt.claims',
    '{"sub":"e1000000-0000-4000-8000-000000000001","role":"authenticated"}',
    TRUE
  );


SELECT
  IS (
    (
      SELECT
        error_code
      FROM
        public.update_order_with_items (
          'e4000000-0000-4000-8000-000000000001',
          1,
          'e3000000-0000-4000-8000-000000000001',
          'active',
          '[]'::jsonb,
          '[]'::jsonb
        )
    ),
    NULL,
    'an approved request allows one modification'
  );


-- 8. 修改成功后申请被消耗（consumed）。
SELECT
  IS (
    (
      SELECT
        status
      FROM
        public.order_modify_requests
      WHERE
        order_id = 'e4000000-0000-4000-8000-000000000001'
    ),
    'consumed',
    'the approved request is consumed after the modification'
  );


-- 9. 一次性：再改一次又被拦。
SELECT
  IS (
    (
      SELECT
        error_code
      FROM
        public.update_order_with_items (
          'e4000000-0000-4000-8000-000000000001',
          2,
          'e3000000-0000-4000-8000-000000000001',
          'active',
          '[]'::jsonb,
          '[]'::jsonb
        )
    ),
    'ORDER_STATE_CONFLICT',
    'a consumed request no longer allows modification'
  );


-- 10. 非封团订单不能申请修改（不需要）。
SELECT
  set_config(
    'request.jwt.claims',
    '{"sub":"e1000000-0000-4000-8000-000000000001","role":"authenticated"}',
    TRUE
  );


SELECT
  throws_ok (
    $$ SELECT public.request_order_modify('e4000000-0000-4000-8000-000000000002', '不该能申请') $$,
    '22023',
    NULL,
    'a non-completed order cannot request modification'
  );


ROLLBACK;