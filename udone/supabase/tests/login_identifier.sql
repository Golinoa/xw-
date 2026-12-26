BEGIN;


SELECT
  plan (18);


-- 五个账号覆盖邮箱、用户名、手机号、空值和唯一性冲突。
INSERT INTO
  auth.users (id, aud, role, email)
VALUES
  (
    '00000000-0000-4000-8000-0000000000b1',
    'authenticated',
    'authenticated',
    'admin_55@example.test'
  ),
  (
    '00000000-0000-4000-8000-0000000000b2',
    'authenticated',
    'authenticated',
    'login-user@example.test'
  ),
  (
    '00000000-0000-4000-8000-0000000000b3',
    'authenticated',
    'authenticated',
    'login-phone@example.test'
  ),
  (
    '00000000-0000-4000-8000-0000000000b4',
    'authenticated',
    'authenticated',
    'login-blank@example.test'
  ),
  (
    '00000000-0000-4000-8000-0000000000b5',
    'authenticated',
    'authenticated',
    'login-taken@example.test'
  );


INSERT INTO
  public.profiles (id, display_name, username, phone)
VALUES
  (
    '00000000-0000-4000-8000-0000000000b1',
    'admin_55',
    'admin_55',
    '13800138000'
  ),
  (
    '00000000-0000-4000-8000-0000000000b2',
    'user',
    'login_user',
    NULL
  ),
  (
    '00000000-0000-4000-8000-0000000000b3',
    'phone',
    NULL,
    '13900139000'
  ),
  (
    '00000000-0000-4000-8000-0000000000b4',
    'blank',
    '',
    ''
  ),
  (
    '00000000-0000-4000-8000-0000000000b5',
    'taken',
    'taken_name',
    '13700137000'
  );


-- 匿名解析必须读到 SECURITY DEFINER 视图，不能依赖 profiles 的 RLS。
SET
  local role anon;


SELECT
  IS (
    public.resolve_login_identifier ('admin_55'),
    'admin_55@example.test',
    'username resolves to email for anon'
  );


SELECT
  IS (
    public.resolve_login_identifier ('  ADMIN_55  '),
    'admin_55@example.test',
    'username matching is case insensitive and trims whitespace'
  );


SELECT
  IS (
    public.resolve_login_identifier ('ADMIN_55@EXAMPLE.TEST'),
    'admin_55@example.test',
    'email matching is case insensitive'
  );


SELECT
  IS (
    public.resolve_login_identifier ('138-0013-8000'),
    'admin_55@example.test',
    'phone matching ignores separators'
  );


SELECT
  IS (
    public.resolve_login_identifier ('+86 139 0013 9000'),
    'login-phone@example.test',
    'phone matching accepts +86 prefix'
  );


SELECT
  IS (
    public.resolve_login_identifier ('missing_user'),
    NULL,
    'unknown identifier returns NULL without raising'
  );


SELECT
  IS (
    public.resolve_login_identifier (''),
    NULL,
    'blank identifier returns NULL'
  );


SELECT
  IS (
    public.resolve_login_identifier (NULL),
    NULL,
    'NULL identifier returns NULL'
  );


SELECT
  throws_ok (
    $$ select public.set_login_identifiers ('x', '13800138000') $$,
    '42501',
    NULL,
    'anon cannot set login identifiers'
  );


RESET ROLE;


-- 已认证用户只能写自己的行，值先规范化再落库。
SET
  local role authenticated;


SELECT
  set_config(
    'request.jwt.claims',
    '{"sub":"00000000-0000-4000-8000-0000000000b2","role":"authenticated"}',
    TRUE
  );


SELECT
  public.set_login_identifiers ('  NEW_NAME  ', '+86 136-0013-6000');


SELECT
  IS (
    (
      SELECT
        profile.username
      FROM
        public.profiles AS profile
      WHERE
        profile.id = '00000000-0000-4000-8000-0000000000b2'
    ),
    'new_name',
    'username is lowercased and trimmed'
  );


SELECT
  IS (
    (
      SELECT
        profile.phone
      FROM
        public.profiles AS profile
      WHERE
        profile.id = '00000000-0000-4000-8000-0000000000b2'
    ),
    '13600136000',
    'phone is normalized to 11 digits'
  );


SELECT
  public.set_login_identifiers ('', '  ');


SELECT
  IS (
    (
      SELECT
        profile.username
      FROM
        public.profiles AS profile
      WHERE
        profile.id = '00000000-0000-4000-8000-0000000000b2'
    ),
    NULL,
    'blank username stores NULL'
  );


SELECT
  IS (
    (
      SELECT
        profile.phone
      FROM
        public.profiles AS profile
      WHERE
        profile.id = '00000000-0000-4000-8000-0000000000b2'
    ),
    NULL,
    'blank phone stores NULL'
  );


SELECT
  IS (
    (
      SELECT
        profile.display_name
      FROM
        public.profiles AS profile
      WHERE
        profile.id = '00000000-0000-4000-8000-0000000000b2'
    ),
    'user',
    'unrelated profile columns are preserved'
  );


SELECT
  throws_ok (
    $$ select public.set_login_identifiers ('taken_name', NULL) $$,
    '23505',
    NULL,
    'duplicate username raises a clear unique violation'
  );


SELECT
  throws_ok (
    $$ select public.set_login_identifiers (NULL, '13700137000') $$,
    '23505',
    NULL,
    'duplicate phone raises a clear unique violation'
  );


SELECT
  throws_ok (
    $$ select public.set_login_identifiers (NULL, '123') $$,
    '22023',
    NULL,
    'malformed phone is rejected'
  );


-- 「别人的资料没被改」这条必须在能看见它的人的身份下验。
--
-- 原写法在 `authenticated` 角色下直接 count profiles：
--   SELECT count(*) FROM public.profiles WHERE id = '...b5' AND username = 'taken_name'
-- 而 profiles 的 RLS 只让用户看见自己那一行（这是对的：资料互相不可见）。
-- 所以 b2 视角下 b5 恒为 0 行，断言从设计上就不可能通过——
-- 它测的不是「数据有没有被改」，而是「我能不能看见别人的行」。
--
-- 改成切到 service_role 看：绕开的是**可见性**，验证的仍然是**数据本身**。
-- 这不是放水，是让断言语义回到它想表达的那件事。
RESET ROLE;

SET
  local role service_role;

SELECT
  IS (
    (
      SELECT
        count(*)::int
      FROM
        public.profiles AS profile
      WHERE
        profile.id = '00000000-0000-4000-8000-0000000000b5'
        AND profile.username = 'taken_name'
    ),
    1,
    'another user profile stays untouched'
  );


RESET ROLE;


ROLLBACK;