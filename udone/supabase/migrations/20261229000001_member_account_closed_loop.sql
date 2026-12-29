-- 员工账户管理闭环：管理员直接写邮箱 + 初始密码创建账号（不接邮箱/短信验证码、不发邀请链接），
-- 并支持列表/搜索/查看、编辑资料与角色、重置密码、禁用/启用、软删除。
--
-- 设计边界：
--   1. 认证身份（auth.users / 密码哈希）由 Supabase Auth Admin API 管理；本迁移只补业务侧成员闭环：
--      成员列表/详情（含仅 member.manage 可见的邮箱）、创建成员、软删除成员、重置密码审计。
--   2. 删除是软删除：organization_members 增加 deleted_at / deleted_by，状态同时置 disabled。
--      历史订单/审计等仍引用 user_id，硬删 auth 用户会被 ON DELETE RESTRICT 外键拒绝，也会丢掉
--      操作人的姓名。软删后同邮箱重新创建会复用同一条成员行并清空 deleted_at。
--   3. 邮箱可见性：没有 member.manage 的普通成员只能拿到显示名/角色/状态，`email` 为 NULL。
--   4. 所有新函数 SECURITY DEFINER + 固定 search_path = ''，先校验 current_organization_id()
--      与 member.manage / organization.read，再写数据；跨组织调用一律 42501。
--
ALTER TABLE public.organization_members
ADD COLUMN IF NOT EXISTS deleted_at timestamptz,
ADD COLUMN IF NOT EXISTS deleted_by uuid REFERENCES auth.users (id) ON DELETE SET NULL;


DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'organization_members_deleted_disabled_check'
  ) THEN
    ALTER TABLE public.organization_members
      ADD CONSTRAINT organization_members_deleted_disabled_check
      CHECK (deleted_at IS NULL OR status = 'disabled');
  END IF;
END;
$$;


COMMENT ON COLUMN public.organization_members.deleted_at IS '员工账户软删除时间；非空表示已删除、不再出现在成员列表与登录可选组织中。';


COMMENT ON COLUMN public.organization_members.deleted_by IS '执行软删除的管理员（auth.users.id）；管理员账号删除时置 NULL。';


-- 已删除成员不再对组织成员直接读表可见（仍可通过管理/历史查询按 id 取到需要的字段）。
-- 两条 SELECT 策略都要补 deleted_at 过滤：Postgres 的 permissive 策略是 OR 关系，
-- 只改 current_org 那条时，select_self 的「当前组织」分支仍会把软删除行放出来。
DROP POLICY IF EXISTS organization_members_select_current_org ON public.organization_members;


CREATE POLICY organization_members_select_current_org ON public.organization_members FOR
SELECT
  TO authenticated USING (
    organization_id = (
      SELECT
        public.current_organization_id ()
    )
    AND deleted_at IS NULL
  );


DROP POLICY IF EXISTS organization_members_select_self ON public.organization_members;


CREATE POLICY organization_members_select_self ON public.organization_members FOR
SELECT
  TO authenticated USING (
    (
      NOT coalesce(
        (
          nullif(current_setting('request.headers', TRUE), '')::pg_catalog.jsonb
        ) ? 'x-organization-id',
        FALSE
      )
      AND user_id = (
        SELECT
          auth.uid ()
      )
      AND status = 'active'
    )
    OR (
      organization_id = (
        SELECT
          public.current_organization_id ()
      )
      AND deleted_at IS NULL
    )
  );


-- 成员列表（含邮箱与加入时间）。
-- 邮箱只给拥有 member.manage 的调用方；其余只读成员拿到 NULL（API 层会省略该字段）。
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
    CASE WHEN can_manage THEN auth_user.email ELSE NULL END,
    nullif(btrim(profile.display_name), ''),
    member.role,
    member.status,
    member.created_at
  FROM public.organization_members AS member
  JOIN auth.users AS auth_user ON auth_user.id = member.user_id
  LEFT JOIN public.profiles AS profile ON profile.id = member.user_id
  WHERE member.organization_id = requested_organization_id
    AND member.deleted_at IS NULL
  ORDER BY member.created_at ASC, member.user_id ASC;
END;
$$;


-- 单个成员详情。权限与列表一致：organization.read 可看，但邮箱同列表只给 member.manage。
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
    CASE WHEN can_manage THEN auth_user.email ELSE NULL END,
    nullif(btrim(profile.display_name), ''),
    member.role,
    member.status,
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


