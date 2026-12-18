-- 成员显示名（昵称）与邀请可见性、服务有效期读取。
--
-- 动机（真实反馈）：
--   1. 用户管理里「调整成员」只能改角色/状态，昵称没法改；而成员列表在没有
--      显示名时退回用户 ID 前 8 位，第二行就显示成 fd6a4bad…，看起来像坏数据。
--   2. 邀请建完就没了痕迹：没有列表、没法重发、没法撤销，管理员看不到自己在等谁接受。
--   3. 侧栏「有效期至」原来写死在组件里（EXPIRY_DATE = '2026-12-14'），必须落到真实数据。
--
-- 服务有效期的数据源是运营侧的订阅：ops.tenant_mappings.udone_organization_id 指向本组织，
-- customer_id 指向商业客户，ops.subscriptions.ends_on 就是合同约定的到期日。
-- 没绑定映射（还没开通）或没有任何订阅时返回 NULL，由前端显示「未设置」——不猜、不写死。

CREATE OR REPLACE FUNCTION public.set_self_display_name (requested_display_name text)
RETURNS TABLE (display_name text) LANGUAGE plpgsql SECURITY DEFINER
SET
  search_path = '' AS $$
DECLARE
  caller_id uuid := (SELECT auth.uid());
  normalized text := nullif(btrim(coalesce(requested_display_name, '')), '');
BEGIN
  IF caller_id IS NULL THEN
    RAISE EXCEPTION 'Authentication is required' USING ERRCODE = '42501';
  END IF;
  IF normalized IS NOT NULL AND length(normalized) > 40 THEN
    RAISE EXCEPTION 'Display name is too long' USING ERRCODE = '22023';
  END IF;
  INSERT INTO public.profiles AS profile (id, display_name)
  VALUES (caller_id, normalized)
  ON CONFLICT (id) DO UPDATE
  SET display_name = excluded.display_name, updated_at = now();
  RETURN QUERY SELECT normalized;
END;
$$;


CREATE OR REPLACE FUNCTION public.set_member_display_name (
  requested_organization_id uuid,
  requested_user_id uuid,
  requested_display_name text
) RETURNS TABLE (user_id uuid, display_name text) LANGUAGE plpgsql SECURITY DEFINER
SET
  search_path = '' AS $$
DECLARE
  caller_id uuid := (SELECT auth.uid());
  normalized text := nullif(btrim(coalesce(requested_display_name, '')), '');
BEGIN
  IF caller_id IS NULL OR requested_organization_id IS DISTINCT FROM (SELECT public.current_organization_id())
    OR NOT (SELECT public.has_permission('member.manage')) THEN
    RAISE EXCEPTION 'Membership management is not permitted' USING ERRCODE = '42501';
  END IF;
  IF normalized IS NOT NULL AND length(normalized) > 40 THEN
    RAISE EXCEPTION 'Display name is too long' USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.organization_members AS member
    WHERE member.organization_id = requested_organization_id AND member.user_id = requested_user_id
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


-- 邀请列表：管理员要能看到「在等谁接受」，否则邀请建完就消失在数据库里。
CREATE OR REPLACE FUNCTION public.list_organization_invitations (requested_organization_id uuid)
RETURNS TABLE (
  invitation_id uuid,
  invitation_email text,
  invitation_role text,
  invitation_status text,
  invitation_expires_at timestamptz,
  invitation_created_at timestamptz,
  invitation_accepted_at timestamptz,
  invited_by_name text
) LANGUAGE plpgsql STABLE SECURITY DEFINER
SET
  search_path = '' AS $$
BEGIN
  IF (SELECT auth.uid()) IS NULL
    OR requested_organization_id IS DISTINCT FROM (SELECT public.current_organization_id())
    OR NOT (SELECT public.has_permission('member.manage')) THEN
    RAISE EXCEPTION 'Membership management is not permitted' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY
  SELECT
    invitation.id,
    invitation.normalized_email,
    invitation.role,
    invitation.status,
    invitation.expires_at,
    invitation.created_at,
    invitation.accepted_at,
    nullif(btrim(profile.display_name), '')
  FROM public.organization_invitations AS invitation
  LEFT JOIN public.profiles AS profile ON profile.id = invitation.invited_by
  WHERE invitation.organization_id = requested_organization_id
    -- 只列还看得上眼的：pending 要跟进，accepted 是刚发生的事；revoked/expired 属于历史，别塞满列表。
    AND invitation.status IN ('pending', 'accepted')
  ORDER BY invitation.created_at DESC;
END;
$$;


CREATE OR REPLACE FUNCTION public.revoke_organization_invitation (requested_invitation_id uuid)
RETURNS TABLE (invitation_id uuid, invitation_status text) LANGUAGE plpgsql SECURITY DEFINER
SET
  search_path = '' AS $$
DECLARE
  caller_id uuid := (SELECT auth.uid());
  current_org uuid := (SELECT public.current_organization_id());
  target public.organization_invitations%ROWTYPE;
