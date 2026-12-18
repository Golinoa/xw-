-- 补 organization_invitations.accepted_at。
--
-- 20261218000001 的 list_organization_invitations 引用了 accepted_at，而这张表从来没有这一列：
-- 接受邀请只写 accepted_by，没有时间戳。函数的列引用在 CREATE FUNCTION 时不会校验，
-- 于是「建函数成功、第一次调用报 42703」，线上探针直接撞出来。
-- 修法分两步：先把列补上并回填（能用审计事件补的就补，补不到留 NULL），
-- 再把接受邀请的 RPC 改成同时写时间、把列表函数重建成引用真实列。

ALTER TABLE public.organization_invitations
ADD COLUMN IF NOT EXISTS accepted_at timestamptz;


-- 回填：接受邀请时写了审计事件 member.invitation_accepted（entity_id = 邀请 id），
-- 那是唯一可回溯的时间来源；没有审计记录的旧邀请留 NULL，界面显示「接受时间未知」。
UPDATE public.organization_invitations AS invitation
SET
  accepted_at = event.created_at
FROM (
  SELECT
    audit.entity_id,
    min(audit.created_at) AS created_at
  FROM public.audit_events AS audit
  WHERE
    audit.action = 'member.invitation_accepted'
    AND audit.entity_id IS NOT NULL
  GROUP BY
    audit.entity_id
) AS event
WHERE
  event.entity_id = invitation.id
  AND invitation.status = 'accepted'
  AND invitation.accepted_at IS NULL;


CREATE OR REPLACE FUNCTION public.accept_organization_invitation (requested_invitation_id uuid) RETURNS TABLE (organization_id uuid, membership_role text) LANGUAGE plpgsql SECURITY DEFINER
SET
  search_path = '' AS $$
DECLARE
  caller_id uuid := (SELECT auth.uid());
  caller_email text;
  invitation public.organization_invitations%ROWTYPE;
BEGIN
  IF caller_id IS NULL THEN
    RAISE EXCEPTION 'Authentication is required' USING ERRCODE = '28000';
  END IF;
  SELECT lower(btrim(auth_user.email)) INTO caller_email
  FROM auth.users AS auth_user
  WHERE auth_user.id = caller_id AND auth_user.email_confirmed_at IS NOT NULL;
  IF caller_email IS NULL THEN
    RAISE EXCEPTION 'A verified email is required' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO invitation FROM public.organization_invitations
  WHERE id = requested_invitation_id FOR UPDATE;
  IF invitation.id IS NULL OR invitation.status <> 'pending' OR invitation.expires_at <= now()
    OR invitation.normalized_email <> caller_email THEN
    RAISE EXCEPTION 'Invitation is unavailable' USING ERRCODE = '42501';
  END IF;

  INSERT INTO public.organization_members (organization_id, user_id, role, status)
  VALUES (invitation.organization_id, caller_id, invitation.role, 'active')
  ON CONFLICT ON CONSTRAINT organization_members_organization_id_user_id_key DO UPDATE
    SET role = EXCLUDED.role, status = 'active';
  -- accepted_at 与 status 同一条 UPDATE 写：分两条会出现「已接受但没时间」的中间态，
  -- 而邀请列表正是按这个时间显示「谁什么时候进来的」。
  UPDATE public.organization_invitations
  SET status = 'accepted', accepted_by = caller_id, accepted_at = now()
  WHERE id = invitation.id;
  INSERT INTO public.audit_events (organization_id, actor_id, action, entity_type, entity_id)
  VALUES (invitation.organization_id, caller_id, 'member.invitation_accepted', 'organization_invitation', invitation.id);
  RETURN QUERY SELECT invitation.organization_id, invitation.role;
END;
$$;


CREATE OR REPLACE FUNCTION public.list_organization_invitations (requested_organization_id uuid) RETURNS TABLE (invitation_id uuid, invitation_email text, invitation_role text, invitation_status text, invitation_expires_at timestamptz, invitation_created_at timestamptz, invitation_accepted_at timestamptz, invited_by_name text) LANGUAGE plpgsql STABLE SECURITY DEFINER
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
    AND invitation.status IN ('pending', 'accepted')
  ORDER BY invitation.created_at DESC;
END;
$$;


REVOKE ALL ON FUNCTION public.accept_organization_invitation (uuid) FROM public, anon;
REVOKE ALL ON FUNCTION public.list_organization_invitations (uuid) FROM public, anon;

GRANT
EXECUTE ON FUNCTION public.accept_organization_invitation (uuid),
public.list_organization_invitations (uuid) TO authenticated,
service_role;