-- 创建/重新启用员工成员行。Auth 用户由 Worker 先用 service_role 建好再传 user_id 进来；
-- 这里只做业务表写入与权限/组织校验。若同一邮箱此前被软删除，本次可复用原行重新启用。
CREATE OR REPLACE FUNCTION public.create_organization_member_account (
  requested_organization_id uuid,
  requested_user_id uuid,
  requested_role text,
  requested_display_name text
) RETURNS TABLE (
  user_id uuid,
  role text,
  status text,
  display_name text,
  created_at timestamptz
) LANGUAGE plpgsql SECURITY DEFINER
SET
  search_path = '' AS $$
DECLARE
  caller_id uuid := (SELECT auth.uid ());
  normalized_display_name text := nullif(btrim(coalesce(requested_display_name, '')), '');
  existing_row public.organization_members%ROWTYPE;
  member_row public.organization_members%ROWTYPE;
  was_deleted boolean := false;
  resolved_display_name text;
BEGIN
  IF caller_id IS NULL
    OR requested_organization_id IS DISTINCT FROM (SELECT public.current_organization_id ())
    OR NOT (SELECT public.has_permission ('member.manage')) THEN
    RAISE EXCEPTION 'Membership management is not permitted' USING ERRCODE = '42501';
  END IF;

  IF requested_role IS NULL
    OR requested_role NOT IN ('admin', 'operator', 'finance', 'sales', 'departure') THEN
    RAISE EXCEPTION 'Invalid member account' USING ERRCODE = '22023';
  END IF;

  IF normalized_display_name IS NOT NULL AND length(normalized_display_name) > 40 THEN
    RAISE EXCEPTION 'Display name is too long' USING ERRCODE = '22023';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM auth.users AS auth_user WHERE auth_user.id = requested_user_id
  ) THEN
    RAISE EXCEPTION 'Member not found' USING ERRCODE = 'P0002';
  END IF;

  PERFORM organization.id
  FROM public.organizations AS organization
  WHERE organization.id = requested_organization_id
  FOR UPDATE;

  SELECT * INTO existing_row
  FROM public.organization_members AS member
  WHERE member.organization_id = requested_organization_id
    AND member.user_id = requested_user_id
  FOR UPDATE;

  IF existing_row.id IS NOT NULL THEN
    IF existing_row.deleted_at IS NULL THEN
      RAISE EXCEPTION 'Member already exists' USING ERRCODE = '23505';
    END IF;
    was_deleted := true;
    UPDATE public.organization_members AS member
    SET
      role = requested_role,
      status = 'active',
      deleted_at = NULL,
      deleted_by = NULL,
      created_at = now()
    WHERE member.id = existing_row.id
    RETURNING * INTO member_row;
  ELSE
    INSERT INTO public.organization_members (organization_id, user_id, role, status)
    VALUES (requested_organization_id, requested_user_id, requested_role, 'active')
    RETURNING * INTO member_row;
  END IF;

  IF normalized_display_name IS NOT NULL THEN
    INSERT INTO public.profiles AS profile (id, display_name)
    VALUES (requested_user_id, normalized_display_name)
    ON CONFLICT (id) DO UPDATE
    SET display_name = excluded.display_name, updated_at = now();
  END IF;

  SELECT nullif(btrim(profile.display_name), '')
  INTO resolved_display_name
  FROM public.profiles AS profile
  WHERE profile.id = requested_user_id;

  PERFORM public.write_audit (
    'member.account_created',
    'organization_member',
    member_row.id,
    pg_catalog.jsonb_build_object(
      'role', requested_role,
      'userId', requested_user_id,
      'reactivated', was_deleted
    )
  );

  RETURN QUERY
  SELECT
    member_row.user_id,
    member_row.role,
    member_row.status,
    resolved_display_name,
    member_row.created_at;
END;
$$;


-- 邮箱已存在时查「这个邮箱是不是本组织此前软删除的员工、且没有其他组织的有效成员关系」。
-- 只有满足这两个条件才允许 Worker 复用旧 auth 用户并重置其密码；否则回空由 API 报
-- MEMBER_EMAIL_IN_USE，既避免抢用其他公司账号，也避免泄露别人账号是否存在。
CREATE OR REPLACE FUNCTION public.find_reclaimable_member_account (
  requested_organization_id uuid,
  requested_email text
) RETURNS TABLE (user_id uuid) LANGUAGE plpgsql STABLE SECURITY DEFINER
SET
  search_path = '' AS $$
