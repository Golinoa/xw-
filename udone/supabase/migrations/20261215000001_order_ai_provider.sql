-- AI 智能填写（R-ORDER-AI-01）：每租户一套 OpenAI 兼容模型接入配置。
--
-- 为什么单独建表而不是塞进 company_settings.data：
--   1. 里面有一列密钥密文，company_settings 是整份 jsonb 回给前端的，混进去迟早泄漏；
--   2. 读取要走 settings.manage，而 company_settings 的读取权限更宽。
--
-- 密文由 Worker 侧 AES-GCM 加密（密钥由 SUPABASE_SERVICE_ROLE_KEY 派生），数据库
-- 只存密文与末四位提示。只有服务端能解密，前端永远只看到 apiKeyHint。
CREATE TABLE IF NOT EXISTS public.organization_ai_provider (
  organization_id uuid PRIMARY KEY REFERENCES public.organizations (id) ON DELETE CASCADE,
  enabled boolean NOT NULL DEFAULT FALSE,
  base_url text NOT NULL DEFAULT 'https://api.openai.com/v1',
  model text NOT NULL DEFAULT 'gpt-4o-mini',
  api_key_ciphertext text,
  api_key_hint text,
  updated_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  updated_by uuid
);


ALTER TABLE public.organization_ai_provider ENABLE ROW LEVEL SECURITY;


-- 浏览器永远不直连这张表：读写都经由 API（API 用 service_role）。
REVOKE ALL ON public.organization_ai_provider
FROM
  PUBLIC,
  anon,
  authenticated;


GRANT
SELECT
,
  INSERT,
  UPDATE,
  DELETE ON public.organization_ai_provider TO service_role;


CREATE OR REPLACE FUNCTION public.get_order_ai_provider () RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER
SET
  search_path = public,
  pg_temp AS $$
DECLARE
  scoped_org uuid := public.current_organization_id ();
BEGIN
  IF scoped_org IS NULL THEN
    RAISE EXCEPTION 'ORG_CONTEXT_REQUIRED';
  END IF;
  IF NOT public.has_permission ('settings.manage') THEN
    RAISE EXCEPTION 'FORBIDDEN';
  END IF;
  RETURN COALESCE(
    (
      SELECT jsonb_build_object(
        'enabled', provider.enabled,
        'baseUrl', provider.base_url,
        'model', provider.model,
        'apiKeyCiphertext', provider.api_key_ciphertext,
        'apiKeyHint', provider.api_key_hint,
        'updatedAt', provider.updated_at
      )
      FROM public.organization_ai_provider AS provider
      WHERE provider.organization_id = scoped_org
    ),
    jsonb_build_object(
      'enabled', FALSE,
      'baseUrl', 'https://api.openai.com/v1',
      'model', 'gpt-4o-mini',
      'apiKeyCiphertext', NULL,
      'apiKeyHint', NULL,
      'updatedAt', NULL
    )
  );
END;
$$;


