-- C2 订单归属：指派只能给本组织对应岗位的成员，且必须带对版本号。
-- 关键：计调不能接销售归属，财务不能接计调归属，跨组织成员一律拒绝。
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
    'ownership-admin@example.test',
    '',
    now(),
    '{}',
    '{}',
    now(),
    now()
  ),
  (
    'b1000000-0000-4000-8000-000000000002',
    'authenticated',
    'authenticated',
    'ownership-sales@example.test',
    '',
    now(),
    '{}',
    '{}',
    now(),
    now()
  ),
  (
    'b1000000-0000-4000-8000-000000000003',
    'authenticated',
    'authenticated',
    'ownership-departure@example.test',
    '',
    now(),
    '{}',
    '{}',
    now(),
    now()
  ),
  (
    'b1000000-0000-4000-8000-000000000004',
    'authenticated',
    'authenticated',
    'ownership-finance@example.test',
    '',
    now(),
    '{}',
    '{}',
    now(),
    now()
  ),
  (
    'b1000000-0000-4000-8000-000000000005',
    'authenticated',
    'authenticated',
    'ownership-other-org@example.test',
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
    'ownership org',
    'b1000000-0000-4000-8000-000000000001'
  ),
  (
    'b2000000-0000-4000-8000-000000000002',
    'other ownership org',
    'b1000000-0000-4000-8000-000000000005'
  );

INSERT INTO
  public.organization_members (organization_id, user_id, role)
VALUES
  (
    'b2000000-0000-4000-8000-000000000001',
    'b1000000-0000-4000-8000-000000000001',
    'admin'
  ),
  (
    'b2000000-0000-4000-8000-000000000001',
    'b1000000-0000-4000-8000-000000000002',
    'sales'
  ),
  (
    'b2000000-0000-4000-8000-000000000001',
    'b1000000-0000-4000-8000-000000000003',
    'departure'
  ),
  (
    'b2000000-0000-4000-8000-000000000001',
    'b1000000-0000-4000-8000-000000000004',
    'finance'
  ),
  (
    'b2000000-0000-4000-8000-000000000002',
    'b1000000-0000-4000-8000-000000000005',
    'sales'
  );

INSERT INTO
  public.customers (organization_id, name, created_by)
VALUES
  (
    'b2000000-0000-4000-8000-000000000001',
    'ownership customer',
    'b1000000-0000-4000-8000-000000000001'
  );

INSERT INTO
  public.orders (organization_id, order_number, order_type, status, customer_id, created_by)
VALUES
  (
    'b2000000-0000-4000-8000-000000000001',
    'OWN-1',
    'active',
    'active',
    (
      SELECT
        id
      FROM
        public.customers
      WHERE
        name = 'ownership customer'
    ),
    'b1000000-0000-4000-8000-000000000001'
  );

SET
  local role authenticated;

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

SELECT
  is (
    (
      SELECT
        (
          SELECT
            error_code
          FROM
            public.assign_order_owners (
            (
              SELECT
                id
              FROM
                public.orders
              WHERE
                order_number = 'OWN-1'
            ),
            'b1000000-0000-4000-8000-000000000002',
            'b1000000-0000-4000-8000-000000000003',
            1
          )
        )
    ),
    NULL,
    'a valid sales and tour operator pair is accepted'
  );

SELECT
  ok (
    (
      SELECT
        sales_owner_id = 'b1000000-0000-4000-8000-000000000002'
        AND departure_owner_id = 'b1000000-0000-4000-8000-000000000003'
        AND version = 2
      FROM
        public.orders
      WHERE
        order_number = 'OWN-1'
    ) IS TRUE,
    'both owners are stored and the version advances'
  );

SELECT
  is (
    (
      SELECT
        (
          SELECT
            error_code
          FROM
            public.assign_order_owners (
            (
              SELECT
                id
              FROM
                public.orders
              WHERE
                order_number = 'OWN-1'
            ),
            'b1000000-0000-4000-8000-000000000003',
            NULL,
            2
          )
        )
    ),
    'SALES_OWNER_INVALID',
    'a tour operator cannot be assigned as the sales owner'
  );

SELECT
  is (
    (
      SELECT
        (
          SELECT
            error_code
          FROM
            public.assign_order_owners (
            (
              SELECT
                id
              FROM
                public.orders
              WHERE
                order_number = 'OWN-1'
            ),
            NULL,
            'b1000000-0000-4000-8000-000000000004',
            2
          )
        )
    ),
    'DEPARTURE_OWNER_INVALID',
    'finance cannot be assigned as the tour operator'
  );

SELECT
  is (
    (
      SELECT
        (
          SELECT
            error_code
          FROM
            public.assign_order_owners (
            (
              SELECT
                id
              FROM
                public.orders
              WHERE
                order_number = 'OWN-1'
            ),
            'b1000000-0000-4000-8000-000000000005',
            NULL,
            2
          )
        )
    ),
    'SALES_OWNER_INVALID',
    'a member of another organization cannot be assigned'
  );

SELECT
  is (
    (
      SELECT
        (
          SELECT
            error_code
          FROM
            public.assign_order_owners (
            (
              SELECT
                id
              FROM
                public.orders
              WHERE
                order_number = 'OWN-1'
            ),
            NULL,
            NULL,
            1
          )
        )
    ),
    'VERSION_CONFLICT',
    'a stale version is rejected'
  );

SELECT
  ok (
    (
      SELECT
        (
          SELECT
            error_code
          FROM
            public.assign_order_owners (
            (
              SELECT
                id
              FROM
                public.orders
              WHERE
                order_number = 'OWN-1'
            ),
            NULL,
            NULL,
            2
          )
        )
    ) IS NULL,
    'owners can be cleared with the current version'
  );

SELECT
  is (
    (
      SELECT
        count(*)
      FROM
        public.audit_events
      WHERE
        action = 'order.owners_assigned'
        AND entity_id = (
          SELECT
            id
          FROM
            public.orders
          WHERE
            order_number = 'OWN-1'
        )
    ),
    2::bigint,
    'each successful assignment writes one audit event'
  );

ROLLBACK;