DECLARE
  normalized_email text := lower(btrim(coalesce(requested_email, '')));
BEGIN
  IF (SELECT auth.uid ()) IS NULL
    OR requested_organization_id IS DISTINCT FROM (SELECT public.current_organization_id ())
    OR NOT (SELECT public.has_permission ('member.manage')) THEN
    RAISE EXCEPTION 'Membership management is not permitted' USING ERRCODE = '42501';
  END IF;

  IF normalized_email = '' THEN
    RETURN;
  END IF;

  RETURN QUERY
  SELECT auth_user.id
  FROM auth.users AS auth_user
  JOIN public.organization_members AS member
    ON member.user_id = auth_user.id
    AND member.organization_id = requested_organization_id
    AND member.deleted_at IS NOT NULL
  WHERE lower(btrim(auth_user.email)) = normalized_email
    AND NOT EXISTS (
      SELECT 1
      FROM public.organization_members AS other
      WHERE other.user_id = auth_user.id
        AND other.deleted_at IS NULL
    )
  LIMIT 1;
END;
$$;


-- 软删除员工成员。与停用的区别：deleted_at 非空后列表/详情/编辑都视为不存在，
-- 只有同邮箱重新创建才会复用原成员行（保留历史业务引用）。
CREATE OR REPLACE FUNCTION public.soft_delete_organization_member (
  requested_organization_id uuid,
  requested_user_id uuid
) RETURNS TABLE (user_id uuid, status text, deleted_at timestamptz) LANGUAGE plpgsql SECURITY DEFINER
SET
  search_path = '' AS $$
DECLARE
  caller_id uuid := (SELECT auth.uid ());
  target public.organization_members%ROWTYPE;
  deleted_time timestamptz := now();
BEGIN
  IF caller_id IS NULL
    OR requested_organization_id IS DISTINCT FROM (SELECT public.current_organization_id ())
    OR NOT (SELECT public.has_permission ('member.manage')) THEN
    RAISE EXCEPTION 'Membership management is not permitted' USING ERRCODE = '42501';
  END IF;

  IF requested_user_id = caller_id THEN
    RAISE EXCEPTION 'You cannot delete your own account' USING ERRCODE = '23514';
  END IF;

  PERFORM organization.id
  FROM public.organizations AS organization
  WHERE organization.id = requested_organization_id
  FOR UPDATE;

  SELECT * INTO target
  FROM public.organization_members AS member
  WHERE member.organization_id = requested_organization_id
    AND member.user_id = requested_user_id
  FOR UPDATE;

  IF target.id IS NULL OR target.deleted_at IS NOT NULL THEN
    RAISE EXCEPTION 'Member not found' USING ERRCODE = 'P0002';
  END IF;

  IF target.role = 'admin' AND target.status = 'active'
    AND (
      SELECT count(*)
      FROM public.organization_members AS member
      WHERE member.organization_id = requested_organization_id
        AND member.role = 'admin'
        AND member.status = 'active'
        AND member.deleted_at IS NULL
    ) <= 1 THEN
    RAISE EXCEPTION 'Organization must retain an active admin' USING ERRCODE = '23514';
  END IF;

  UPDATE public.organization_members AS member
  SET status = 'disabled', deleted_at = deleted_time, deleted_by = caller_id
  WHERE member.id = target.id;

  PERFORM public.write_audit (
    'member.deleted',
    'organization_member',
    target.id,
    pg_catalog.jsonb_build_object('role', target.role, 'userId', requested_user_id)
  );

  RETURN QUERY SELECT requested_user_id, 'disabled'::text, deleted_time;
END;
$$;


-- 重置密码成功后的审计落点。Worker 先校验目标成员属于本组织且未删除，调用 Auth Admin 改密成功后
-- 再调用本函数记录一条 member.password_reset（metadata 里绝不写密码）。
CREATE OR REPLACE FUNCTION public.record_member_password_reset (
  requested_organization_id uuid,
  requested_user_id uuid
) RETURNS void LANGUAGE plpgsql SECURITY DEFINER
SET
  search_path = '' AS $$
