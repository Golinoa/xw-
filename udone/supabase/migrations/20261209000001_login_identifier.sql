-- 非邮箱用户名登录：前端直接调用 Supabase RPC 解析登录标识符。
-- resolve_login_identifier 对匿名可见（返回邮箱或未命中 NULL），不泄漏账号存在性差异；
-- set_login_identifiers 只能改 auth.uid() 自己的 profiles 行。
ALTER TABLE public.profiles
ADD COLUMN IF NOT EXISTS username text,
ADD COLUMN IF NOT EXISTS phone text;


CREATE UNIQUE INDEX IF NOT EXISTS profiles_username_idx ON public.profiles (username)
WHERE
  username IS NOT NULL;


CREATE UNIQUE INDEX IF NOT EXISTS profiles_phone_idx ON public.profiles (phone)
WHERE
  phone IS NOT NULL;


CREATE OR REPLACE FUNCTION public.resolve_login_identifier (p_identifier text) RETURNS text LANGUAGE sql STABLE SECURITY DEFINER
SET
  search_path = '' AS $$
  SELECT candidate.email
  FROM (
    SELECT users.email
    FROM auth.users AS users
    WHERE users.email IS NOT NULL
      AND lower(btrim(users.email)) = lower(btrim(p_identifier))
    UNION ALL
    SELECT users.email
    FROM auth.users AS users
    JOIN public.profiles AS profile ON profile.id = users.id
    WHERE profile.username IS NOT NULL
      AND lower(btrim(profile.username)) = lower(btrim(p_identifier))
    UNION ALL
    SELECT users.email
    FROM auth.users AS users
    JOIN public.profiles AS profile ON profile.id = users.id
    WHERE profile.phone IS NOT NULL
      AND regexp_replace(profile.phone, '[^0-9]', '', 'g') = regexp_replace(p_identifier, '[^0-9]', '', 'g')
  ) AS candidate
  WHERE candidate.email IS NOT NULL
  LIMIT 1;
$$;


CREATE OR REPLACE FUNCTION public.set_login_identifiers (p_username text, p_phone text) RETURNS void LANGUAGE plpgsql SECURITY DEFINER
SET
  search_path = '' AS $$
DECLARE
  caller_id uuid := (SELECT auth.uid ());
  normalized_username text := nullif(lower(btrim(p_username)), '');
  normalized_phone_digits text := regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g');
  normalized_phone text := CASE
    WHEN normalized_phone_digits = '' THEN NULL
    WHEN length(normalized_phone_digits) = 13
      AND left(normalized_phone_digits, 2) = '86' THEN right(normalized_phone_digits, 11)
    ELSE normalized_phone_digits
  END;
BEGIN
  IF caller_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
  END IF;

  IF normalized_phone IS NOT NULL AND length(normalized_phone) <> 11 THEN
    RAISE EXCEPTION 'Phone must contain 11 digits' USING ERRCODE = '22023';
  END IF;

  IF normalized_username IS NOT NULL AND EXISTS (
    SELECT 1
    FROM public.profiles AS profile
    WHERE profile.username = normalized_username
      AND profile.id <> caller_id
  ) THEN
    RAISE EXCEPTION 'Username already taken' USING ERRCODE = '23505';
  END IF;

  IF normalized_phone IS NOT NULL AND EXISTS (
    SELECT 1
    FROM public.profiles AS profile
    WHERE profile.phone = normalized_phone
      AND profile.id <> caller_id
  ) THEN
    RAISE EXCEPTION 'Phone already taken' USING ERRCODE = '23505';
  END IF;

  INSERT INTO public.profiles AS profile (id, username, phone, updated_at)
  VALUES (caller_id, normalized_username, normalized_phone, now())
  ON CONFLICT (id) DO UPDATE
  SET
    username = excluded.username,
    phone = excluded.phone,
    updated_at = excluded.updated_at;

  RETURN;
END;
$$;


REVOKE ALL ON FUNCTION public.resolve_login_identifier (text)
FROM
  public,
  anon,
  authenticated;


REVOKE ALL ON FUNCTION public.set_login_identifiers (text, text)
FROM
  public,
  anon,
  authenticated;


GRANT
EXECUTE ON FUNCTION public.resolve_login_identifier (text) TO anon,
authenticated;


GRANT
EXECUTE ON FUNCTION public.set_login_identifiers (text, text) TO authenticated;