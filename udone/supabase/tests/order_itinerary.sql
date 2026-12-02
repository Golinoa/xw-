-- U2/B1 订单详细行程：整单覆盖、跨租户隔离、非法输入不落库、ready 判定。
-- ready 是 confirm/lock 的前置条件：文字和已上传图片缺一不可。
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
    'itinerary-admin@example.test',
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
    'itinerary-other@example.test',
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
    'itinerary org',
    'd1000000-0000-4000-8000-000000000001'
  ),
  (
    'd2000000-0000-4000-8000-000000000002',
    'other itinerary org',
    'd1000000-0000-4000-8000-000000000002'
  );

INSERT INTO
  public.organization_members (organization_id, user_id, role)
VALUES
  (
    'd2000000-0000-4000-8000-000000000001',
    'd1000000-0000-4000-8000-000000000001',
    'admin'
  ),
  (
    'd2000000-0000-4000-8000-000000000002',
    'd1000000-0000-4000-8000-000000000002',
    'admin'
  );

INSERT INTO
  public.customers (organization_id, name, created_by)
VALUES
  (
    'd2000000-0000-4000-8000-000000000001',
    'itinerary customer',
    'd1000000-0000-4000-8000-000000000001'
  ),
  (
    'd2000000-0000-4000-8000-000000000002',
    'other itinerary customer',
    'd1000000-0000-4000-8000-000000000002'
  );

INSERT INTO
  public.orders (organization_id, order_number, order_type, status, customer_id, created_by)
VALUES
  (
    'd2000000-0000-4000-8000-000000000001',
    'ITN-1',
    'active',
    'active',
    (
      SELECT
        id
      FROM
        public.customers
      WHERE
        name = 'itinerary customer'
    ),
    'd1000000-0000-4000-8000-000000000001'
  ),
  (
    'd2000000-0000-4000-8000-000000000002',
    'ITN-2',
    'active',
    'active',
    (
      SELECT
        id
      FROM
        public.customers
      WHERE
        name = 'other itinerary customer'
    ),
    'd1000000-0000-4000-8000-000000000002'
  );

SET
  local role authenticated;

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

SELECT
  is (
    (
      SELECT
        error_code
      FROM
        public.replace_order_itinerary (
          (
            SELECT
              id
            FROM
              public.orders
            WHERE
              order_number = 'ITN-1'
          ),
          '[{"description":"Day 1"},{"description":"Day 2"}]'::jsonb
        )
    ),
    NULL,
    'two days are accepted'
  );

SELECT
  is (
    (
      SELECT
        count(*)
      FROM
        public.order_itinerary_days
      WHERE
        organization_id = 'd2000000-0000-4000-8000-000000000001'
    ),
    2::bigint,
    'both days are stored'
  );

SELECT
  is (
    (
      SELECT
        error_code
      FROM
        public.replace_order_itinerary (
          (
            SELECT
              id
            FROM
              public.orders
            WHERE
              order_number = 'ITN-1'
          ),
          '[{"description":"Only day"}]'::jsonb
        )
    ),
    NULL,
    'replacing the whole itinerary is accepted'
  );

SELECT
  is (
    (
      SELECT
        count(*)
      FROM
        public.order_itinerary_days
      WHERE
        organization_id = 'd2000000-0000-4000-8000-000000000001'
    ),
    1::bigint,
    'whole-itinerary replace does not leave stale days'
  );

SELECT
  is (
    (
      SELECT
        error_code
      FROM
        public.replace_order_itinerary (
          (
            SELECT
              id
            FROM
              public.orders
            WHERE
              order_number = 'ITN-1'
          ),
          '[{"description":"  "}]'::jsonb
        )
    ),
    'INVALID_ITINERARY',
    'a blank description is rejected'
  );

SELECT
  is (
    (
      SELECT
        count(*)
      FROM
        public.order_itinerary_days
      WHERE
        organization_id = 'd2000000-0000-4000-8000-000000000001'
    ),
    1::bigint,
    'a rejected replace leaves the previous itinerary intact'
  );

SELECT
  ok (
    (
      SELECT
        count(*) = 0
      FROM
        public.order_itinerary_days
      WHERE
        organization_id = 'd2000000-0000-4000-8000-000000000002'
    ) IS TRUE,
    'the other tenant still has no itinerary rows'
  );

SELECT
  ok (
    (
      SELECT
        public.order_itinerary_ready (
          (
            SELECT
              id
            FROM
              public.orders
            WHERE
              order_number = 'ITN-1'
          )
        )
    ) IS FALSE,
    'text alone is not enough for confirm'
  );

-- 用管理员身份补一张已 stored 的行程图，模拟 complete 之后的状态。
RESET
  role;

INSERT INTO
  public.tenant_attachments (
    organization_id,
    entity_type,
    entity_id,
    file_name,
    storage_path,
    content_type,
    byte_size,
    status,
    created_by
  )
VALUES
  (
    'd2000000-0000-4000-8000-000000000001',
    'order_itinerary',
    (
      SELECT
        id
      FROM
        public.orders
      WHERE
        order_number = 'ITN-1'
    ),
    'file.png',
    'org/d2000000-0000-4000-8000-000000000001/order_itinerary/x/file.png',
    'image/png',
    5,
    'stored',
    'd1000000-0000-4000-8000-000000000001'
  );

SET
  local role authenticated;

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

SELECT
  ok (
    (
      SELECT
        public.order_itinerary_ready (
          (
            SELECT
              id
            FROM
              public.orders
            WHERE
              order_number = 'ITN-1'
          )
        )
    ) IS TRUE,
    'text plus one stored image makes the order ready'
  );

ROLLBACK;