BEGIN
  IF caller_id IS NULL OR current_org IS NULL OR NOT (SELECT public.has_permission('member.manage')) THEN
    RAISE EXCEPTION 'Membership management is not permitted' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO target FROM public.organization_invitations AS invitation
  WHERE invitation.id = requested_invitation_id AND invitation.organization_id = current_org
  FOR UPDATE;
  IF target.id IS NULL THEN
    RAISE EXCEPTION 'Invitation not found' USING ERRCODE = 'P0002';
  END IF;
  IF target.status = 'accepted' THEN
    -- 已经接受就不能撤销：人已经在成员表里了，撤销邀请不会把人踢出去，只会骗管理员。
    RAISE EXCEPTION 'Invitation was already accepted' USING ERRCODE = '23514';
  END IF;
  IF target.status = 'pending' THEN
    UPDATE public.organization_invitations AS invitation
    SET status = 'revoked'
    WHERE invitation.id = requested_invitation_id;
    INSERT INTO public.audit_events (organization_id, actor_id, action, entity_type, entity_id, metadata)
    VALUES (current_org, caller_id, 'member.invitation_revoked', 'organization_invitation', target.id,
      jsonb_build_object('email', target.normalized_email, 'role', target.role));
    target.status := 'revoked';
  END IF;
  RETURN QUERY SELECT target.id, target.status;
END;
$$;


-- 重发邀请前的取数：只回邮箱与状态，权限与组织归属在这里判完。
CREATE OR REPLACE FUNCTION public.invitation_resend_target (requested_invitation_id uuid)
RETURNS TABLE (invitation_email text, invitation_status text, invitation_expires_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET
  search_path = '' AS $$
DECLARE
  current_org uuid := (SELECT public.current_organization_id());
BEGIN
  IF (SELECT auth.uid()) IS NULL OR current_org IS NULL
    OR NOT (SELECT public.has_permission('member.manage')) THEN
    RAISE EXCEPTION 'Membership management is not permitted' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY
  SELECT invitation.normalized_email, invitation.status, invitation.expires_at
  FROM public.organization_invitations AS invitation
  WHERE invitation.id = requested_invitation_id AND invitation.organization_id = current_org;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Invitation not found' USING ERRCODE = 'P0002';
  END IF;
END;
$$;


-- 当前用户的资料 + 服务有效期。有效期来自运营侧订阅（见文件头注释），没有就回 NULL。
CREATE OR REPLACE FUNCTION public.get_my_profile ()
RETURNS TABLE (
  display_name text,
  organization_name text,
  service_ends_on date,
  service_status text
) LANGUAGE plpgsql STABLE SECURITY DEFINER
SET
  search_path = '' AS $$
DECLARE
  caller_id uuid := (SELECT auth.uid());
  current_org uuid := (SELECT public.current_organization_id());
  ends_on date;
  subscription_status text;
BEGIN
  IF caller_id IS NULL OR current_org IS NULL THEN
    RAISE EXCEPTION 'Authentication is required' USING ERRCODE = '42501';
  END IF;
  -- ops 架构在自建库里可能不存在（只跑租户侧）；用 to_regclass 判，缺了就当「未开通」。
  IF to_regclass('ops.tenant_mappings') IS NOT NULL AND to_regclass('ops.subscriptions') IS NOT NULL THEN
    EXECUTE $sql$
      SELECT subscription.ends_on, subscription.status
      FROM ops.tenant_mappings AS mapping
      JOIN ops.subscriptions AS subscription ON subscription.customer_id = mapping.customer_id
      WHERE mapping.udone_organization_id = $1
        AND mapping.mapping_status = 'active'
        AND subscription.status IN ('active', 'suspended', 'expired')
      ORDER BY subscription.ends_on DESC NULLS LAST
      LIMIT 1
    $sql$ INTO ends_on, subscription_status USING current_org;
  END IF;
  RETURN QUERY
  SELECT
    (SELECT nullif(btrim(profile.display_name), '') FROM public.profiles AS profile WHERE profile.id = caller_id),
    (SELECT organization.name FROM public.organizations AS organization WHERE organization.id = current_org),
    ends_on,
    CASE
      WHEN subscription_status IS NULL THEN 'none'
      WHEN subscription_status = 'suspended' THEN 'suspended'
      WHEN subscription_status = 'expired' OR (ends_on IS NOT NULL AND ends_on < current_date) THEN 'expired'
      ELSE 'active'
    END;
END;
$$;


REVOKE ALL ON FUNCTION public.set_self_display_name (text) FROM public, anon;
REVOKE ALL ON FUNCTION public.set_member_display_name (uuid, uuid, text) FROM public, anon;
REVOKE ALL ON FUNCTION public.list_organization_invitations (uuid) FROM public, anon;
REVOKE ALL ON FUNCTION public.revoke_organization_invitation (uuid) FROM public, anon;
REVOKE ALL ON FUNCTION public.invitation_resend_target (uuid) FROM public, anon;
REVOKE ALL ON FUNCTION public.get_my_profile () FROM public, anon;


GRANT
EXECUTE ON FUNCTION public.set_self_display_name (text),
public.set_member_display_name (uuid, uuid, text),
public.list_organization_invitations (uuid),
public.revoke_organization_invitation (uuid),
public.invitation_resend_target (uuid),
public.get_my_profile () TO authenticated,
service_role;
