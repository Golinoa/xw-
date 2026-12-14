-- 客户退款：把已经确认到账的收款，按金额退回给客户。
--
-- 收款管理里本来就有「客户退款」入口（客户退团、退差价时用），但后端一直没有
-- 退款端点，前端只能校验完告诉用户「接口缺口」。这里不新造一套账：退款和收款、
-- 付款共用 finance_applications 的审批级次、轨迹、批量操作和权限，只是多一类
-- kind = 'refund'：
--   * 不挂明细行（receivable_id / payable_id 均为 NULL），因此不占 order_* 的
--     pending 额度 —— 退款不是「还没收到的钱」；
--   * 用 refund_of 指回原收款申请，退款上限 = 原收款金额 − 已退（含在途）金额；
--   * 终审通过时才把原收款的 confirmed_amount 扣掉，与「已收金额」口径一致。
--
-- 金额上限写在函数里而不是 CHECK：上限依赖原收款和它已有的退款记录，行级 CHECK
-- 读不到别的行。函数先锁原收款行（FOR UPDATE）再算余量，两笔退款并发时后者要等
-- 前者提交后重新读已退金额，不会各自「看起来只有一半」而合计超额。

-- kind 的允许值扩到三类。列上的匿名 CHECK 由 Postgres 自动命名为
-- finance_applications_kind_check，先 DROP IF EXISTS 再建，重建库时同样成立。
ALTER TABLE public.finance_applications DROP CONSTRAINT IF EXISTS finance_applications_kind_check;


ALTER TABLE public.finance_applications
ADD CONSTRAINT finance_applications_kind_check CHECK (
  kind IN ('receipt', 'payment', 'refund')
);


ALTER TABLE public.finance_applications
ADD COLUMN refund_of uuid;


-- 复合外键而不是单纯 REFERENCES id：退款和被退的收款必须属于同一租户，
-- 跨租户引用在数据库层就不成立（与 receivable_fk / payable_fk 同一套做法）。
ALTER TABLE public.finance_applications
ADD CONSTRAINT finance_applications_refund_fk FOREIGN KEY (refund_of, organization_id) REFERENCES public.finance_applications (id, organization_id) ON DELETE RESTRICT;


-- 这类申请要么是收款、要么是付款、要么是退款，refund_of 与 kind 必须同进同退：
-- 有 refund_of 的一定是退款，退款一定要说清退的是哪一笔。
ALTER TABLE public.finance_applications
ADD CONSTRAINT finance_applications_refund_of_check CHECK (
  (kind = 'refund') = (refund_of IS NOT NULL)
);


CREATE INDEX finance_applications_refund_index ON public.finance_applications (organization_id, refund_of)
WHERE
  refund_of IS NOT NULL;


CREATE OR REPLACE FUNCTION public.create_finance_refund (
  requested_receipt_application_id uuid,
  requested_amount numeric,
  requested_method text,
  requested_occurred_on date,
  requested_remark text DEFAULT NULL,
  requested_voucher_url text DEFAULT NULL
) RETURNS TABLE (result_application_id uuid, error_code text) LANGUAGE plpgsql
SET
  search_path = '' SECURITY DEFINER AS $$
DECLARE
  current_org_id uuid := public.current_organization_id ();
  current_user_id uuid := (SELECT auth.uid ());
  receipt public.finance_applications%ROWTYPE;
  refunded numeric(14, 2);
  new_application_id uuid;
