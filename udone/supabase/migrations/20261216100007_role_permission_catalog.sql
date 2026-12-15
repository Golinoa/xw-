-- 角色权限保存 400 的根因：set_role_permissions 里的 allowed 是手写白名单，
-- 新加的 supplier.restore / route.restore / guide.read / guide.write 没跟上，
-- 而 get_role_permissions 读回来的矩阵里已经有这些码 —— 于是「读出来的合法值存不回去」，
-- 线上任何一次改权限都会 400（前端表现为「提交的内容不合法，请检查后重试」）。
--
-- 修法：白名单改为从权限目录表 public.organization_role_permissions 派生。
-- 目录是鉴权链路的唯一真相（has_permission 也是查它），新权限进目录就自动可保存，
-- 不再需要每次加权限都回来改这个函数。未知码仍然拒绝，并把不认识的那几个码写进报错里，
-- 免得以后再出现「400 但不说哪个码不对」。
CREATE OR REPLACE FUNCTION public.set_role_permissions (
  requested_role text,
  requested_permissions text[]
) RETURNS void LANGUAGE plpgsql SECURITY DEFINER
SET
  search_path = '' AS $$
DECLARE
  caller_org uuid := (SELECT public.current_organization_id ());
  allowed text[];
  rejected text[];
BEGIN
  IF (SELECT auth.uid ()) IS NULL OR caller_org IS NULL
    OR NOT (SELECT public.has_permission ('settings.manage')) THEN
    RAISE EXCEPTION 'Role permissions management is not permitted' USING ERRCODE = '42501';
  END IF;

  SELECT COALESCE(array_agg(DISTINCT catalog.permission), ARRAY[]::text[])
  INTO allowed
  FROM public.organization_role_permissions AS catalog;

  SELECT COALESCE(array_agg(DISTINCT candidate.value), ARRAY[]::text[])
  INTO rejected
  FROM unnest(COALESCE(requested_permissions, ARRAY[]::text[])) AS candidate (value)
  WHERE candidate.value <> ALL (allowed);

  IF requested_role IS NULL
    OR requested_role NOT IN ('admin', 'operator', 'finance', 'sales', 'departure')
    OR requested_permissions IS NULL
    OR cardinality(rejected) > 0
    OR cardinality(requested_permissions) <> (SELECT count(DISTINCT value) FROM unnest(requested_permissions) AS value) THEN
    RAISE EXCEPTION 'Invalid role permissions payload (unknown: %)', COALESCE(array_to_string(rejected, ','), '-')
      USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.organization_role_permission_overrides (organization_id, role, permissions)
  VALUES (caller_org, requested_role, requested_permissions)
  ON CONFLICT (organization_id, role) DO UPDATE SET permissions = EXCLUDED.permissions;

  PERFORM public.write_audit(
    'role.permissions_updated', 'organization_role_permission_overrides', NULL,
    pg_catalog.jsonb_build_object('role', requested_role, 'permissions', pg_catalog.to_jsonb(requested_permissions))
  );
END;
$$;

REVOKE ALL ON FUNCTION public.set_role_permissions (text, text[]) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.set_role_permissions (text, text[]) TO authenticated, service_role;
