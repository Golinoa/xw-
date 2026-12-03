-- D1：凭证挂申请单、发票挂订单；跨组织或已删除的订单一律拒绝。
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
    'c1000000-0000-4000-8000-000000000001',
    'authenticated',
    'authenticated',
    'attachment-entity@example.test',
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
  ('c2000000-0000-4000-8000-000000000001', 'attachment entity org', 'c1000000-0000-4000-8000-000000000001');

INSERT INTO
  public.organization_members (organization_id, user_id, role)
VALUES
  ('c2000000-0000-4000-8000-000000000001', 'c1000000-0000-4000-8000-000000000001', 'admin');

INSERT INTO
  public.customers (organization_id, name, created_by)
VALUES
  ('c2000000-0000-4000-8000-000000000001', 'attachment entity customer', 'c1000000-0000-4000-8000-000000000001');

INSERT INTO
  public.orders (organization_id, order_number, order_type, status, customer_id, created_by)
VALUES
  (
    'c2000000-0000-4000-8000-000000000001',
    'ATT-ENTITY-1',
    'active',
    'active',
    (
      SELECT
        id
      FROM
        public.customers
      WHERE
        name = 'attachment entity customer'
    ),
    'c1000000-0000-4000-8000-000000000001'
  );

INSERT INTO
  public.finance_applications (
    organization_id,
    kind,
    order_id,
    amount,
    method,
    occurred_on,
    created_by
  )
VALUES
  (
    'c2000000-0000-4000-8000-000000000001',
    'receipt',
    (
      SELECT
        id
      FROM
        public.orders
      WHERE
        order_number = 'ATT-ENTITY-1'
    ),
    100,
    'bank',
    current_date,
    'c1000000-0000-4000-8000-000000000001'
  );

SET
  local role authenticated;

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

SELECT
  ok (
    (
      SELECT
        public.tenant_attachment_entity_exists (
          'finance_voucher',
          (
            SELECT
              id
            FROM
              public.finance_applications
            LIMIT
              1
          )
        )
    ) IS TRUE,
    'a voucher can be attached to an existing application'
  );

SELECT
  ok (
    (
      SELECT
        public.tenant_attachment_entity_exists (
          'order_invoice',
          (
            SELECT
              id
            FROM
              public.orders
            WHERE
              order_number = 'ATT-ENTITY-1'
          )
        )
    ) IS TRUE,
    'an invoice can be attached to an existing order'
  );

SELECT
  ok (
    (
      SELECT
        public.tenant_attachment_entity_exists (
          'finance_voucher',
          'c9000000-0000-4000-8000-000000000001'::uuid
        )
    ) IS FALSE,
    'a voucher cannot be attached to a missing application'
  );

SELECT
  ok (
    (
      SELECT
        public.tenant_attachment_entity_exists (
          'unknown_entity',
          (
            SELECT
              id
            FROM
              public.orders
            WHERE
              order_number = 'ATT-ENTITY-1'
          )
        )
    ) IS FALSE,
    'unknown entity types are rejected'
  );

SELECT
  is (
    (
      SELECT
        (
          public.create_tenant_attachment (
            'order_invoice',
            (
              SELECT
                id
              FROM
                public.orders
              WHERE
                order_number = 'ATT-ENTITY-1'
            ),
            'invoice.pdf',
            'application/pdf',
            5
          )
        ) ->> 'status'
    ),
    'created',
    'invoice upload uses the same four-step chain'
  );

SELECT
  is (
    (
      SELECT
        count(*)
      FROM
        public.tenant_attachments
      WHERE
        entity_type = 'order_invoice'
    ),
    1::bigint,
    'invoice attachment is stored with its entity type'
  );

ROLLBACK;