BEGIN
  IF current_org_id IS NULL THEN
    RAISE EXCEPTION 'organization context is required' USING ERRCODE = '42501';
  END IF;

  IF NOT (SELECT public.has_permission ('finance.write')) THEN
    RAISE EXCEPTION 'finance.write is required' USING ERRCODE = '42501';
  END IF;

  IF requested_amount IS NULL OR requested_amount <= 0 THEN
    RETURN QUERY SELECT NULL::uuid, 'AMOUNT_INVALID'::text;
    RETURN;
  END IF;

  IF requested_occurred_on IS NULL THEN
    RETURN QUERY SELECT NULL::uuid, 'DATE_INVALID'::text;
    RETURN;
  END IF;

  IF requested_method IS NULL
    OR requested_method NOT IN ('cash', 'bank', 'alipay', 'wechat', 'other') THEN
    RETURN QUERY SELECT NULL::uuid, 'ACTION_INVALID'::text;
    RETURN;
  END IF;

  -- FOR UPDATE 是并发正确性的关键：两笔退款同时提交时，后者要等前者提交后
  -- 重新读到已退金额，才会被上限挡住。
  SELECT * INTO receipt FROM public.finance_applications AS applications
  WHERE applications.id = requested_receipt_application_id
    AND applications.organization_id = current_org_id
    AND applications.deleted_at IS NULL
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN QUERY SELECT NULL::uuid, 'RECEIPT_NOT_FOUND'::text;
    RETURN;
  END IF;

  -- 付款单不能当收款退。这里和「找不到」用同一个错误码：对调用方来说都是
  -- 「你给的这个 id 不是一笔可退的收款」。
  IF receipt.kind <> 'receipt' THEN
    RETURN QUERY SELECT NULL::uuid, 'RECEIPT_NOT_FOUND'::text;
    RETURN;
  END IF;

  -- 只有已确认的收款能退：待审的钱还没到账，被驳回或撤回的本来就没收到。
  IF receipt.status <> 'approved' THEN
    RETURN QUERY SELECT NULL::uuid, 'REFUND_STATE_CONFLICT'::text;
    RETURN;
  END IF;

  -- 在途退款也占用额度：待审的退款先扣掉，避免两笔各退一半都通过后合计超退。
  SELECT coalesce(sum(applications.amount), 0) INTO refunded
  FROM public.finance_applications AS applications
  WHERE applications.refund_of = receipt.id
    AND applications.organization_id = current_org_id
    AND applications.deleted_at IS NULL
    AND applications.status IN ('pending', 'approved');

  IF requested_amount > receipt.amount - refunded THEN
    RETURN QUERY SELECT NULL::uuid, 'AMOUNT_EXCEEDS_AVAILABLE'::text;
    RETURN;
  END IF;

  INSERT INTO public.finance_applications (
    organization_id, kind, order_id, refund_of, amount, method,
    occurred_on, voucher_url, remark, created_by, updated_by
  ) VALUES (
    current_org_id, 'refund', receipt.order_id, receipt.id,
    requested_amount, requested_method, requested_occurred_on,
    requested_voucher_url, requested_remark, current_user_id, current_user_id
  ) RETURNING id INTO new_application_id;

  PERFORM public.write_audit (
    'finance_application.refund_requested',
    'finance_applications',
    new_application_id,
    jsonb_build_object (
      'receiptApplicationId', receipt.id,
      'orderId', receipt.order_id,
      'amount', requested_amount,
      'method', requested_method
    )
  );

  RETURN QUERY SELECT new_application_id, NULL::text;
END;
$$;


REVOKE ALL ON FUNCTION public.create_finance_refund (uuid, numeric, text, date, text, text) FROM public, anon;


GRANT
EXECUTE ON FUNCTION public.create_finance_refund (uuid, numeric, text, date, text, text) TO authenticated,
service_role;


-- 下面三个函数原本只有 receipt / payment 两个分支，else 一律当付款处理。
-- 多了退款之后，那层 else 会把退款单当成付款单去改 order_payables 的一行
-- （退款单的 payable_id 是 NULL，UPDATE 命中 0 行，静默什么都没做）。
-- 因此改成显式的 ELSIF kind = 'payment'，再给退款单单独一支。
CREATE OR REPLACE FUNCTION public.release_finance_application_hold (requested_application_id uuid) RETURNS void LANGUAGE plpgsql
SET
  search_path = '' SECURITY DEFINER AS $$
DECLARE
  application public.finance_applications%ROWTYPE;
BEGIN
  SELECT * INTO application FROM public.finance_applications AS applications
  WHERE applications.id = requested_application_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'application not found' USING ERRCODE = 'P0002';
  END IF;

  IF application.kind = 'receipt' THEN
    UPDATE public.order_receivables
    SET pending_amount = greatest(pending_amount - application.amount, 0), updated_at = now ()
    WHERE id = application.receivable_id;
  ELSIF application.kind = 'payment' THEN
    UPDATE public.order_payables
    SET pending_amount = greatest(pending_amount - application.amount, 0), updated_at = now ()
    WHERE id = application.payable_id;
  ELSE
    -- 退款单不占 pending：它释放的是已收金额，不是「在途」。驳回或撤回一笔
    -- 待审退款，账上什么都没变，这里没有需要回滚的额度。
    NULL;
  END IF;
END;
$$;


CREATE OR REPLACE FUNCTION public.confirm_finance_application_hold (requested_application_id uuid) RETURNS void LANGUAGE plpgsql
SET
  search_path = '' SECURITY DEFINER AS $$
DECLARE
  application public.finance_applications%ROWTYPE;
