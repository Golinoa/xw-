-- P0/R1：租户级角色权限矩阵。
-- 全局 organization_role_permissions 仍作为默认；租户覆盖单独存放，避免跨租户污染。
CREATE TABLE IF NOT EXISTS public.organization_role_permission_overrides (
  organization_id uuid NOT NULL REFERENCES public.organizations (id) ON DELETE CASCADE,
  role text NOT NULL CHECK (role IN ('admin', 'operator', 'finance', 'sales', 'departure')),
  permissions text[] NOT NULL,
  PRIMARY KEY (organization_id, role)
);

ALTER TABLE public.organization_role_permission_overrides ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.organization_role_permission_overrides FROM public, anon, authenticated;
GRANT SELECT ON public.organization_role_permission_overrides TO service_role;

-- 读取当前租户生效矩阵：有覆盖用覆盖，没有回落到全局默认。
CREATE OR REPLACE FUNCTION public.get_role_permissions (
  requested_organization_id uuid
) RETURNS TABLE (
  role text,
  permissions text[],
  data_scope text
) LANGUAGE plpgsql STABLE SECURITY DEFINER
SET
  search_path = '' AS $$
BEGIN
  IF (SELECT auth.uid ()) IS NULL
    OR requested_organization_id IS DISTINCT FROM (SELECT public.current_organization_id ()) THEN
    RAISE EXCEPTION 'Role permissions are not visible in this organization' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  SELECT base.role,
    COALESCE(override.permissions, array_agg(base.permission ORDER BY base.permission)) AS permissions,
    scope.data_scope
  FROM public.organization_role_permissions AS base
  JOIN public.organization_role_data_scopes AS scope ON scope.role = base.role
  LEFT JOIN public.organization_role_permission_overrides AS override
    ON override.organization_id = requested_organization_id AND override.role = base.role
  GROUP BY base.role, override.permissions, scope.data_scope
  ORDER BY CASE base.role
    WHEN 'admin' THEN 1 WHEN 'operator' THEN 2 WHEN 'finance' THEN 3
    WHEN 'sales' THEN 4 WHEN 'departure' THEN 5 ELSE 9 END;
END;
$$;

-- 写入租户覆盖：必须是本组织且有 settings.manage；权限码白名单与契约一致。
CREATE OR REPLACE FUNCTION public.set_role_permissions (
  requested_role text,
  requested_permissions text[]
) RETURNS void LANGUAGE plpgsql SECURITY DEFINER
SET
  search_path = '' AS $$
DECLARE
  caller_org uuid := (SELECT public.current_organization_id ());
  allowed text[] := ARRAY[
    'organization.read','member.manage','settings.manage','audit.read',
    'customer.read','customer.write','customer.sensitive.read',
    'order.read','order.write','supplier.read','supplier.write',
    'route.read','route.write','finance.write','finance.approve',
    'customer.restore','order.restore'
  ];
BEGIN
  IF (SELECT auth.uid ()) IS NULL OR caller_org IS NULL
    OR NOT (SELECT public.has_permission ('settings.manage')) THEN
    RAISE EXCEPTION 'Role permissions management is not permitted' USING ERRCODE = '42501';
  END IF;
  IF requested_role IS NULL
    OR requested_role NOT IN ('admin', 'operator', 'finance', 'sales', 'departure')
    OR requested_permissions IS NULL
    OR requested_permissions && ARRAY(SELECT unnest(requested_permissions) EXCEPT ALL SELECT unnest(allowed))
    OR cardinality(requested_permissions) <> (SELECT count(DISTINCT value) FROM unnest(requested_permissions) AS value) THEN
    RAISE EXCEPTION 'Invalid role permissions payload' USING ERRCODE = '22023';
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

REVOKE ALL ON FUNCTION public.get_role_permissions (uuid),
public.set_role_permissions (text, text[]) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.get_role_permissions (uuid),
public.set_role_permissions (text, text[]) TO authenticated, service_role;

-- 真正进入鉴权链路：API verifier 调用 get_current_auth_context，RLS 调用 has_permission。
-- 两者都优先读租户覆盖，没有覆盖才回落到 organization_role_permissions 全局默认。
CREATE OR REPLACE FUNCTION public.has_permission (permission text) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER
SET
  search_path = '' AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.organization_members AS member
    LEFT JOIN public.organization_role_permission_overrides AS override
      ON override.organization_id = member.organization_id AND override.role = member.role
    LEFT JOIN public.organization_role_permissions AS grant_row ON grant_row.role = member.role
    WHERE member.user_id = (SELECT auth.uid())
      AND member.organization_id = (SELECT public.current_organization_id())
      AND member.status = 'active'
      AND COALESCE(override.permissions, ARRAY[grant_row.permission]) @> ARRAY[$1]
  );
$$;

CREATE OR REPLACE FUNCTION public.get_current_auth_context (requested_organization_id uuid DEFAULT NULL) RETURNS TABLE (
  organization_id uuid,
  role text,
  permissions TEXT[],
  data_scope text
) LANGUAGE sql STABLE SECURITY DEFINER
SET
  search_path = '' AS $$
  SELECT member.organization_id,
    member.role,
    COALESCE(
      override.permissions,
      coalesce(array_agg(grant_row.permission ORDER BY grant_row.permission)
        FILTER (WHERE grant_row.permission IS NOT NULL), ARRAY[]::text[])
    ) AS permissions,
    scope.data_scope
  FROM public.organization_members AS member
  JOIN public.organization_role_data_scopes AS scope ON scope.role = member.role
  LEFT JOIN public.organization_role_permission_overrides AS override
    ON override.organization_id = member.organization_id AND override.role = member.role
  LEFT JOIN public.organization_role_permissions AS grant_row ON grant_row.role = member.role
  WHERE member.user_id = (SELECT auth.uid())
    AND member.status = 'active'
    AND (requested_organization_id IS NULL OR member.organization_id = requested_organization_id)
  GROUP BY member.organization_id, member.role, scope.data_scope, override.permissions
  ORDER BY member.organization_id
  LIMIT 1;
$$;

REVOKE ALL ON FUNCTION public.has_permission (text),
public.get_current_auth_context (uuid) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.has_permission (text),
public.get_current_auth_context (uuid) TO authenticated, service_role;
