-- 附件规则（客户确认稿 §一 表 7）：15MB 上限 / Excel 两种 MIME 放行。
--
-- 「支持全格式」已裁定驳回——白名单守死，只补 Word 与 Excel，且把
-- 25MB 的硬上限收到 15MB（与契约的 TENANT_ATTACHMENT_MAX_BYTES 和公司策略对齐）。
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
    'att-rules@example.test',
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
    'att rules org',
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
    '附件客户',
    '13900000301',
    'c1000000-0000-4000-8000-000000000001'
  );


INSERT INTO
  public.orders (
    id,
    organization_id,
    order_number,
    order_type,
    status,
    customer_id,
    created_by
  )
VALUES
  (
    'c4000000-0000-4000-8000-000000000001',
    'c2000000-0000-4000-8000-000000000001',
    'ATT-R-1',
    'active',
    'active',
    'c3000000-0000-4000-8000-000000000001',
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


-- 1. 15MB 正好放行（15728640 = 15 * 1024 * 1024）。
SELECT
  IS (
    (
      public.create_tenant_attachment (
        'order_itinerary',
        'c4000000-0000-4000-8000-000000000001',
        'exact.png',
        'image/png',
        15728640
      ) ->> 'status'
    ),
    'created',
    'a file of exactly 15 MiB is accepted'
  );


-- 2. 15MB + 1 字节被拒。
SELECT
  IS (
    (
      public.create_tenant_attachment (
        'order_itinerary',
        'c4000000-0000-4000-8000-000000000001',
        'over.png',
        'image/png',
        15728641
      ) ->> 'status'
    ),
    'attachment_too_large',
    'a file one byte over 15 MiB is rejected'
  );


-- 3. 被拒时的 max_bytes 报的是 15MB（不是旧的 25MB）。
SELECT
  IS (
    (
      public.create_tenant_attachment (
        'order_itinerary',
        'c4000000-0000-4000-8000-000000000001',
        'over2.png',
        'image/png',
        15728641
      ) ->> 'max_bytes'
    )::bigint,
    15728640::bigint,
    'the rejection reports the 15 MiB cap'
  );


-- 4. Excel（xls）放行。
SELECT
  IS (
    (
      public.create_tenant_attachment (
        'order_itinerary',
        'c4000000-0000-4000-8000-000000000001',
        '报价.xls',
        'application/vnd.ms-excel',
        1024
      ) ->> 'status'
    ),
    'created',
    'an xls file is accepted'
  );


-- 5. Excel（xlsx）放行。
SELECT
  IS (
    (
      public.create_tenant_attachment (
        'order_itinerary',
        'c4000000-0000-4000-8000-000000000001',
        '报价.xlsx',
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        1024
      ) ->> 'status'
    ),
    'created',
    'an xlsx file is accepted'
  );


-- 6. 白名单之外仍然被拒（不是「全格式」）。
SELECT
  IS (
    (
      public.create_tenant_attachment (
        'order_itinerary',
        'c4000000-0000-4000-8000-000000000001',
        '恶意.exe',
        'application/x-msdownload',
        1024
      ) ->> 'status'
    ),
    'attachment_type_rejected',
    'a type outside the whitelist is still rejected'
  );


ROLLBACK;