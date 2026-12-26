-- 租户附件：pending/stored 两步、幂等 complete、组织隔离。
-- 最关键：跨组织拿别人的 attachment_id 必须拿不到任何元数据，也不能 complete。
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
    'a1000000-0000-4000-8000-000000000001',
    'authenticated',
    'authenticated',
    'attachments-owner@example.test',
    '',
    now(),
    '{}',
    '{}',
    now(),
    now()
  ),
  (
    'a1000000-0000-4000-8000-000000000002',
    'authenticated',
    'authenticated',
    'attachments-other@example.test',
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
    'attachments org',
    'a1000000-0000-4000-8000-000000000001'
  ),
  (
    'a2000000-0000-4000-8000-000000000002',
    'other attachments org',
    'a1000000-0000-4000-8000-000000000002'
  );


INSERT INTO
  public.organization_members (organization_id, user_id, role)
VALUES
  (
    'a2000000-0000-4000-8000-000000000001',
    'a1000000-0000-4000-8000-000000000001',
    'admin'
  ),
  (
    'a2000000-0000-4000-8000-000000000002',
    'a1000000-0000-4000-8000-000000000002',
    'admin'
  );


INSERT INTO
  public.customers (organization_id, name, created_by)
VALUES
  (
    'a2000000-0000-4000-8000-000000000001',
    'attachments customer',
    'a1000000-0000-4000-8000-000000000001'
  ),
  (
    'a2000000-0000-4000-8000-000000000002',
    'other customer',
    'a1000000-0000-4000-8000-000000000002'
  );


INSERT INTO
  public.orders (
    organization_id,
    order_number,
    order_type,
    status,
    customer_id,
    created_by
  )
VALUES
  (
    'a2000000-0000-4000-8000-000000000001',
    'ATT-1',
    'active',
    'active',
    (
      SELECT
        id
      FROM
        public.customers
      WHERE
        name = 'attachments customer'
    ),
    'a1000000-0000-4000-8000-000000000001'
  ),
  (
    'a2000000-0000-4000-8000-000000000002',
    'ATT-2',
    'active',
    'active',
    (
      SELECT
        id
      FROM
        public.customers
      WHERE
        name = 'other customer'
    ),
    'a1000000-0000-4000-8000-000000000002'
  );


SET
  local role authenticated;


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


SELECT
  IS (
    (
      SELECT
        (
          public.create_tenant_attachment (
            'order_itinerary',
            (
              SELECT
                id
              FROM
                public.orders
              WHERE
                order_number = 'ATT-1'
            ),
            '行程单.png',
            'image/png',
            1024
          )
        ) ->> 'status'
    ),
    'created',
    'a member creates a pending attachment'
  );


SELECT
  IS (
    (
      SELECT
        count(*)
      FROM
        public.tenant_attachments
      WHERE
        status = 'pending'
    )::text,
    '1',
    'the row starts as pending'
  );


SELECT
  ok (
    (
      SELECT
        storage_path LIKE 'org/a2000000-0000-4000-8000-000000000001/order_itinerary/%'
      FROM
        public.tenant_attachments
      LIMIT
        1
    ) IS TRUE,
    'object key starts with the current organization id'
  );


SELECT
  IS (
    (
      SELECT
        (
          public.create_tenant_attachment (
            'order_itinerary',
            (
              SELECT
                id
              FROM
                public.orders
              WHERE
                order_number = 'ATT-2'
            ),
            'steal.png',
            'image/png',
            1024
          )
        ) ->> 'status'
    ),
    'entity_not_found',
    'an order from another organization cannot be used as host'
  );


SELECT
  IS (
    public.complete_tenant_attachment (
      (
        SELECT
          id
        FROM
          public.tenant_attachments
        LIMIT
          1
      )
    ) ->> 'status',
    'stored',
    'complete moves the row to stored'
  );


SELECT
  IS (
    public.complete_tenant_attachment (
      (
        SELECT
          id
        FROM
          public.tenant_attachments
        LIMIT
          1
      )
    ) ->> 'status',
    'stored',
    'a second complete is idempotent'
  );


SELECT
  IS (
    (
      SELECT
        (
          public.create_tenant_attachment (
            'order_itinerary',
            (
              SELECT
                id
              FROM
                public.orders
              WHERE
                order_number = 'ATT-1'
            ),
            'too-big.png',
            'image/png',
            15728641
          )
        ) ->> 'status'
    ),
    'attachment_too_large',
    'a file over 15 MiB is rejected'
  );


-- 跨组织：换到另一个组织上下文，原附件必须完全不可见、不可改。
SELECT
  set_config(
    'request.headers',
    '{"x-organization-id":"a2000000-0000-4000-8000-000000000002"}',
    TRUE
  );


SELECT
  set_config(
    'request.jwt.claims',
    '{"sub":"a1000000-0000-4000-8000-000000000002","role":"authenticated"}',
    TRUE
  );


SELECT
  IS (
    (
      SELECT
        count(*)
      FROM
        public.tenant_attachments
    )::text,
    '0',
    'the other organization sees no attachment rows'
  );


SELECT
  IS (
    public.get_tenant_attachment (
      (
        SELECT
          id
        FROM
          public.tenant_attachments
        LIMIT
          1
      )
    ),
    NULL,
    'cross-organization metadata lookup returns nothing'
  );


SELECT
  IS (
    public.complete_tenant_attachment (
      (
        SELECT
          id
        FROM
          public.tenant_attachments
        LIMIT
          1
      )
    ) ->> 'status',
    'attachment_not_found',
    'cross-organization complete is refused'
  );


ROLLBACK;