-- AI 智能填写闭环（R-ORDER-AI-02）：平台模型接入 + 租户积分。
--
-- 两件事在同一迁移里落地，因为解析路径必须同时读到「用哪个模型」和「扣多少分」：
--   1. `ops.ai_provider`：平台（运营后台）唯一一套 OpenAI 兼容模型配置。
--      密钥仍只存 Worker 侧 AES-GCM 密文与末四位提示，任何接口不回明文。
--      `points_per_parse` 是每次成功解析的扣分数，默认 10，可配 1–1000。
--   2. `public.organization_ai_credits` + `public.organization_ai_credit_ledger`：
--      租户积分余额与流水。余额只允许非负；每次解析先按单次价格预扣（reserved），
--      模型成功后结算（completed），模型失败则退回并记一条 refund 流水。
--
-- 表对 anon/authenticated 全部 REVOKE：浏览器只能经 API 访问，所有判定都在
-- SECURITY DEFINER 函数内做，并且函数自己再校验权限（纵深防御）。
CREATE TABLE ops.ai_provider (
  singleton boolean PRIMARY KEY DEFAULT TRUE CHECK (singleton),
  enabled boolean NOT NULL DEFAULT FALSE,
  base_url text NOT NULL DEFAULT 'https://api.openai.com/v1',
  model text NOT NULL DEFAULT 'gpt-4o-mini',
  api_key_ciphertext text,
  api_key_hint text,
  points_per_parse integer NOT NULL DEFAULT 10 CHECK (points_per_parse BETWEEN 1 AND 1000),
  updated_by uuid REFERENCES ops.operators (id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);


INSERT INTO
  ops.ai_provider (singleton)
VALUES
  (TRUE)
ON CONFLICT (singleton) DO NOTHING;


ALTER TABLE ops.ai_provider ENABLE ROW LEVEL SECURITY;


REVOKE ALL ON TABLE ops.ai_provider
FROM
  public,
  anon,
  authenticated;


GRANT
SELECT
,
  INSERT,
UPDATE ON TABLE ops.ai_provider TO service_role;


CREATE TABLE public.organization_ai_credits (
  organization_id uuid PRIMARY KEY REFERENCES public.organizations (id) ON DELETE CASCADE,
  balance integer NOT NULL DEFAULT 0 CHECK (balance >= 0),
  updated_at timestamptz NOT NULL DEFAULT now()
);


ALTER TABLE public.organization_ai_credits ENABLE ROW LEVEL SECURITY;


REVOKE ALL ON TABLE public.organization_ai_credits
FROM
  public,
  anon,
  authenticated;


GRANT
SELECT
,
  INSERT,
UPDATE ON TABLE public.organization_ai_credits TO service_role;


CREATE TABLE public.organization_ai_credit_ledger (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations (id) ON DELETE CASCADE,
  entry_type text NOT NULL CHECK (
    entry_type IN ('consume', 'refund', 'grant', 'adjust')
  ),
  status text NOT NULL CHECK (status IN ('reserved', 'completed', 'refunded')),
  -- 带符号的积分数：consume 为负，refund/grant 为正，adjust 可正可负。
  points integer NOT NULL CHECK (points <> 0),
  balance_after integer NOT NULL CHECK (balance_after >= 0),
  actor_user_id uuid,
  -- 新建订单页解析时订单还没创建，因此用可空文本存「当时关联的订单引用」。
  order_id text,
  request_id text,
  related_ledger_id uuid REFERENCES public.organization_ai_credit_ledger (id) ON DELETE SET NULL,
  note text,
  created_at timestamptz NOT NULL DEFAULT now()
);


CREATE INDEX organization_ai_credit_ledger_org_created_idx ON public.organization_ai_credit_ledger (organization_id, created_at DESC);


ALTER TABLE public.organization_ai_credit_ledger ENABLE ROW LEVEL SECURITY;


REVOKE ALL ON TABLE public.organization_ai_credit_ledger
FROM
  public,
  anon,
  authenticated;


GRANT
SELECT
,
  INSERT,
UPDATE ON TABLE public.organization_ai_credit_ledger TO service_role;


-- 平台单次解析价格：行缺失时退回 10，不让解析路径因种子行被清而 500。
CREATE OR REPLACE FUNCTION public.order_ai_points_per_parse () RETURNS integer LANGUAGE sql STABLE SECURITY DEFINER
SET
  search_path = '' AS $$
  select coalesce(
    (select provider.points_per_parse from ops.ai_provider as provider where provider.singleton),
    10
  );
$$;


REVOKE ALL ON FUNCTION public.order_ai_points_per_parse ()
FROM
  public,
  anon,
  authenticated;


-- 租户侧余额查询（新建订单页）。`order.write` 即可：能建单的人需要知道还能不能用 AI。
CREATE OR REPLACE FUNCTION public.get_order_ai_credit () RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER
SET
  search_path = '' AS $$
declare
  scoped_org uuid := public.current_organization_id();
  current_balance integer;
  cost integer := public.order_ai_points_per_parse();
begin
  if scoped_org is null then
    raise exception 'ORG_CONTEXT_REQUIRED';
  end if;
  if not public.has_permission('order.write') then
    raise exception 'FORBIDDEN';
  end if;
  select credits.balance into current_balance
  from public.organization_ai_credits as credits
  where credits.organization_id = scoped_org;
  return jsonb_build_object(
    'balance', coalesce(current_balance, 0),
    'costPerParse', cost
  );
end;
$$;


REVOKE ALL ON FUNCTION public.get_order_ai_credit ()
FROM
  public,
  anon;


GRANT
EXECUTE ON FUNCTION public.get_order_ai_credit () TO authenticated,
service_role;


-- 预扣：按平台当前价格从余额扣下 N 分，写一条 reserved 流水。
-- 余额不足不抛异常而是返回 status='insufficient' + remaining/required：路由要把它
-- 翻译成带 details 的 402，而不是一句无法展示「剩余 X，需要 Y」的 500。
CREATE OR REPLACE FUNCTION public.reserve_order_ai_credit (
  requested_request_id text,
  requested_order_id text DEFAULT NULL,
  requested_actor uuid DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET
  search_path = '' AS $$
declare
  scoped_org uuid := public.current_organization_id();
  cost integer := public.order_ai_points_per_parse();
  current_balance integer;
  new_balance integer;
  new_ledger_id uuid := gen_random_uuid();
begin
  if scoped_org is null then
    raise exception 'ORG_CONTEXT_REQUIRED';
  end if;
  if not public.has_permission('order.write') then
    raise exception 'FORBIDDEN';
  end if;

  insert into public.organization_ai_credits (organization_id, balance)
  values (scoped_org, 0)
  on conflict (organization_id) do nothing;

  select credits.balance into current_balance
  from public.organization_ai_credits as credits
  where credits.organization_id = scoped_org
  for update;

  if current_balance < cost then
    return jsonb_build_object(
      'status', 'insufficient',
      'remaining', current_balance,
      'required', cost
    );
  end if;

  new_balance := current_balance - cost;
  update public.organization_ai_credits
  set balance = new_balance, updated_at = now()
  where organization_id = scoped_org;

  insert into public.organization_ai_credit_ledger (
    id, organization_id, entry_type, status, points, balance_after,
    actor_user_id, order_id, request_id
  )
  values (
    new_ledger_id, scoped_org, 'consume', 'reserved', -cost, new_balance,
    requested_actor, requested_order_id, requested_request_id
  );

  return jsonb_build_object(
    'status', 'reserved',
    'ledgerId', new_ledger_id,
    'cost', cost,
    'balance', new_balance
  );
end;
$$;


REVOKE ALL ON FUNCTION public.reserve_order_ai_credit (text, text, uuid)
FROM
  public,
  anon;


GRANT
EXECUTE ON FUNCTION public.reserve_order_ai_credit (text, text, uuid) TO authenticated,
service_role;


-- 结算：成功把 reserved 改成 completed；失败把预扣的分数退回、原流水标 refunded，
-- 并追加一条 refund 流水（复式记账，对账时能同时看到「扣过」和「退过」）。
-- 重复调用是幂等的：只有 reserved 状态会被处理。
CREATE OR REPLACE FUNCTION public.settle_order_ai_credit (
  requested_ledger_id uuid,
  requested_success boolean,
  requested_actor uuid DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET
  search_path = '' AS $$
declare
  scoped_org uuid := public.current_organization_id();
  ledger_row public.organization_ai_credit_ledger%ROWTYPE;
  current_balance integer;
  restored_balance integer;
  refund_ledger_id uuid := gen_random_uuid();
begin
  if scoped_org is null then
    raise exception 'ORG_CONTEXT_REQUIRED';
  end if;
  if not public.has_permission('order.write') then
    raise exception 'FORBIDDEN';
  end if;

  select * into ledger_row
  from public.organization_ai_credit_ledger as ledger
  where ledger.id = requested_ledger_id
    and ledger.organization_id = scoped_org
  for update;

  if not found then
    return jsonb_build_object('status', 'not_found');
  end if;

  select credits.balance into current_balance
  from public.organization_ai_credits as credits
  where credits.organization_id = scoped_org
  for update;

  if ledger_row.status <> 'reserved' then
    return jsonb_build_object(
      'status', ledger_row.status,
      'balance', current_balance
    );
  end if;

  if requested_success then
    update public.organization_ai_credit_ledger
    set status = 'completed'
    where id = ledger_row.id;
    return jsonb_build_object(
      'status', 'completed',
      'balance', current_balance,
      'cost', -ledger_row.points
    );
  end if;

  update public.organization_ai_credit_ledger
  set status = 'refunded'
  where id = ledger_row.id;

  restored_balance := current_balance - ledger_row.points;
  update public.organization_ai_credits
  set balance = restored_balance, updated_at = now()
  where organization_id = scoped_org;

  insert into public.organization_ai_credit_ledger (
    id, organization_id, entry_type, status, points, balance_after,
    actor_user_id, order_id, request_id, related_ledger_id, note
  )
  values (
    refund_ledger_id, scoped_org, 'refund', 'completed', -ledger_row.points,
    restored_balance, coalesce(requested_actor, ledger_row.actor_user_id),
    ledger_row.order_id, ledger_row.request_id, ledger_row.id, '模型解析失败，退回预扣积分'
  );

  return jsonb_build_object(
    'status', 'refunded',
    'balance', restored_balance,
    'refunded', -ledger_row.points
  );
end;
$$;


REVOKE ALL ON FUNCTION public.settle_order_ai_credit (uuid, boolean, uuid)
FROM
  public,
  anon;


GRANT
EXECUTE ON FUNCTION public.settle_order_ai_credit (uuid, boolean, uuid) TO authenticated,
service_role;


-- 平台模型配置：service_role 专用（Worker 解密后用于调用模型）。
CREATE OR REPLACE FUNCTION public.resolve_platform_order_ai_provider () RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER
SET
  search_path = '' AS $$
  select jsonb_build_object(
    'enabled', provider.enabled,
    'baseUrl', provider.base_url,
    'model', provider.model,
    'apiKeyCiphertext', provider.api_key_ciphertext,
    'apiKeyHint', provider.api_key_hint,
    'pointsPerParse', provider.points_per_parse,
    'updatedAt', provider.updated_at
  )
  from ops.ai_provider as provider
  where provider.singleton
  limit 1;
$$;


REVOKE ALL ON FUNCTION public.resolve_platform_order_ai_provider ()
FROM
  public,
  anon,
  authenticated;


GRANT
EXECUTE ON FUNCTION public.resolve_platform_order_ai_provider () TO service_role;


-- ── 运营后台 RPC（ops schema，require settings.manage）────────────────────────
CREATE OR REPLACE FUNCTION ops.ai_provider_view () RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER
SET
  search_path = '' AS $$
  select jsonb_build_object(
    'enabled', provider.enabled,
    'baseUrl', provider.base_url,
    'model', provider.model,
    'hasKey', provider.api_key_ciphertext is not null,
    'apiKeyHint', provider.api_key_hint,
    'pointsPerParse', provider.points_per_parse,
    'updatedAt', provider.updated_at
  )
  from ops.ai_provider as provider
  where provider.singleton
  limit 1;
$$;


CREATE OR REPLACE FUNCTION ops.get_ops_ai_provider () RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER
SET
  search_path = '' AS $$
begin
  perform ops.require_permission('settings.manage');
  return ops.ai_provider_view();
end;
$$;


CREATE OR REPLACE FUNCTION ops.set_ops_ai_provider (
  requested_enabled boolean,
  requested_base_url text,
  requested_model text,
  requested_points_per_parse integer,
  requested_api_key_ciphertext text,
  requested_api_key_hint text,
  requested_clear_key boolean,
  requested_request_id text DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET
  search_path = '' AS $$
declare
  operator_id uuid := ops.current_operator_id();
  normalized_base_url text := btrim(coalesce(requested_base_url, ''));
  normalized_model text := btrim(coalesce(requested_model, ''));
  before_json jsonb;
  after_json jsonb;
  has_existing_key boolean;
begin
  perform ops.require_permission('settings.manage');

  if normalized_base_url = '' or normalized_base_url !~ '^https?://' or length(normalized_base_url) > 300 then
    return jsonb_build_object('status', 'invalid_base_url');
  end if;
  if normalized_model = '' or length(normalized_model) > 120 then
    return jsonb_build_object('status', 'invalid_model');
  end if;
  if requested_points_per_parse is null or requested_points_per_parse < 1 or requested_points_per_parse > 1000 then
    return jsonb_build_object('status', 'invalid_points');
  end if;

  select provider.api_key_ciphertext is not null into has_existing_key
  from ops.ai_provider as provider
  where provider.singleton;

  if requested_enabled and requested_api_key_ciphertext is null and not requested_clear_key and not coalesce(has_existing_key, false) then
    return jsonb_build_object('status', 'api_key_required');
  end if;

  before_json := ops.ai_provider_view();

  update ops.ai_provider as provider
  set
    enabled = requested_enabled,
    base_url = normalized_base_url,
    model = normalized_model,
    points_per_parse = requested_points_per_parse,
    api_key_ciphertext = case
      when requested_clear_key then null
      when requested_api_key_ciphertext is not null then requested_api_key_ciphertext
      else provider.api_key_ciphertext
    end,
    api_key_hint = case
      when requested_clear_key then null
      when requested_api_key_ciphertext is not null then requested_api_key_hint
      else provider.api_key_hint
    end,
    updated_by = operator_id,
    updated_at = now()
  where provider.singleton;

  after_json := ops.ai_provider_view();

  perform ops.write_audit(
    'ai.provider_updated',
    'ai_provider',
    null,
    null,
    before_json,
    after_json,
    requested_request_id
  );

  return after_json;
end;
$$;


CREATE OR REPLACE FUNCTION ops.list_ops_ai_credits (
  p_keyword text DEFAULT NULL,
  p_page integer DEFAULT 1,
  p_page_size integer DEFAULT 20
) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER
SET
  search_path = '' AS $$
declare
  safe_page integer := greatest(coalesce(p_page, 1), 1);
  safe_size integer := least(greatest(coalesce(p_page_size, 20), 1), 100);
  pattern text := '%' || coalesce(btrim(p_keyword), '') || '%';
  total_count integer;
  items_json jsonb;
begin
  perform ops.require_permission('settings.manage');

  select count(*) into total_count
  from public.organizations as org
  where coalesce(btrim(p_keyword), '') = '' or org.name ilike pattern;

  select coalesce(jsonb_agg(row_json order by row_json ->> 'organizationName'), '[]'::jsonb)
  into items_json
  from (
    select jsonb_build_object(
      'organizationId', org.id,
      'organizationName', org.name,
      'balance', coalesce(credits.balance, 0),
      'costPerParse', public.order_ai_points_per_parse(),
      'updatedAt', credits.updated_at
    ) as row_json
    from public.organizations as org
    left join public.organization_ai_credits as credits on credits.organization_id = org.id
    where coalesce(btrim(p_keyword), '') = '' or org.name ilike pattern
    order by org.name
    limit safe_size offset (safe_page - 1) * safe_size
  ) as page_rows;

  return jsonb_build_object(
    'items', items_json,
    'total', total_count,
    'page', safe_page,
    'pageSize', safe_size
  );
end;
$$;


CREATE OR REPLACE FUNCTION ops.grant_ops_ai_credits (
  p_organization_id uuid,
  p_points integer,
  p_reason text,
  p_request_id text DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET
  search_path = '' AS $$
declare
  normalized_reason text := btrim(coalesce(p_reason, ''));
  current_balance integer;
  new_balance integer;
  new_ledger_id uuid := gen_random_uuid();
  operator_id uuid := ops.current_operator_id();
begin
  perform ops.require_permission('settings.manage');

  if p_points is null or p_points = 0 or p_points < -100000 or p_points > 100000 then
    return jsonb_build_object('status', 'invalid_points');
  end if;
  if length(normalized_reason) < 2 or length(normalized_reason) > 200 then
    return jsonb_build_object('status', 'invalid_reason');
  end if;
  if not exists (select 1 from public.organizations as org where org.id = p_organization_id) then
    return jsonb_build_object('status', 'not_found');
  end if;

  insert into public.organization_ai_credits (organization_id, balance)
  values (p_organization_id, 0)
  on conflict (organization_id) do nothing;

  select credits.balance into current_balance
  from public.organization_ai_credits as credits
  where credits.organization_id = p_organization_id
  for update;

  new_balance := current_balance + p_points;
  if new_balance < 0 then
    return jsonb_build_object('status', 'insufficient_balance', 'balance', current_balance);
  end if;

  update public.organization_ai_credits
  set balance = new_balance, updated_at = now()
  where organization_id = p_organization_id;

  insert into public.organization_ai_credit_ledger (
    id, organization_id, entry_type, status, points, balance_after,
    actor_user_id, request_id, note
  )
  values (
    new_ledger_id, p_organization_id,
    case when p_points > 0 then 'grant' else 'adjust' end,
    'completed', p_points, new_balance,
    auth.uid(), p_request_id, normalized_reason
  );

  perform ops.write_audit(
    'ai.credits_adjusted',
    'organization',
    p_organization_id,
    normalized_reason,
    jsonb_build_object('balance', current_balance),
    jsonb_build_object('balance', new_balance, 'points', p_points, 'ledgerId', new_ledger_id),
    p_request_id
  );

  return jsonb_build_object(
    'status', 'ok',
    'organizationId', p_organization_id,
    'balance', new_balance,
    'points', p_points,
    'ledgerId', new_ledger_id
  );
end;
$$;


CREATE OR REPLACE FUNCTION ops.list_ops_ai_credit_ledger (
  p_organization_id uuid,
  p_page integer DEFAULT 1,
  p_page_size integer DEFAULT 20
) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER
SET
  search_path = '' AS $$
declare
  safe_page integer := greatest(coalesce(p_page, 1), 1);
  safe_size integer := least(greatest(coalesce(p_page_size, 20), 1), 100);
  total_count integer;
  items_json jsonb;
begin
  perform ops.require_permission('settings.manage');

  select count(*) into total_count
  from public.organization_ai_credit_ledger as ledger
  where ledger.organization_id = p_organization_id;

  select coalesce(jsonb_agg(row_json order by created_at desc), '[]'::jsonb)
  into items_json
  from (
    select
      ledger.created_at,
      jsonb_build_object(
        'id', ledger.id,
        'organizationId', ledger.organization_id,
        'entryType', ledger.entry_type,
        'status', ledger.status,
        'points', ledger.points,
        'balanceAfter', ledger.balance_after,
        'actorUserId', ledger.actor_user_id,
        'orderId', ledger.order_id,
        'requestId', ledger.request_id,
        'note', ledger.note,
        'createdAt', ledger.created_at
      ) as row_json
    from public.organization_ai_credit_ledger as ledger
    where ledger.organization_id = p_organization_id
    order by ledger.created_at desc
    limit safe_size offset (safe_page - 1) * safe_size
  ) as page_rows;

  return jsonb_build_object(
    'items', items_json,
    'total', total_count,
    'page', safe_page,
    'pageSize', safe_size
  );
end;
$$;


REVOKE ALL ON FUNCTION ops.ai_provider_view ()
FROM
  public,
  anon,
  authenticated;


REVOKE ALL ON FUNCTION ops.get_ops_ai_provider ()
FROM
  public,
  anon;


REVOKE ALL ON FUNCTION ops.set_ops_ai_provider (
  boolean,
  text,
  text,
  integer,
  text,
  text,
  boolean,
  text
)
FROM
  public,
  anon;


REVOKE ALL ON FUNCTION ops.list_ops_ai_credits (text, integer, integer)
FROM
  public,
  anon;


REVOKE ALL ON FUNCTION ops.grant_ops_ai_credits (uuid, integer, text, text)
FROM
  public,
  anon;


REVOKE ALL ON FUNCTION ops.list_ops_ai_credit_ledger (uuid, integer, integer)
FROM
  public,
  anon;


GRANT
EXECUTE ON FUNCTION ops.get_ops_ai_provider () TO authenticated,
service_role;


GRANT
EXECUTE ON FUNCTION ops.set_ops_ai_provider (
  boolean,
  text,
  text,
  integer,
  text,
  text,
  boolean,
  text
) TO authenticated,
service_role;


GRANT
EXECUTE ON FUNCTION ops.list_ops_ai_credits (text, integer, integer) TO authenticated,
service_role;


GRANT
EXECUTE ON FUNCTION ops.grant_ops_ai_credits (uuid, integer, text, text) TO authenticated,
service_role;


GRANT
EXECUTE ON FUNCTION ops.list_ops_ai_credit_ledger (uuid, integer, integer) TO authenticated,
service_role;


COMMENT ON TABLE ops.ai_provider IS '平台 AI 模型接入（R-ORDER-AI-02）。单行表；密钥只存 AES-GCM 密文与末四位。';


COMMENT ON TABLE public.organization_ai_credits IS '租户 AI 解析积分余额。只允许非负；每次解析预扣、成功结算、失败退回。';


COMMENT ON TABLE public.organization_ai_credit_ledger IS 'AI 积分流水：consume(reserved/completed/refunded)、refund、grant、adjust；带操作者、租户、订单引用、请求 id。';