BEGIN
  SELECT * INTO application FROM public.finance_applications AS applications
  WHERE applications.id = requested_application_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'application not found' USING ERRCODE = 'P0002';
  END IF;

  IF application.kind = 'receipt' THEN
    UPDATE public.order_receivables
    SET
      pending_amount = greatest(pending_amount - application.amount, 0),
      confirmed_amount = confirmed_amount + application.amount,
      updated_at = now ()
    WHERE id = application.receivable_id;
  ELSIF application.kind = 'payment' THEN
    UPDATE public.order_payables
    SET
      pending_amount = greatest(pending_amount - application.amount, 0),
      confirmed_amount = confirmed_amount + application.amount,
      updated_at = now ()
    WHERE id = application.payable_id;
  ELSE
    -- 退款终审通过：从原收款的已收金额里扣掉退款额。already-paid 的含义是
    -- 「净收到多少」，退出去的钱必须减掉，否则订单级收款永远偏高。
    -- greatest(..., 0) 兜住「原收款后来被下调」这种历史数据，不让它变成负数。
    UPDATE public.order_receivables
    SET
      confirmed_amount = greatest(confirmed_amount - application.amount, 0),
      updated_at = now ()
    WHERE id = (
      SELECT parent.receivable_id
      FROM public.finance_applications AS parent
      WHERE parent.id = application.refund_of
    );
  END IF;
END;
$$;


CREATE OR REPLACE FUNCTION public.release_finance_application_confirm (requested_application_id uuid) RETURNS void LANGUAGE plpgsql
SET
  search_path = '' SECURITY DEFINER AS $$
DECLARE
  application public.finance_applications%ROWTYPE;
BEGIN
  SELECT * INTO application FROM public.finance_applications AS applications
  WHERE applications.id = requested_application_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'application not found' USING ERRCODE = 'P0002';
  END IF;

  -- 确认金额退回在途后仍占用额度：撤回审批不等于放弃收款，
  -- 所以这里不是把金额还回 available_amount。
  IF application.kind = 'receipt' THEN
    UPDATE public.order_receivables
    SET
      confirmed_amount = greatest(confirmed_amount - application.amount, 0),
      pending_amount = pending_amount + application.amount,
      updated_at = now ()
    WHERE id = application.receivable_id;
  ELSIF application.kind = 'payment' THEN
    UPDATE public.order_payables
    SET
      confirmed_amount = greatest(confirmed_amount - application.amount, 0),
      pending_amount = pending_amount + application.amount,
      updated_at = now ()
    WHERE id = application.payable_id;
  ELSE
    -- 撤回一笔已通过的退款：钱又回到「已收」，但它同时重新占用该行的额度
    -- （confirmed + pending <= amount 是硬约束），所以加回时用 least 封顶，
    -- 避免这一行早就被别的申请占满时撞 order_receivables_capacity。
    UPDATE public.order_receivables
    SET
      confirmed_amount = least(
        confirmed_amount + application.amount,
        greatest(amount - pending_amount, 0)
      ),
      updated_at = now ()
    WHERE id = (
      SELECT parent.receivable_id
      FROM public.finance_applications AS parent
      WHERE parent.id = application.refund_of
    );
  END IF;
END;
$$;


-- 审批结果通知里的文案：原来只有「收款申请 / 付款申请」两种，退款单会被
-- 写成「付款申请 ¥300 已审批通过」——钱的方向正好相反。补一支退款。
CREATE OR REPLACE FUNCTION public.notify_application_decision () RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET
  search_path = '' AS $$
DECLARE
  notification_type text;
  notification_title text;
  notification_body text;
BEGIN
  IF OLD.status IS NOT DISTINCT FROM NEW.status
    OR NEW.status NOT IN ('approved', 'rejected', 'withdrawn')
    OR NEW.created_by IS NULL THEN
    RETURN NEW;
  END IF;

  notification_type := CASE NEW.status
    WHEN 'approved' THEN 'application_approved'
    WHEN 'rejected' THEN 'application_rejected'
    ELSE 'application_rejected'
  END;
  notification_title := CASE NEW.status
    WHEN 'approved' THEN '申请已通过'
    WHEN 'rejected' THEN '申请被驳回'
    ELSE '申请已撤回'
  END;
  notification_body := pg_catalog.concat(
    CASE
      WHEN NEW.kind = 'receipt' THEN '收款申请'
      WHEN NEW.kind = 'refund' THEN '退款申请'
      ELSE '付款申请'
    END,
    ' ¥',
    NEW.amount,
    ' 已',
    CASE NEW.status
      WHEN 'approved' THEN '审批通过'
      WHEN 'rejected' THEN '驳回'
      ELSE '撤回'
    END
  );

  INSERT INTO public.notifications (
    organization_id, recipient_id, notification_type, title, body, entity_type, entity_id
  ) VALUES (
    NEW.organization_id, NEW.created_by, notification_type,
    notification_title, notification_body, 'finance_application', NEW.id
  );

  RETURN NEW;
END;
$$;