CREATE OR REPLACE FUNCTION public.set_order_ai_provider (
  requested_enabled boolean,
  requested_base_url text,
  requested_model text,
  requested_api_key_ciphertext text,
  requested_api_key_hint text,
  requested_clear_key boolean,
  requested_actor uuid
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET
  search_path = public,
  pg_temp AS $$
DECLARE
  scoped_org uuid := public.current_organization_id ();
  normalized_base_url text := pg_catalog.btrim (COALESCE(requested_base_url, ''));
  normalized_model text := pg_catalog.btrim (COALESCE(requested_model, ''));
BEGIN
  IF scoped_org IS NULL THEN
    RAISE EXCEPTION 'ORG_CONTEXT_REQUIRED';
  END IF;
  IF NOT public.has_permission ('settings.manage') THEN
    RAISE EXCEPTION 'FORBIDDEN';
  END IF;
  IF normalized_base_url = '' THEN
    RAISE EXCEPTION 'INVALID_BASE_URL';
  END IF;
  IF normalized_base_url !~ '^https?://' OR pg_catalog.length (normalized_base_url) > 300 THEN
    RAISE EXCEPTION 'INVALID_BASE_URL';
  END IF;
  IF normalized_model = '' OR pg_catalog.length (normalized_model) > 120 THEN
    RAISE EXCEPTION 'INVALID_MODEL';
  END IF;
  IF requested_enabled AND requested_api_key_ciphertext IS NULL AND NOT requested_clear_key THEN
    -- 开启时必须已经存过密钥；否则等于「开着但一定失败」。
    IF NOT EXISTS (
      SELECT 1
      FROM public.organization_ai_provider AS existing
      WHERE existing.organization_id = scoped_org
        AND existing.api_key_ciphertext IS NOT NULL
    ) THEN
      RAISE EXCEPTION 'API_KEY_REQUIRED';
    END IF;
  END IF;

  INSERT INTO public.organization_ai_provider AS provider (
    organization_id, enabled, base_url, model, api_key_ciphertext, api_key_hint, updated_at, updated_by
  )
  VALUES (
    scoped_org,
    requested_enabled,
    normalized_base_url,
    normalized_model,
    requested_api_key_ciphertext,
    requested_api_key_hint,
    pg_catalog.now(),
    requested_actor
  )
  ON CONFLICT (organization_id) DO UPDATE
  SET
    enabled = EXCLUDED.enabled,
    base_url = EXCLUDED.base_url,
    model = EXCLUDED.model,
    api_key_ciphertext = CASE
      WHEN requested_clear_key THEN NULL
      WHEN requested_api_key_ciphertext IS NOT NULL THEN requested_api_key_ciphertext
      ELSE provider.api_key_ciphertext
    END,
    api_key_hint = CASE
      WHEN requested_clear_key THEN NULL
      WHEN requested_api_key_ciphertext IS NOT NULL THEN requested_api_key_hint
      ELSE provider.api_key_hint
    END,
    updated_at = pg_catalog.now(),
    updated_by = requested_actor;

  RETURN public.get_order_ai_provider ();
END;
$$;


REVOKE ALL ON FUNCTION public.get_order_ai_provider ()
FROM
  PUBLIC,
  anon;


REVOKE ALL ON FUNCTION public.set_order_ai_provider (boolean, text, text, text, text, boolean, uuid)
FROM
  PUBLIC,
  anon;


GRANT
EXECUTE ON FUNCTION public.get_order_ai_provider () TO authenticated,
service_role;


GRANT
EXECUTE ON FUNCTION public.set_order_ai_provider (boolean, text, text, text, text, boolean, uuid) TO authenticated,
service_role;


-- 解析路径专用：只给 service_role。
--
-- 新建订单页的用户只有 order.write，没有 settings.manage，不能走 get_order_ai_provider()。
-- 但解析需要密文去解密，而密文绝不能回给浏览器——所以这里既不判 settings.manage，
-- 也不暴露给 authenticated：Worker 用 service_role 调用，organization 由已认证上下文传入。
CREATE OR REPLACE FUNCTION public.resolve_order_ai_provider (requested_organization uuid) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER
SET
  search_path = public,
  pg_temp AS $$
DECLARE
  scoped_org uuid := requested_organization;
BEGIN
  IF scoped_org IS NULL THEN
    RAISE EXCEPTION 'ORG_CONTEXT_REQUIRED';
  END IF;
  RETURN COALESCE(
    (
      SELECT jsonb_build_object(
        'enabled', provider.enabled,
        'baseUrl', provider.base_url,
        'model', provider.model,
        'apiKeyCiphertext', provider.api_key_ciphertext,
        'apiKeyHint', provider.api_key_hint,
        'updatedAt', provider.updated_at
      )
      FROM public.organization_ai_provider AS provider
      WHERE provider.organization_id = scoped_org
    ),
    jsonb_build_object(
      'enabled', FALSE,
      'baseUrl', 'https://api.openai.com/v1',
      'model', 'gpt-4o-mini',
      'apiKeyCiphertext', NULL,
      'apiKeyHint', NULL,
      'updatedAt', NULL
    )
  );
END;
$$;


REVOKE ALL ON FUNCTION public.resolve_order_ai_provider (uuid)
FROM
  PUBLIC,
  anon,
  authenticated;


GRANT
EXECUTE ON FUNCTION public.resolve_order_ai_provider (uuid) TO service_role;

