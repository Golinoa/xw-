-- 余额页「账号列恒为 -」收口：资金账户补 账号 / 开户行 / 户名 三个身份字段。
--
-- 背景：余额列表的账号列在页面上一直是占位常量，因为 fund_accounts 表里没有账号，
-- account_balances() 也就不可能返回它。这个迁移把三列补齐，并让三个 RPC 都带上它们：
--   · account_balances()        读：列表多回 account_number / bank_name / account_name；
--   · create_fund_account(...)  写：建账户时可直接落这三项；
--   · adjust_account_balance(…) 写：保存账号身份，且允许「只改身份、不动金额」——
--     这种情况下不写 balance_adjustments 流水（流水是金额变更的凭证，不能塞空账）。
--
-- 口径：
--   1. 三列都可空；空串在函数里 btrim 成 NULL，前端据此显示「-」；
--   2. 不要求唯一——同一个账号可能挂多个口径账户，重复由前端提示，不拦写；
--   3. 长度上限 64 / 60 / 60，与契约 ACCOUNT_NUMBER_MAX_LENGTH / ACCOUNT_TEXT_MAX_LENGTH 对齐，
--      避免前端放过去、数据库 23514 变成一句「保存失败」。
--
-- 注意：改函数的出入参必须 DROP 再建（CREATE OR REPLACE 不能改返回列），
-- 且必须按老签名 DROP 干净——留着旧重载会让 PostgREST 报 ambiguous function。

ALTER TABLE public.fund_accounts
  ADD COLUMN IF NOT EXISTS account_number text,
  ADD COLUMN IF NOT EXISTS bank_name text,
  ADD COLUMN IF NOT EXISTS account_name text;


COMMENT ON COLUMN public.fund_accounts.account_number IS '账号；可空，不唯一，重复由前端提示。';


COMMENT ON COLUMN public.fund_accounts.bank_name IS '开户行；可空。';


COMMENT ON COLUMN public.fund_accounts.account_name IS '户名（账户持有人）；注意与 name（账户标签，如「建设银行」）不同。';


-- 约束用 DO 包一层，重复应用不会炸（迁移在测试库会被反复 reset）。
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'fund_accounts_account_number_length'
  ) THEN
    ALTER TABLE public.fund_accounts
      ADD CONSTRAINT fund_accounts_account_number_length
      CHECK (account_number IS NULL OR length(account_number) <= 64);
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'fund_accounts_bank_name_length'
  ) THEN
    ALTER TABLE public.fund_accounts
      ADD CONSTRAINT fund_accounts_bank_name_length
      CHECK (bank_name IS NULL OR length(bank_name) <= 60);
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'fund_accounts_account_name_length'
  ) THEN
    ALTER TABLE public.fund_accounts
      ADD CONSTRAINT fund_accounts_account_name_length
      CHECK (account_name IS NULL OR length(account_name) <= 60);
  END IF;
END;
$$;


-- 返回列变了，只能先 DROP。老签名（无参）一并清掉，避免出现两个同名函数。
DROP FUNCTION IF EXISTS public.account_balances ();


CREATE FUNCTION public.account_balances () RETURNS TABLE (
  account_id uuid,
  account_name text,
  account_number text,
  bank_name text,
  holder_name text,
  method text,
  opening_balance numeric,
  confirmed_in numeric,
  confirmed_out numeric,
  adjustments numeric,
  balance numeric
) LANGUAGE sql STABLE
SET
  search_path = '' AS $$
  SELECT
    account.id,
    account.name,
    account.account_number,
    account.bank_name,
    account.account_name,
    account.method,
    account.opening_balance,
    COALESCE(inflow.confirmed_in, 0) AS confirmed_in,
    COALESCE(outflow.confirmed_out, 0) AS confirmed_out,
    COALESCE(adjust.total, 0) AS adjustments,
    account.opening_balance
      + COALESCE(inflow.confirmed_in, 0)
      - COALESCE(outflow.confirmed_out, 0)
      + COALESCE(adjust.total, 0) AS balance
  FROM public.fund_accounts AS account
  LEFT JOIN (
    SELECT application.method, pg_catalog.sum(application.amount) AS confirmed_in
    FROM public.finance_applications AS application
    WHERE application.organization_id = public.current_organization_id ()
      AND application.status = 'approved'
      AND application.kind = 'receipt'
    GROUP BY application.method
  ) AS inflow ON inflow.method = account.method
  LEFT JOIN (
    SELECT application.method, pg_catalog.sum(application.amount) AS confirmed_out
    FROM public.finance_applications AS application
    WHERE application.organization_id = public.current_organization_id ()
      AND application.status = 'approved'
      AND application.kind = 'payment'
    GROUP BY application.method
  ) AS outflow ON outflow.method = account.method
  LEFT JOIN (
    SELECT adjustment.account_id, pg_catalog.sum(adjustment.amount) AS total
    FROM public.balance_adjustments AS adjustment
    WHERE adjustment.organization_id = public.current_organization_id ()
    GROUP BY adjustment.account_id
  ) AS adjust ON adjust.account_id = account.id
  WHERE account.organization_id = public.current_organization_id ();