DECLARE
  caller_id uuid := (SELECT auth.uid ());
  target_member_id uuid;
BEGIN
  IF caller_id IS NULL
    OR requested_organization_id IS DISTINCT FROM (SELECT public.current_organization_id ())
    OR NOT (SELECT public.has_permission ('member.manage')) THEN
    RAISE EXCEPTION 'Membership management is not permitted' USING ERRCODE = '42501';
  END IF;

  SELECT member.id INTO target_member_id
  FROM public.organization_members AS member
  WHERE member.organization_id = requested_organization_id
    AND member.user_id = requested_user_id
    AND member.deleted_at IS NULL;

  IF target_member_id IS NULL THEN
    RAISE EXCEPTION 'Member not found' USING ERRCODE = 'P0002';
  END IF;

  PERFORM public.write_audit (
    'member.password_reset',
    'organization_member',
    target_member_id,
    '{}'::jsonb
  );
END;
$$;


-- 更新成员：软删除的成员不再允许改岗/启停；保留最后一名启用管理员的规则。
CREATE OR REPLACE FUNCTION public.update_organization_member (
  requested_organization_id uuid,
  requested_user_id uuid,
  requested_role text,
  requested_status text
) RETURNS TABLE (
  user_id uuid,
  member_role text,
  member_status text
) LANGUAGE plpgsql SECURITY DEFINER
SET
  search_path = '' AS $$
DECLARE
  caller_id uuid := (SELECT auth.uid ());
  previous_role text;
  previous_status text;
  previous_deleted_at timestamptz;
BEGIN
  IF caller_id IS NULL
    OR requested_organization_id IS DISTINCT FROM (SELECT public.current_organization_id ())
    OR NOT (SELECT public.has_permission ('member.manage')) THEN
    RAISE EXCEPTION 'Membership management is not permitted' USING ERRCODE = '42501';
  END IF;

  IF requested_role IS NULL
    OR requested_role NOT IN ('admin', 'operator', 'finance', 'sales', 'departure')
    OR requested_status IS NULL
    OR requested_status NOT IN ('active', 'disabled') THEN
    RAISE EXCEPTION 'Invalid member update' USING ERRCODE = '22023';
  END IF;

  PERFORM organization.id
  FROM public.organizations AS organization
  WHERE organization.id = requested_organization_id
  FOR UPDATE;

  SELECT role, status, deleted_at
  INTO previous_role, previous_status, previous_deleted_at
  FROM public.organization_members
  WHERE organization_id = requested_organization_id
    AND organization_members.user_id = requested_user_id
  FOR UPDATE;

  IF previous_role IS NULL OR previous_deleted_at IS NOT NULL THEN
    RAISE EXCEPTION 'Member not found' USING ERRCODE = 'P0002';
  END IF;

  IF previous_role = 'admin' AND previous_status = 'active'
    AND (requested_role <> 'admin' OR requested_status <> 'active')
    AND (
      SELECT count(*)
      FROM public.organization_members AS member
      WHERE member.organization_id = requested_organization_id
        AND member.role = 'admin'
        AND member.status = 'active'
        AND member.deleted_at IS NULL
    ) <= 1 THEN
    RAISE EXCEPTION 'Organization must retain an active admin' USING ERRCODE = '23514';
  END IF;

  UPDATE public.organization_members AS member
  SET role = requested_role, status = requested_status
  WHERE member.organization_id = requested_organization_id
    AND member.user_id = requested_user_id;

  INSERT INTO public.audit_events (organization_id, actor_id, action, entity_type, entity_id, metadata)
  SELECT
    requested_organization_id,
    caller_id,
    CASE WHEN previous_role <> requested_role THEN 'member.role_changed' ELSE 'member.status_changed' END,
    'organization_member',
    member.id,
    jsonb_build_object('role', requested_role, 'status', requested_status)
  FROM public.organization_members AS member
  WHERE member.organization_id = requested_organization_id
    AND member.user_id = requested_user_id;

  RETURN QUERY SELECT requested_user_id, requested_role, requested_status;
END;
$$;


-- 修改他人昵称：软删除成员视为不存在。
CREATE OR REPLACE FUNCTION public.set_member_display_name (
  requested_organization_id uuid,
  requested_user_id uuid,
  requested_display_name text
) RETURNS TABLE (user_id uuid, display_name text) LANGUAGE plpgsql SECURITY DEFINER
SET
  search_path = '' AS $$
