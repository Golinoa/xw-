-- 产品类别主数据：RLS、代码唯一、代码不可改、停用仍可见。
--
-- 本文件要断的不是「CRUD 能跑」，而是三件容易做错的事：
--   1. 写权限真的落在 route.write 上（财务只读：能选类别、不能维护类别）；
--   2. 同组织内类别代码唯一，跨组织互不影响；
--   3. **代码生成后不可改**——客户两条要求「代码可改」与「旧类别停用后历史团号
--      继续显示」互斥，裁定前者让位于后者。用 trigger 在库里兜住。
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
    'a1000000-0000-4000-8000-000000000001',
    'authenticated',
    'authenticated',
    'cat-operator@example.test',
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
    'cat-finance@example.test',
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
    'category org',
    'a1000000-0000-4000-8000-000000000001'
  ),
  (
    'a2000000-0000-4000-8000-000000000002',
    'other category org',
    'a1000000-0000-4000-8000-000000000001'
  );


INSERT INTO
  public.organization_members (organization_id, user_id, role)
VALUES
  (
    'a2000000-0000-4000-8000-000000000001',
    'a1000000-0000-4000-8000-000000000001',
    'operator'
  ),
  (
    'a2000000-0000-4000-8000-000000000001',
    'a1000000-0000-4000-8000-000000000002',
    'finance'
  );


-- 另一个组织的类别：证明跨组织既读不到、也不受同名约束影响。
-- 直接以 owner 身份插（此时还没有切到 authenticated）。
INSERT INTO
  public.product_categories (id, organization_id, code, name)
VALUES
  (
    'a3000000-0000-4000-8000-0000000000ff',
    'a2000000-0000-4000-8000-000000000002',
    '01',
    '别家的拼团'
  );


SET
  LOCAL ROLE authenticated;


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


-- 1. 计调有 route.write：建类别成功。
SELECT
  lives_ok (
    $sql$
  INSERT INTO public.product_categories (id, organization_id, code, name, sort_order)
  VALUES ('a3000000-0000-4000-8000-000000000001', 'a2000000-0000-4000-8000-000000000001', '01', '拼团', 1)
  $sql$,
    'an operator with route.write creates a product category'
  );


-- 2. 代码形状必须是两位数字：'1' 被 CHECK 拒（22014/23514 之类，用 any 断言更稳）。
SELECT
  throws_ok (
    $sql$
  INSERT INTO public.product_categories (organization_id, code, name)
  VALUES ('a2000000-0000-4000-8000-000000000001', '1', '一位代码')
  $sql$,
    '23514',
    NULL,
    'a category code must be two digits'
  );


-- 3. 同组织代码唯一：撞唯一索引（23505）。
SELECT
  throws_ok (
    $sql$
  INSERT INTO public.product_categories (organization_id, code, name)
  VALUES ('a2000000-0000-4000-8000-000000000001', '01', '重复的 01')
  $sql$,
    '23505',
    NULL,
    'category code is unique per organization'
  );


-- 4. 财务只有 route.read：插入被 RLS 挡下（42501，不是静默 0 行）。
SELECT
  set_config(
    'request.jwt.claims',
    '{"sub":"a1000000-0000-4000-8000-000000000002","role":"authenticated"}',
    TRUE
  );


SELECT
  throws_ok (
    $sql$
  INSERT INTO public.product_categories (organization_id, code, name)
  VALUES ('a2000000-0000-4000-8000-000000000001', '02', '财务想建的类别')
  $sql$,
    '42501',
    NULL,
    'a finance member cannot create a product category'
  );


-- 5..8 回到计调视角。
SELECT
  set_config(
    'request.jwt.claims',
    '{"sub":"a1000000-0000-4000-8000-000000000001","role":"authenticated"}',
    TRUE
  );


-- 5. 代码不可改：trigger 拦下（23514）。
SELECT
  throws_ok (
    $sql$
  UPDATE public.product_categories SET code = '09' WHERE id = 'a3000000-0000-4000-8000-000000000001'
  $sql$,
    '23514',
    NULL,
    'a product category code cannot be changed once created'
  );


-- 6. 名称可改：改名字不受 trigger 影响。
SELECT
  lives_ok (
    $sql$
  UPDATE public.product_categories SET name = '拼团游' WHERE id = 'a3000000-0000-4000-8000-000000000001'
  $sql$,
    'the display name can still be changed'
  );


-- 7. 停用（is_active=false）后行仍可读——历史团号要能继续显示旧类别。
SELECT
  lives_ok (
    $sql$
  UPDATE public.product_categories SET is_active = FALSE WHERE id = 'a3000000-0000-4000-8000-000000000001'
  $sql$,
    'a category can be deactivated'
  );


SELECT
  IS (
    (
      SELECT
        is_active
      FROM
        public.product_categories
      WHERE
        id = 'a3000000-0000-4000-8000-000000000001'
    ),
    FALSE,
    'the deactivated category is still readable'
  );


-- 8. 跨组织读不到。
SELECT
  IS (
    (
      SELECT
        count(*)::int
      FROM
        public.product_categories
      WHERE
        id = 'a3000000-0000-4000-8000-0000000000ff'
    ),
    0,
    'another organization category is not visible'
  );


ROLLBACK;