-- D4 资源安排项：一条应付行一条安排，计调改状态，跨组织不可见不可写。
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
    'f1000000-0000-4000-8000-000000000001',
    'authenticated',
    'authenticated',
    'arrangement-admin@example.test',
    '',
    now(),
    '{}',
    '{}',
    now(),
    now()
  ),
  (
    'f1000000-0000-4000-8000-000000000002',
    'authenticated',
    'authenticated',
    'arrangement-other@example.test',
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
    'f2000000-0000-4000-8000-000000000001',
    'arrangement org',
    'f1000000-0000-4000-8000-000000000001'
  ),
  (
    'f2000000-0000-4000-8000-000000000002',
    'other arrangement org',
    'f1000000-0000-4000-8000-000000000002'
  );

INSERT INTO
  public.organization_members (organization_id, user_id, role)
VALUES
  (
    'f2000000-0000-4000-8000-000000000001',
    'f1000000-0000-4000-8000-000000000001',
    'departure'
  ),
  (
    'f2000000-0000-4000-8000-000000000002',
    'f1000000-0000-4000-8000-000000000002',
    'admin'
  );

INSERT INTO
  public.customers (organization_id, name, created_by)
VALUES
  (
    'f2000000-0000-4000-8000-000000000001',
    'arrangement customer',
    'f1000000-0000-4000-8000-000000000001'
  ),
  (
    'f2000000-0000-4000-8000-000000000002',
    'other arrangement customer',
    'f1000000-0000-4000-8000-000000000002'
  );

INSERT INTO
  public.suppliers (organization_id, name, type)
VALUES
  (
    'f2000000-0000-4000-8000-000000000001',
    '本地车队',
    'transport'
  ),
  (
    'f2000000-0000-4000-8000-000000000002',
    '外组织车队',
    'transport'
  );

INSERT INTO
  public.orders (organization_id, order_number, order_type, status, customer_id, created_by)
VALUES
  (
    'f2000000-0000-4000-8000-000000000001',
    'ARR-1',
    'active',
    'active',
    (
      SELECT
        id
      FROM
        public.customers
      WHERE
        name = 'arrangement customer'
    ),
    'f1000000-0000-4000-8000-000000000001'
  ),
  (
    'f2000000-0000-4000-8000-000000000002',
    'ARR-2',
    'active',
    'active',
    (
      SELECT
        id
      FROM
        public.customers
      WHERE
        name = 'other arrangement customer'
    ),
    'f1000000-0000-4000-8000-000000000002'
  );

INSERT INTO
  public.order_payables (organization_id, order_id, supplier_id, name, amount)
SELECT
  orders.organization_id,
  orders.id,
  (
    SELECT
      id
    FROM
      public.suppliers
    WHERE
      name = CASE
        WHEN orders.order_number = 'ARR-1' THEN '本地车队'
        ELSE '外组织车队'
      END
  ),
  '用车',
  1000
FROM
  public.orders
WHERE
  order_number IN ('ARR-1', 'ARR-2');

SET
  local role authenticated;

SELECT
  set_config(
    'request.headers',
    '{"x-organization-id":"f2000000-0000-4000-8000-000000000001"}',
    TRUE
  );

SELECT
  set_config(
    'request.jwt.claims',
    '{"sub":"f1000000-0000-4000-8000-000000000001","role":"authenticated"}',
    TRUE
  );

SELECT
  is (
    (
      SELECT
        (
          public.upsert_resource_arrangement (
            (
              SELECT
                id
              FROM
                public.order_payables
              WHERE
                name = '用车'
                AND organization_id = 'f2000000-0000-4000-8000-000000000001'
            ),
            'driver',
            'contacting',
            '已联系车队，等待回执'
          )
        ) ->> 'status'
    ),
    'saved',
    'an active tour operator can save an arrangement'
  );

SELECT
  ok (
    (
      SELECT
        status = 'contacting'
        AND contact_note = '已联系车队，等待回执'
        AND contact_at IS NOT NULL
      FROM
        public.order_resource_arrangements
      WHERE
        organization_id = 'f2000000-0000-4000-8000-000000000001'
    ) IS TRUE,
    'status, note and contact time are stored'
  );

SELECT
  is (
    (
      SELECT
        (
          public.upsert_resource_arrangement (
            (
              SELECT
                id
              FROM
                public.order_payables
              WHERE
                name = '用车'
                AND organization_id = 'f2000000-0000-4000-8000-000000000001'
            ),
            'driver',
            'arranged',
            NULL
          )
        ) ->> 'status'
    ),
    'saved',
    'the same payable can be updated'
  );

SELECT
  is (
    (
      SELECT
        count(*)
      FROM
        public.order_resource_arrangements
      WHERE
        organization_id = 'f2000000-0000-4000-8000-000000000001'
    ),
    1::bigint,
    'upsert does not create a second arrangement for one payable'
  );

SELECT
  is (
    (
      SELECT
        (
          public.upsert_resource_arrangement (
            (
              SELECT
                id
              FROM
                public.order_payables
              WHERE
                name = '用车'
                AND organization_id = 'f2000000-0000-4000-8000-000000000001'
            ),
            'driver',
            'unknown_status',
            NULL
          )
        ) ->> 'status'
    ),
    'invalid_status',
    'unknown statuses are rejected'
  );

SELECT
  is (
    (
      SELECT
        (
          public.upsert_resource_arrangement (
            (
              SELECT
                id
              FROM
                public.order_payables
              WHERE
                name = '用车'
                AND organization_id = 'f2000000-0000-4000-8000-000000000002'
            ),
            'driver',
            'arranged',
            NULL
          )
        ) ->> 'status'
    ),
    'payable_not_found',
    'a payable from another organization cannot be arranged'
  );

SELECT
  ok (
    (
      SELECT
        count(*) = 0
      FROM
        public.order_resource_arrangements
      WHERE
        organization_id = 'f2000000-0000-4000-8000-000000000002'
    ) IS TRUE,
    'the other tenant has no arrangement rows'
  );

RESET
  role;

SELECT
  is (
    (
      SELECT
        count(*)
      FROM
        public.audit_events
      WHERE
        action = 'order.resource_arranged'
        AND entity_id = (
          SELECT
            id
          FROM
            public.orders
          WHERE
            order_number = 'ARR-1'
        )
    ),
    2::bigint,
    'each save writes one audit event'
  );

ROLLBACK;