DECLARE
  caller_id uuid := (SELECT auth.uid ());
  normalized text := nullif(btrim(coalesce(requested_display_name, '')), '');
BEGIN
  IF caller_id IS NULL
    OR requested_organization_id IS DISTINCT FROM (SELECT public.current_organization_id ())
    OR NOT (SELECT public.has_permission ('member.manage')) THEN
    RAISE EXCEPTION 'Membership management is not permitted' USING ERRCODE = '42501';
  END IF;

  IF normalized IS NOT NULL AND length(normalized) > 40 THEN
    RAISE EXCEPTION 'Display name is too long' USING ERRCODE = '22023';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM public.organization_members AS member
    WHERE member.organization_id = requested_organization_id
      AND member.user_id = requested_user_id
      AND member.deleted_at IS NULL
  ) THEN
    RAISE EXCEPTION 'Member not found' USING ERRCODE = 'P0002';
  END IF;

  INSERT INTO public.profiles AS profile (id, display_name)
  VALUES (requested_user_id, normalized)
  ON CONFLICT (id) DO UPDATE
  SET display_name = excluded.display_name, updated_at = now();

  RETURN QUERY SELECT requested_user_id, normalized;
END;
$$;


-- 接受邀请时若该用户此前在本组织被软删除，重新激活并清空删除标记。
CREATE OR REPLACE FUNCTION public.accept_organization_invitation (requested_invitation_id uuid) RETURNS TABLE (organization_id uuid, membership_role text) LANGUAGE plpgsql SECURITY DEFINER
SET
  search_path = '' AS $$
DECLARE
  caller_id uuid := (SELECT auth.uid ());
  caller_email text;
  invitation public.organization_invitations%ROWTYPE;
BEGIN
  IF caller_id IS NULL THEN
    RAISE EXCEPTION 'Authentication is required' USING ERRCODE = '28000';
  END IF;

  SELECT lower(btrim(auth_user.email))
  INTO caller_email
  FROM auth.users AS auth_user
  WHERE auth_user.id = caller_id
    AND auth_user.email_confirmed_at IS NOT NULL;

  IF caller_email IS NULL THEN
    RAISE EXCEPTION 'A verified email is required' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO invitation
  FROM public.organization_invitations
  WHERE id = requested_invitation_id
  FOR UPDATE;

  IF invitation.id IS NULL
    OR invitation.status <> 'pending'
    OR invitation.expires_at <= now()
    OR invitation.normalized_email <> caller_email THEN
    RAISE EXCEPTION 'Invitation is unavailable' USING ERRCODE = '42501';
  END IF;

  INSERT INTO public.organization_members (organization_id, user_id, role, status)
  VALUES (invitation.organization_id, caller_id, invitation.role, 'active')
  ON CONFLICT ON CONSTRAINT organization_members_organization_id_user_id_key DO UPDATE
  SET role = EXCLUDED.role, status = 'active', deleted_at = NULL, deleted_by = NULL;

  UPDATE public.organization_invitations
  SET status = 'accepted', accepted_by = caller_id, accepted_at = now()
  WHERE id = invitation.id;

  INSERT INTO public.audit_events (organization_id, actor_id, action, entity_type, entity_id)
  VALUES (
    invitation.organization_id,
    caller_id,
    'member.invitation_accepted',
    'organization_invitation',
    invitation.id
  );

  RETURN QUERY SELECT invitation.organization_id, invitation.role;
END;
$$;


REVOKE ALL ON FUNCTION public.list_organization_member_accounts (uuid),
public.get_organization_member_account (uuid, uuid),
public.create_organization_member_account (uuid, uuid, text, text),
public.find_reclaimable_member_account (uuid, text),
public.soft_delete_organization_member (uuid, uuid),
public.record_member_password_reset (uuid, uuid)
FROM
  public,
  anon;


GRANT
EXECUTE ON FUNCTION public.list_organization_member_accounts (uuid),
public.get_organization_member_account (uuid, uuid),
public.create_organization_member_account (uuid, uuid, text, text),
public.find_reclaimable_member_account (uuid, text),
public.soft_delete_organization_member (uuid, uuid),
public.record_member_password_reset (uuid, uuid) TO authenticated,
service_role;