$$;


COMMENT ON FUNCTION public.account_balances () IS '账户余额列表；账号/开户行/户名可空，前端空则显示「-」。';


-- 建账户：新增三个可空身份参数，落在同一个 INSERT 里。
DROP FUNCTION IF EXISTS public.create_fund_account (text, text, numeric, text);


CREATE FUNCTION public.create_fund_account (
  requested_name text,
  requested_method text,
  requested_opening_balance numeric DEFAULT 0,
  requested_remark text DEFAULT NULL,
  requested_account_number text DEFAULT NULL,
  requested_bank_name text DEFAULT NULL,
  requested_account_name text DEFAULT NULL
) RETURNS TABLE (result_account_id uuid, error_code text) LANGUAGE plpgsql SECURITY DEFINER
SET
  search_path = '' AS $$
DECLARE
  current_org_id uuid := public.current_organization_id ();
  new_account_id uuid;
BEGIN
  IF current_org_id IS NULL THEN
    RAISE EXCEPTION 'organization context is required' USING ERRCODE = '42501';
  END IF;
  IF NOT (SELECT public.has_permission ('settings.manage')) THEN
    RAISE EXCEPTION 'settings.manage is required' USING ERRCODE = '42501';
  END IF;
  IF requested_name IS NULL
    OR length(btrim(requested_name)) = 0
    OR requested_method NOT IN ('cash', 'bank', 'alipay', 'wechat', 'other')
    OR requested_opening_balance IS NULL
    OR requested_opening_balance < 0 THEN
    RETURN QUERY SELECT NULL::uuid, 'INVALID_ACCOUNT'::text;
    RETURN;
  END IF;
  -- 长度越界在函数里先拦：让前端拿到 4xx 的 INVALID_ACCOUNT，
  -- 而不是数据库 23514 冒成 500。
  IF length(btrim(COALESCE(requested_account_number, ''))) > 64
    OR length(btrim(COALESCE(requested_bank_name, ''))) > 60
    OR length(btrim(COALESCE(requested_account_name, ''))) > 60 THEN
    RETURN QUERY SELECT NULL::uuid, 'INVALID_ACCOUNT'::text;
    RETURN;
  END IF;

  INSERT INTO public.fund_accounts (
    organization_id, name, method, opening_balance, remark, created_by,
    account_number, bank_name, account_name
  ) VALUES (
    current_org_id, btrim(requested_name), requested_method,
    requested_opening_balance, requested_remark, (SELECT auth.uid ()),
    NULLIF(btrim(COALESCE(requested_account_number, '')), ''),
    NULLIF(btrim(COALESCE(requested_bank_name, '')), ''),
    NULLIF(btrim(COALESCE(requested_account_name, '')), '')
  ) RETURNING id INTO new_account_id;

  RETURN QUERY SELECT new_account_id, NULL::text;
END;
$$;


COMMENT ON FUNCTION public.create_fund_account (text, text, numeric, text, text, text, text) IS '建资金账户；账号/开户行/户名可空，空串归一成 NULL。';


-- 调整/保存：金额变更才写流水；只改身份时 amount 可空或 0。
DROP FUNCTION IF EXISTS public.adjust_account_balance (uuid, numeric, text);


CREATE FUNCTION public.adjust_account_balance (
  requested_account_id uuid,
  requested_amount numeric DEFAULT NULL,
  requested_reason text DEFAULT NULL,
  requested_account_number text DEFAULT NULL,
  requested_bank_name text DEFAULT NULL,
  requested_account_name text DEFAULT NULL
) RETURNS TABLE (result_adjustment_id uuid, error_code text) LANGUAGE plpgsql SECURITY DEFINER
SET
  search_path = '' AS $$
DECLARE
  current_org_id uuid := public.current_organization_id ();
  new_adjustment_id uuid;
  amount_changed boolean;
  identity_supplied boolean;
