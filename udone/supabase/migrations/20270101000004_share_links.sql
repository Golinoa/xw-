-- 对外分享链接（M1 / owner 决策 3 简化方案 / B6 / H4 / M8）。
--
-- 简化口径：无访问码、不强制过期（expires_at 默认 NULL）、只记 view_count + last_viewed_at；
-- 不做登录/微信授权、不记录 openid 或用户身份。
-- resolve_share_link 只 GRANT 给 service_role（公开端点由 API 用 service_role 调用，
-- 避免 authenticated 经 PostgREST 直调绕过服务端裁剪与限流）。

CREATE TABLE public.share_links (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations (id) ON DELETE RESTRICT,
  token text NOT NULL CHECK (length(token) = 43),
  entity_type text NOT NULL CHECK (entity_type IN ('route', 'order')),
  entity_id uuid NOT NULL,
  options jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (pg_catalog.jsonb_typeof(options) = 'object'),
  expires_at timestamptz,
  revoked_at timestamptz,
  view_count bigint NOT NULL DEFAULT 0 CHECK (view_count >= 0),
  last_viewed_at timestamptz,
  created_by uuid NOT NULL DEFAULT auth.uid() REFERENCES auth.users (id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT share_links_token_key UNIQUE (token)
);

CREATE INDEX share_links_entity_idx
  ON public.share_links (organization_id, entity_type, entity_id);

CREATE INDEX share_links_expires_idx
  ON public.share_links (expires_at)
  WHERE revoked_at IS NULL AND expires_at IS NOT NULL;

ALTER TABLE public.share_links ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.share_links FROM public, anon, authenticated;

GRANT SELECT ON public.share_links TO authenticated;

-- 读：同组织 + 按 entity_type 走宿主权限与数据范围（H4：销售读不到他人订单的 token）。
CREATE POLICY share_links_select_reader ON public.share_links FOR
SELECT
  TO authenticated USING (
    organization_id = (
      SELECT
        public.current_organization_id ()
    )
    AND (
      (
        entity_type = 'route'
        AND (
          SELECT
            public.has_permission ('route.read')
        )
        AND EXISTS (
          SELECT
            1
          FROM
            public.routes AS route
          WHERE
            route.id = share_links.entity_id
            AND route.organization_id = share_links.organization_id
            AND route.deleted_at IS NULL
        )
      )
      OR (
        entity_type = 'order'
        AND (
          SELECT
            public.has_permission ('order.read')
        )
        AND EXISTS (
          SELECT
            1
          FROM
            public.orders AS orders
          WHERE
            orders.id = share_links.entity_id
            AND orders.organization_id = share_links.organization_id
            AND orders.deleted_at IS NULL
        )
      )
    )
  );

CREATE OR REPLACE FUNCTION public.create_share_link (
  p_entity_type text,
  p_entity_id uuid,
  p_options jsonb DEFAULT '{}'::jsonb,
  p_expires_at timestamptz DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET
  search_path = '' AS $$
declare
  current_org_id uuid := public.current_organization_id ();
  actor_id uuid := (SELECT auth.uid ());
  required_permission text;
  generated_token text;
  new_link public.share_links%rowtype;
begin
  if current_org_id is null or actor_id is null then
    return jsonb_build_object('status', 'organization_required');
  end if;

  if p_entity_type not in ('route', 'order') then
    return jsonb_build_object('status', 'invalid_entity_type');
  end if;

  required_permission := case when p_entity_type = 'route' then 'route.write' else 'order.write' end;

  if not (SELECT public.has_permission (required_permission)) then
    return jsonb_build_object('status', 'permission_denied');
  end if;

  if p_entity_type = 'route' then
    if not exists (
      select 1 from public.routes as route
      where route.id = p_entity_id
        and route.organization_id = current_org_id
        and route.deleted_at is null
    ) then
      return jsonb_build_object('status', 'entity_not_found');
    end if;
  else
    if not exists (
      select 1 from public.orders as orders
      where orders.id = p_entity_id
        and orders.organization_id = current_org_id
        and orders.deleted_at is null
        and (
          public.current_data_scope () = 'all'
          or coalesce(orders.sales_owner_id, orders.created_by) = actor_id
        )
    ) then
      return jsonb_build_object('status', 'entity_not_found');
    end if;
  end if;

  if p_options is null or pg_catalog.jsonb_typeof(p_options) <> 'object' then
    return jsonb_build_object('status', 'invalid_options');
  end if;

  if exists (
    select 1 from pg_catalog.jsonb_object_keys(p_options) as option_key
    where option_key not in ('showPrice', 'showContact', 'showImages', 'showDescriptions')
  ) then
    return jsonb_build_object('status', 'invalid_options');
  end if;

  if p_expires_at is not null and p_expires_at <= now() then
    return jsonb_build_object('status', 'invalid_expires_at');
  end if;

  generated_token := pg_catalog.substr(
    pg_catalog.replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''),
    1,
    43
  );

  insert into public.share_links (
    organization_id, token, entity_type, entity_id, options, expires_at, created_by
  ) values (
    current_org_id, generated_token, p_entity_type, p_entity_id,
    coalesce(p_options, '{}'::jsonb), p_expires_at, actor_id
  ) returning * into new_link;

  return jsonb_build_object(
    'status', 'created',
    'link_id', new_link.id,
    'token', new_link.token,
    'entity_type', new_link.entity_type,
    'entity_id', new_link.entity_id,
    'options', new_link.options,
    'expires_at', new_link.expires_at,
    'created_at', new_link.created_at
  );
end;
$$;

CREATE OR REPLACE FUNCTION public.revoke_share_link (p_link_id uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET
  search_path = '' AS $$
declare
  current_org_id uuid := public.current_organization_id ();
  actor_id uuid := (SELECT auth.uid ());
  target_link public.share_links%rowtype;
  required_permission text;
begin
  if current_org_id is null or actor_id is null then
    return jsonb_build_object('status', 'organization_required');
  end if;

  select * into target_link
  from public.share_links as link
  where link.id = p_link_id
    and link.organization_id = current_org_id
  for update;

  if not found then
    return jsonb_build_object('status', 'not_found');
  end if;

  required_permission := case
    when target_link.entity_type = 'route' then 'route.write'
    else 'order.write'
  end;

  if not (SELECT public.has_permission (required_permission)) then
    return jsonb_build_object('status', 'permission_denied');
  end if;

  if target_link.entity_type = 'order'
    and public.current_data_scope () <> 'all'
    and not exists (
      select 1 from public.orders as orders
      where orders.id = target_link.entity_id
        and orders.organization_id = current_org_id
        and coalesce(orders.sales_owner_id, orders.created_by) = actor_id
    ) then
    return jsonb_build_object('status', 'not_found');
  end if;

  update public.share_links as link
  set revoked_at = coalesce(link.revoked_at, now()), updated_at = now()
  where link.id = p_link_id;

  return jsonb_build_object('status', 'revoked', 'link_id', p_link_id);
end;
$$;

-- 公开读取 + 计数（只 GRANT service_role）。
-- 60 秒内重复访问只读不写，降低公开无鉴权写放大；API 层另设限流桶。
CREATE OR REPLACE FUNCTION public.resolve_share_link (p_token text) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET
  search_path = '' AS $$
declare
  target_link public.share_links%rowtype;
  host_valid boolean := false;
  current_view_count bigint;
begin
  select * into target_link
  from public.share_links as link
  where link.token = p_token;

  if not found or target_link.revoked_at is not null then
    return jsonb_build_object('status', 'not_found');
  end if;

  if target_link.expires_at is not null and target_link.expires_at <= now() then
    return jsonb_build_object('status', 'not_found');
  end if;

  if target_link.entity_type = 'route' then
    host_valid := exists (
      select 1 from public.routes as route
      where route.id = target_link.entity_id
        and route.organization_id = target_link.organization_id
        and route.deleted_at is null
        and route.is_active
    );
  else
    host_valid := exists (
      select 1 from public.orders as orders
      where orders.id = target_link.entity_id
        and orders.organization_id = target_link.organization_id
        and orders.deleted_at is null
    );
  end if;

  if not host_valid then
    return jsonb_build_object('status', 'not_found');
  end if;

  update public.share_links as link
  set
    view_count = link.view_count + 1,
    last_viewed_at = now(),
    updated_at = now()
  where link.id = target_link.id
    and (
      link.last_viewed_at is null
      or link.last_viewed_at < now() - interval '60 seconds'
    );

  select link.view_count into current_view_count
  from public.share_links as link
  where link.id = target_link.id;

  return jsonb_build_object(
    'status', 'ok',
    'link_id', target_link.id,
    'organization_id', target_link.organization_id,
    'entity_type', target_link.entity_type,
    'entity_id', target_link.entity_id,
    'options', target_link.options,
    'expires_at', target_link.expires_at,
    'view_count', current_view_count
  );
end;
$$;

REVOKE ALL ON FUNCTION public.create_share_link (text, uuid, jsonb, timestamptz) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.revoke_share_link (uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.resolve_share_link (text) FROM PUBLIC, anon, authenticated;

GRANT
EXECUTE ON FUNCTION public.create_share_link (text, uuid, jsonb, timestamptz) TO authenticated,
service_role;

GRANT
EXECUTE ON FUNCTION public.revoke_share_link (uuid) TO authenticated,
service_role;

GRANT
EXECUTE ON FUNCTION public.resolve_share_link (text) TO service_role;
