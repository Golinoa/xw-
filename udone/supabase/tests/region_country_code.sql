-- 地区主数据的国家代码（20261219000008 加的列）。
--
-- 本文件要断的是三件容易做错的事：
--   1. `country_code` 的形状（两位大写字母）与唯一性；
--   2. `country_code` 可空——大区 / 省份没有国家代码，别因为加了 CHECK 就把
--      既有的地区写不进去；
--   3. 写权限仍落在 `route.write` 上（财务只读）。
BEGIN;


SELECT
  plan (7);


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
    'region-operator@example.test',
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
    'region-finance@example.test',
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
    'region org',
    'b1000000-0000-4000-8000-000000000001'
  );


INSERT INTO
  public.organization_members (organization_id, user_id, role)
VALUES
  (
    'b2000000-0000-4000-8000-000000000001',
    'b1000000-0000-4000-8000-000000000001',
    'operator'
  ),
  (
    'b2000000-0000-4000-8000-000000000001',
    'b1000000-0000-4000-8000-000000000002',
    'finance'
  );


SET
  LOCAL ROLE authenticated;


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


-- 1. 计调（route.write）可以建带 country_code 的国家级地区。
SELECT
  lives_ok (
    $sql$
  INSERT INTO public.regions (organization_id, name, country_code)
  VALUES ('b2000000-0000-4000-8000-000000000001', '英国', 'GB')
  $sql$,
    'an operator creates a region with a country code'
  );


-- 2. 形状必须是两位大写字母：小写 'gb' 被 CHECK 拒（23514）。
SELECT
  throws_ok (
    $sql$
  INSERT INTO public.regions (organization_id, name, country_code)
  VALUES ('b2000000-0000-4000-8000-000000000001', '法国', 'fr')
  $sql$,
    '23514',
    NULL,
    'a lowercase country code is rejected'
  );


-- 3. 三位代码也被拒（形状固定两位，它要进团号）。
SELECT
  throws_ok (
    $sql$
  INSERT INTO public.regions (organization_id, name, country_code)
  VALUES ('b2000000-0000-4000-8000-000000000001', '德国', 'DEU')
  $sql$,
    '23514',
    NULL,
    'a three-letter country code is rejected'
  );


-- 4. 同一组织里一个代码只能出现在一个地区上（部分唯一索引 → 23505）。
SELECT
  throws_ok (
    $sql$
  INSERT INTO public.regions (organization_id, name, country_code)
  VALUES ('b2000000-0000-4000-8000-000000000001', '大不列颠', 'GB')
  $sql$,
    '23505',
    NULL,
    'a country code is unique per organization'
  );


-- 5. 大区 / 省份不填 country_code 是允许的（列可空）。
SELECT
  lives_ok (
    $sql$
  INSERT INTO public.regions (organization_id, name)
  VALUES ('b2000000-0000-4000-8000-000000000001', '欧洲')
  $sql$,
    'a grouping region can be created without a country code'
  );


-- 6. 财务（只有 route.read）不能改地区 —— 写权限仍落在 route.write。
SELECT
  set_config(
    'request.jwt.claims',
    '{"sub":"b1000000-0000-4000-8000-000000000002","role":"authenticated"}',
    TRUE
  );


SELECT
  throws_ok (
    $sql$
  INSERT INTO public.regions (organization_id, name, country_code)
  VALUES ('b2000000-0000-4000-8000-000000000001', '意大利', 'IT')
  $sql$,
    '42501',
    NULL,
    'a finance member cannot create a region'
  );


-- 7. 计调能改 country_code（清空 / 改值）。
SELECT
  set_config(
    'request.jwt.claims',
    '{"sub":"b1000000-0000-4000-8000-000000000001","role":"authenticated"}',
    TRUE
  );


SELECT
  lives_ok (
    $sql$
  UPDATE public.regions SET country_code = 'FR'
  WHERE organization_id = 'b2000000-0000-4000-8000-000000000001' AND name = '英国'
  $sql$,
    'an operator can change a region country code'
  );


ROLLBACK;