BEGIN
  IF current_org_id IS NULL THEN
    RAISE EXCEPTION 'organization context is required' USING ERRCODE = '42501';
  END IF;
  IF NOT (SELECT public.has_permission ('finance.approve')) THEN
    RAISE EXCEPTION 'finance.approve is required' USING ERRCODE = '42501';
  END IF;

  amount_changed := requested_amount IS NOT NULL AND requested_amount <> 0;
  identity_supplied := requested_account_number IS NOT NULL
    OR requested_bank_name IS NOT NULL
    OR requested_account_name IS NOT NULL;

  IF NOT amount_changed AND NOT identity_supplied THEN
    RETURN QUERY SELECT NULL::uuid, 'INVALID_ADJUSTMENT'::text;
    RETURN;
  END IF;
  IF amount_changed
    AND (requested_reason IS NULL OR length(btrim(requested_reason)) = 0) THEN
    RETURN QUERY SELECT NULL::uuid, 'INVALID_ADJUSTMENT'::text;
    RETURN;
  END IF;
  IF length(btrim(COALESCE(requested_account_number, ''))) > 64
    OR length(btrim(COALESCE(requested_bank_name, ''))) > 60
    OR length(btrim(COALESCE(requested_account_name, ''))) > 60 THEN
    RETURN QUERY SELECT NULL::uuid, 'INVALID_ADJUSTMENT'::text;
    RETURN;
  END IF;
  IF NOT EXISTS (
    SELECT 1
    FROM public.fund_accounts AS account
    WHERE account.id = requested_account_id
      AND account.organization_id = current_org_id
  ) THEN
    RETURN QUERY SELECT NULL::uuid, 'ACCOUNT_NOT_FOUND'::text;
    RETURN;
  END IF;

  IF identity_supplied THEN
    UPDATE public.fund_accounts AS account
    SET
      account_number = CASE
        WHEN requested_account_number IS NULL THEN account.account_number
        ELSE NULLIF(btrim(requested_account_number), '')
      END,
      bank_name = CASE
        WHEN requested_bank_name IS NULL THEN account.bank_name
        ELSE NULLIF(btrim(requested_bank_name), '')
      END,
      account_name = CASE
        WHEN requested_account_name IS NULL THEN account.account_name
        ELSE NULLIF(btrim(requested_account_name), '')
      END
    WHERE account.id = requested_account_id
      AND account.organization_id = current_org_id;

    PERFORM public.write_audit(
      'balance.identity_updated', 'fund_account', requested_account_id,
      pg_catalog.jsonb_build_object(
        'accountNumber', NULLIF(btrim(COALESCE(requested_account_number, '')), ''),
        'bankName', NULLIF(btrim(COALESCE(requested_bank_name, '')), ''),
        'accountName', NULLIF(btrim(COALESCE(requested_account_name, '')), '')
      )
    );
  END IF;

  IF amount_changed THEN
    INSERT INTO public.balance_adjustments (
      organization_id, account_id, amount, reason, created_by
    ) VALUES (
      current_org_id, requested_account_id, requested_amount,
      btrim(requested_reason), (SELECT auth.uid ())
    ) RETURNING id INTO new_adjustment_id;

    PERFORM public.write_audit(
      'balance.adjusted', 'fund_account', requested_account_id,
      pg_catalog.jsonb_build_object('amount', requested_amount, 'reason', btrim(requested_reason))
    );
  END IF;

  RETURN QUERY SELECT new_adjustment_id, NULL::text;
END;
$$;


COMMENT ON FUNCTION public.adjust_account_balance (uuid, numeric, text, text, text, text) IS '余额调整或账户身份保存；只改身份时不产生调账流水。';


REVOKE ALL ON FUNCTION public.account_balances ()
FROM
  PUBLIC;


REVOKE ALL ON FUNCTION public.create_fund_account (text, text, numeric, text, text, text, text)
FROM
  PUBLIC;


REVOKE ALL ON FUNCTION public.adjust_account_balance (uuid, numeric, text, text, text, text)
FROM
  PUBLIC;


GRANT
EXECUTE ON FUNCTION public.account_balances () TO authenticated,
service_role;


GRANT
EXECUTE ON FUNCTION public.create_fund_account (text, text, numeric, text, text, text, text) TO authenticated,
service_role;


GRANT
EXECUTE ON FUNCTION public.adjust_account_balance (uuid, numeric, text, text, text, text) TO authenticated,
service_role;
