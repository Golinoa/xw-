-- 修复生产库 0.1.79 用户管理 / 业绩统计的 500（PostgREST 42804）：
-- 生产 Supabase auth.users.email 是 character varying(255)，而 20261229000001 里
-- list_organization_member_accounts / get_organization_member_account 的 RETURNS TABLE
-- 第 2 列声明为 text，PL/pgSQL 的 RETURN QUERY 直接投影 varchar 列时类型不匹配：
--   Returned type character varying(255) does not match expected type text in column 2.
-- 本地 shim 的 auth.users.email 之前是 text，因此本地 pgTAP / HTTP 集成测试没暴露。
-- 这里只重定义两个函数，把返回列显式 ::text（不改变函数签名、权限与已有 ACL）。

CREATE OR REPLACE FUNCTION public.list_organization_member_accounts (requested_organization_id uuid) RETURNS TABLE (
  user_id uuid,
  email text,
  display_name text,
  role text,
  status text,
  created_at timestamptz
) LANGUAGE plpgsql STABLE SECURITY DEFINER
SET
  search_path = '' AS $$
DECLARE
  can_manage boolean;
BEGIN
  IF (SELECT auth.uid ()) IS NULL
    OR requested_organization_id IS DISTINCT FROM (SELECT public.current_organization_id ())
    OR NOT (
      (SELECT public.has_permission ('organization.read'))
      OR (SELECT public.has_permission ('member.manage'))
    ) THEN
    RAISE EXCEPTION 'Members are not visible in this organization' USING ERRCODE = '42501';
  END IF;

  can_manage := (SELECT public.has_permission ('member.manage'));

  RETURN QUERY
  SELECT
    member.user_id,
    CASE WHEN can_manage THEN auth_user.email::text ELSE NULL::text END,
    nullif(btrim(profile.display_name), '')::text,
    member.role::text,
    member.status::text,
    member.created_at
  FROM public.organization_members AS member
  JOIN auth.users AS auth_user ON auth_user.id = member.user_id
  LEFT JOIN public.profiles AS profile ON profile.id = member.user_id
  WHERE member.organization_id = requested_organization_id
    AND member.deleted_at IS NULL
  ORDER BY member.created_at ASC, member.user_id ASC;
END;
$$;


CREATE OR REPLACE FUNCTION public.get_organization_member_account (
  requested_organization_id uuid,
  requested_user_id uuid
) RETURNS TABLE (
  user_id uuid,
  email text,
  display_name text,
  role text,
  status text,
  created_at timestamptz
) LANGUAGE plpgsql STABLE SECURITY DEFINER
SET
  search_path = '' AS $$
DECLARE
  can_manage boolean;
BEGIN
  IF (SELECT auth.uid ()) IS NULL
    OR requested_organization_id IS DISTINCT FROM (SELECT public.current_organization_id ())
    OR NOT (
      (SELECT public.has_permission ('organization.read'))
      OR (SELECT public.has_permission ('member.manage'))
    ) THEN
    RAISE EXCEPTION 'Members are not visible in this organization' USING ERRCODE = '42501';
  END IF;

  can_manage := (SELECT public.has_permission ('member.manage'));

  RETURN QUERY
  SELECT
    member.user_id,
    CASE WHEN can_manage THEN auth_user.email::text ELSE NULL::text END,
    nullif(btrim(profile.display_name), '')::text,
    member.role::text,
    member.status::text,
    member.created_at
  FROM public.organization_members AS member
  JOIN auth.users AS auth_user ON auth_user.id = member.user_id
  LEFT JOIN public.profiles AS profile ON profile.id = member.user_id
  WHERE member.organization_id = requested_organization_id
    AND member.user_id = requested_user_id
    AND member.deleted_at IS NULL;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Member not found' USING ERRCODE = 'P0002';
  END IF;
END;
$$;
