-- 修复审计 request_id 泄漏：public.write_audit() 旧实现把 current_setting('request.headers')
-- 整段写进 request_id，PostgREST 的 request headers 含 authorization: Bearer <JWT>，
-- 登录态操作留下的每条审计都带明文 token。request_id 只需要可关联的短标识，
-- 这里改从 headers JSON 里取 sb-request-id（PostgREST/Supabase 提供的请求 ID），
-- 没有则回退到 x-request-id，再没有留 NULL；并对旧数据中存了 JSON 的整段做脱敏清理。
CREATE OR REPLACE FUNCTION public.audit_request_id () RETURNS text LANGUAGE sql STABLE
SET
  search_path = '' AS $$
  SELECT CASE
    WHEN nullif(current_setting('request.headers', TRUE), '') IS NULL THEN NULL
    WHEN pg_catalog.strpos(current_setting('request.headers', TRUE), '"sb-request-id":') > 0 THEN pg_catalog.left(
      pg_catalog.split_part(
        pg_catalog.split_part(current_setting('request.headers', TRUE), '"sb-request-id":', 2),
        '"',
        2
      ),
      128
    )
    WHEN pg_catalog.strpos(current_setting('request.headers', TRUE), '"x-request-id":') > 0 THEN pg_catalog.left(
      pg_catalog.split_part(
        pg_catalog.split_part(current_setting('request.headers', TRUE), '"x-request-id":', 2),
        '"',
        2
      ),
      128
    )
    ELSE NULL
  END;
$$;

CREATE OR REPLACE FUNCTION public.write_audit (
  requested_action text,
  requested_entity_type text DEFAULT NULL,
  requested_entity_id uuid DEFAULT NULL,
  requested_metadata jsonb DEFAULT '{}'::jsonb
) RETURNS void LANGUAGE plpgsql SECURITY DEFINER
SET
  search_path = '' AS $$
DECLARE
  current_org_id uuid := public.current_organization_id ();
BEGIN
  IF current_org_id IS NULL THEN
    RETURN;
  END IF;

  INSERT INTO public.audit_events (
    organization_id, actor_id, action, entity_type, entity_id,
    request_id, metadata, ip_summary, device_summary
  ) VALUES (
    current_org_id,
    (SELECT auth.uid ()),
    requested_action,
    requested_entity_type,
    requested_entity_id,
    public.audit_request_id (),
    COALESCE(requested_metadata, '{}'::jsonb),
    public.audit_ip_summary (),
    public.audit_device_summary ()
  );
END;
$$;

-- 历史污染清理：只把看起来是 headers JSON 的 request_id 换成其中的 sb-request-id，
-- 解析不出就置 NULL，绝不把 token 留在审计表里。
UPDATE public.audit_events
SET request_id = CASE
  WHEN request_id LIKE '{%"sb-request-id":%' THEN pg_catalog.left(
    pg_catalog.split_part(pg_catalog.split_part(request_id, '"sb-request-id":', 2), '"', 2),
    128
  )
  ELSE NULL
END
WHERE request_id LIKE '{%' AND pg_catalog.strpos(request_id, '"authorization":') > 0;

COMMENT ON FUNCTION public.audit_request_id () IS '从请求头提取不含 token 的 sb-request-id/x-request-id；审计专用。';