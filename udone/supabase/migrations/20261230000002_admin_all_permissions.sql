-- 管理员拥有全部权限（owner 2026-12-30）：租户级角色权限覆盖可以裁剪普通岗位，
-- 但不能裁剪管理员。此前管理员列可被取消勾选，一旦租户覆盖里少了 finance.approve，
-- 前端按契约矩阵仍显示审核按钮，后端 has_permission 却按覆盖判定拒绝，出现
-- 「财务能审核、管理员不能审核」的权限倒挂。这里在鉴权链路各入口钉死管理员全权限：
-- 1) has_permission：active admin 无条件通过；
-- 2) get_current_auth_context：admin 返回目录中全部权限；
-- 3) get_role_permissions：admin 始终返回全部权限、data_scope=all；
-- 4) set_role_permissions：写 admin 时忽略传入并清掉历史覆盖；
-- 5) 清理存量 admin 覆盖。

DELETE FROM public.organization_role_permission_overrides WHERE role = 'admin';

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
      AND (
        member.role = 'admin'
        OR COALESCE(override.permissions, ARRAY[grant_row.permission]) @> ARRAY[$1]
      )
  );
$$;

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
    CASE
      WHEN base.role = 'admin' THEN (
        SELECT COALESCE(array_agg(DISTINCT catalog.permission ORDER BY catalog.permission), ARRAY[]::text[])
        FROM public.organization_role_permissions AS catalog
      )
      ELSE COALESCE(override.permissions, array_agg(base.permission ORDER BY base.permission))
    END AS permissions,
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
    CASE
      WHEN member.role = 'admin' THEN (
        SELECT COALESCE(array_agg(DISTINCT catalog.permission ORDER BY catalog.permission), ARRAY[]::text[])
        FROM public.organization_role_permissions AS catalog
      )
      ELSE COALESCE(
        override.permissions,
        coalesce(array_agg(grant_row.permission ORDER BY grant_row.permission)
          FILTER (WHERE grant_row.permission IS NOT NULL), ARRAY[]::text[])
      )
    END AS permissions,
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

  -- 管理员权限不可裁剪：忽略传入内容，清掉历史覆盖，让管理员始终回到全量权限。
  IF requested_role = 'admin' THEN
    DELETE FROM public.organization_role_permission_overrides
    WHERE organization_id = caller_org AND role = 'admin';
    PERFORM public.write_audit(
      'role.permissions_updated', 'organization_role_permission_overrides', NULL,
      pg_catalog.jsonb_build_object('role', 'admin', 'permissions', pg_catalog.to_jsonb(allowed))
    );
    RETURN;
  END IF;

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

REVOKE ALL ON FUNCTION public.get_role_permissions (uuid),
public.get_current_auth_context (uuid),
public.set_role_permissions (text, text[]),
public.has_permission (text) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.get_role_permissions (uuid),
public.get_current_auth_context (uuid),
public.set_role_permissions (text, text[]),
public.has_permission (text) TO authenticated, service_role;
