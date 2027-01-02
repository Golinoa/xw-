-- 对外分享 M5：读策略放宽 + 订单 cancelled 失效 + 不计数校验入口。
--
-- 对应设计 §2.7 / §4.2 / §5 M5 / §8.2 P2-13、P2-16：
--   1. share_links 的 SELECT 策略按宿主归属收敛，但不再用宿主 deleted_at IS NULL
--      把软删宿主上的分享行隐藏掉——否则管理端看不到也撤销不了（P2-13）。
--      订单行仍按 order.read + dataScope（own 只允许 coalesce(sales_owner_id,created_by)=auth.uid()）。
--   2. resolve_share_link 增加订单状态判定：cancelled → not_found → 公开端点 404。
--   3. 新增 verify_share_link(p_token)：与 resolve 同一套有效性校验，但不写 view_count /
--      last_viewed_at，供公开图片代理使用，避免加载图片被计成一次访问。
--   4. token 生成沿用 20270101000004_share_links.sql 的 43 字符小写十六进制实现
--      （两段 uuid 去连字符后截 43 位，约 172 bit 熵），与现有 RPC/CHECK 对齐。
--
-- 计数节流：同一 token 距 last_viewed_at 不足 60 秒时只读不写。

-- P2-13 宿主归属判定：SECURITY DEFINER 绕过 orders 自身 SELECT 策略的 deleted_at IS NULL，
-- 否则软删订单上的分享行仍会被 RLS 隐藏而无法列出/撤销。
-- 订单 own 口径：coalesce(sales_owner_id, created_by) = auth.uid()；all 可读全部本组织订单。
CREATE OR REPLACE FUNCTION public.share_link_host_exists (
  p_entity_type text,
  p_entity_id uuid,
  p_organization_id uuid
) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER
SET
  search_path = '' AS $$
  select case
    when p_entity_type = 'route' then exists (
      select 1 from public.routes as route
      where route.id = p_entity_id
        and route.organization_id = p_organization_id
    )
    when p_entity_type = 'order' then exists (
      select 1 from public.orders as orders
      where orders.id = p_entity_id
        and orders.organization_id = p_organization_id
        and (
          public.current_data_scope () = 'all'
          or coalesce(orders.sales_owner_id, orders.created_by) = (select auth.uid ())
        )
    )
    else false
  end;
$$;

REVOKE ALL ON FUNCTION public.share_link_host_exists (text, uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.share_link_host_exists (text, uuid, uuid) TO authenticated;

-- P2-13：重建读策略（先 DROP 以替换 0004 中隐藏软删宿主的版本）。
DROP POLICY IF EXISTS share_links_select_reader ON public.share_links;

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
        AND public.share_link_host_exists ('route', entity_id, organization_id)
      )
      OR (
        entity_type = 'order'
        AND (
          SELECT
            public.has_permission ('order.read')
        )
        AND public.share_link_host_exists ('order', entity_id, organization_id)
      )
    )
  );

-- 公开读取 + 计数（只 GRANT service_role）。签名不变，原地替换逻辑。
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
        and orders.status <> 'cancelled'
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
    'view_count', current_view_count,
    'last_viewed_at', (
      select link.last_viewed_at from public.share_links as link where link.id = target_link.id
    )
  );
end;
$$;

-- 不计数校验入口（图片代理等派生资源使用）：校验口径与 resolve 完全一致，不写计数。
CREATE OR REPLACE FUNCTION public.verify_share_link (p_token text) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET
  search_path = '' AS $$
declare
  target_link public.share_links%rowtype;
  host_valid boolean := false;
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
        and orders.status <> 'cancelled'
    );
  end if;

  if not host_valid then
    return jsonb_build_object('status', 'not_found');
  end if;

  return jsonb_build_object(
    'status', 'ok',
    'link_id', target_link.id,
    'organization_id', target_link.organization_id,
    'entity_type', target_link.entity_type,
    'entity_id', target_link.entity_id,
    'options', target_link.options,
    'expires_at', target_link.expires_at,
    'view_count', target_link.view_count,
    'last_viewed_at', target_link.last_viewed_at
  );
end;
$$;

REVOKE ALL ON FUNCTION public.resolve_share_link (text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.verify_share_link (text) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.resolve_share_link (text) TO service_role;
GRANT EXECUTE ON FUNCTION public.verify_share_link (text) TO service_role;
