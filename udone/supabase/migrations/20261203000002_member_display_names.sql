-- C3：成员列表带出显示名，供订单指派框认人。
-- profiles_select_self 只让本人读自己的显示名，不能靠放宽 RLS 解决——
-- 这里加一个只读 SECURITY DEFINER 函数，只按当前组织成员范围返回名字，不开放 profiles 表本身。

CREATE OR REPLACE FUNCTION public.list_member_display_names ()
RETURNS TABLE (
  user_id uuid,
  display_name text
) LANGUAGE sql STABLE SECURITY DEFINER
SET
  search_path = '' AS $$
  SELECT
    member.user_id,
    profile.display_name
  FROM public.organization_members AS member
  JOIN public.profiles AS profile ON profile.id = member.user_id
  WHERE member.organization_id = public.current_organization_id();
$$;


REVOKE ALL ON FUNCTION public.list_member_display_names () FROM public, anon;


GRANT
EXECUTE ON FUNCTION public.list_member_display_names () TO authenticated,
service_role;
