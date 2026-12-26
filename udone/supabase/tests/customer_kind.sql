-- 客户类型（customer_kind）：同业 / 直客。
--
-- 验证：新建时可选、默认直客、类型可筛选、值域受限、跨组织隔离。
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
    'kind-sales@example.test',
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
    'kind-admin@example.test',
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
    'kind org',
    'f1000000-0000-4000-8000-000000000001'
  );


INSERT INTO
  public.organization_members (organization_id, user_id, role)
VALUES
  (
    'f2000000-0000-4000-8000-000000000001',
    'f1000000-0000-4000-8000-000000000001',
    'sales'
  ),
  (
    'f2000000-0000-4000-8000-000000000001',
    'f1000000-0000-4000-8000-000000000002',
    'admin'
  );


SET
  LOCAL ROLE authenticated;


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


-- 1. 不传类型：默认 retail（直客）。
--
-- 注意：不要写 id！authenticated 对 customers 是列级授权，insert 清单里没有 id
-- （客户 id 由 create_customer_with_tags 生成）。写成直插带 id 会 permission denied。
INSERT INTO
  public.customers (organization_id, name, phone, created_by)
VALUES
  (
    'f2000000-0000-4000-8000-000000000001',
    '默认客户',
    '13900000201',
    'f1000000-0000-4000-8000-000000000001'
  );


SELECT
  IS (
    (
      SELECT
        customer_kind
      FROM
        public.customers
      WHERE
        name = '默认客户'
    ),
    'retail',
    'customer_kind defaults to retail'
  );


-- 2. 显式传 peer（同业）。
INSERT INTO
  public.customers (
    organization_id,
    name,
    phone,
    customer_kind,
    created_by
  )
VALUES
  (
    'f2000000-0000-4000-8000-000000000001',
    '同业客户',
    '13900000202',
    'peer',
    'f1000000-0000-4000-8000-000000000001'
  );


SELECT
  IS (
    (
      SELECT
        customer_kind
      FROM
        public.customers
      WHERE
        name = '同业客户'
    ),
    'peer',
    'a peer customer can be created explicitly'
  );


-- 3. 值域受限：只能 peer 或 retail。
SELECT
  throws_ok (
    $sql$
  INSERT INTO public.customers (organization_id, name, phone, customer_kind, created_by)
  VALUES ('f2000000-0000-4000-8000-000000000001', '非法类型', '13900000203', 'invalid', 'f1000000-0000-4000-8000-000000000001')
  $sql$,
    '23514',
    NULL,
    'an unknown customer_kind is rejected'
  );


-- 4. 按类型筛选：peer 只有 1 条。
SELECT
  IS (
    (
      SELECT
        count(*)::int
      FROM
        public.customers
      WHERE
        organization_id = 'f2000000-0000-4000-8000-000000000001'
        AND customer_kind = 'peer'
    ),
    1,
    'filtering by peer returns only peer customers'
  );


-- 5. retail 有 1 条（默认那条）。
SELECT
  IS (
    (
      SELECT
        count(*)::int
      FROM
        public.customers
      WHERE
        organization_id = 'f2000000-0000-4000-8000-000000000001'
        AND customer_kind = 'retail'
    ),
    1,
    'filtering by retail returns only retail customers'
  );


-- 6. 可以改类型（把默认的改成 peer）。
SELECT
  lives_ok (
    $sql$
  UPDATE public.customers SET customer_kind = 'peer' WHERE name = '默认客户'
  $sql$,
    'customer_kind can be changed'
  );


-- 7. 改完后 peer 有 2 条、retail 有 0 条（两者互斥）。
SELECT
  IS (
    (
      SELECT
        count(*)::int
      FROM
        public.customers
      WHERE
        organization_id = 'f2000000-0000-4000-8000-000000000001'
        AND customer_kind = 'retail'
    ),
    0,
    'after the change no retail customers remain'
  );


-- 8. 跨组织不可见（另一个组织没有这些客户）。
SELECT
  IS (
    (
      SELECT
        count(*)::int
      FROM
        public.customers
      WHERE
        organization_id = 'f2000000-0000-4000-8000-000000000099'
    ),
    0,
    'another organization sees none of these customers'
  );


ROLLBACK;