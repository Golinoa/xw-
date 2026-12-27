-- 变更：首页提醒「发消息」只在工作日发 —— 周末不再写站内通知。
--
-- 客户确认稿只要求「每天发」，但提醒是工作事项（当周出团/下团、已付/未付）。
-- 周六周日重复推一条只是打扰、没有新信息 —— 当周提醒周五已经发过。
-- 周末**不写新通知**，已有的通知照常显示（通知面板按时间读，不做隐藏）。
--
-- 判断放在函数最前面统一做：`today_shanghai` 是一天里唯一的「今天」口径。
-- 口径：ISO 星期（isodow）1=周一 … 7=周日；`>= 6` 即周末。
--
-- 下面（含注释）沿用 20261219000018 的原函数体，仅多了那一处工作日判断。
-- 首页提醒「发消息」：每天按岗位给对的人写一条站内通知。
--
-- 客户：「提醒在首页显示的同时，还要发消息。」
--
-- ## 谁收什么
--
-- - 销售：当周出团（自己的单）
-- - 计调：当周出团、当周下团
-- - 财务：已付款 / 未付款（带金额与占比）
--
-- ## 为什么按天幂等
--
-- 通知表没有唯一约束；如果不判重，每天调一次就每天多一条同样的提醒，
-- 通知面板会被刷爆。这里按「今天+类型+接收人」查一次已有记录，
-- 有就跳过。**日粒度**足够——提醒本身就是「今天该看什么」。
--
-- ## 为什么是 SECURITY DEFINER
--
-- 这是定时任务调的（scheduled handler，没有用户 JWT），
-- 所以必须绕过 RLS 才能读写全租户的通知。
CREATE OR REPLACE FUNCTION public.notify_home_reminders () RETURNS integer LANGUAGE plpgsql SECURITY DEFINER
SET
  search_path = '' AS $$
DECLARE
  today_shanghai date := (pg_catalog.now() AT TIME ZONE 'Asia/Shanghai')::date;
  week_start date := pg_catalog.date_trunc('week', (pg_catalog.now() AT TIME ZONE 'Asia/Shanghai')::date)::date;
  week_end date := pg_catalog.date_trunc('week', (pg_catalog.now() AT TIME ZONE 'Asia/Shanghai')::date)::date + 6;
  inserted_count integer := 0;
  org_row record;
  member record;
  departing integer;
  returning_count integer;
  paid numeric;
  payable numeric;
BEGIN
  -- 周末不写新提醒（周一至周五才发）；已有通知照常显示。
  IF extract(isodow FROM today_shanghai) >= 6 THEN
    RETURN 0;
  END IF;

  FOR org_row IN SELECT id FROM public.organizations LOOP
    -- 每个岗位各算一份，再按岗位找接收人。
    SELECT count (*) INTO departing
    FROM public.orders AS o
    WHERE o.organization_id = org_row.id
      AND o.deleted_at IS NULL
      AND o.status <> 'cancelled'
      AND o.departure_date BETWEEN week_start AND week_end;

    SELECT count (*) INTO returning_count
    FROM public.orders AS o
    WHERE o.organization_id = org_row.id
      AND o.deleted_at IS NULL
      AND o.status <> 'cancelled'
      AND o.return_date BETWEEN week_start AND week_end;

    -- 应付合计与已付合计各算一次（不能 LEFT JOIN 后一起 sum：
    -- 那会因为明细行数把 payable_total 重复累加，金额翻倍）。
    SELECT coalesce(pg_catalog.sum (o.payable_total), 0)
    INTO payable
    FROM public.orders AS o
    WHERE o.organization_id = org_row.id
      AND o.deleted_at IS NULL
      AND o.status <> 'cancelled';

    SELECT coalesce(pg_catalog.sum (l.confirmed_amount), 0)
    INTO paid
    FROM public.order_payables AS l
    WHERE l.organization_id = org_row.id
      AND l.order_id IN (
        SELECT o.id FROM public.orders AS o
        WHERE o.organization_id = org_row.id
          AND o.deleted_at IS NULL
          AND o.status <> 'cancelled'
      );

    -- 销售：当周出团（只看自己的单，所以按 sales_owner_id / created_by 分）。
    FOR member IN
      SELECT DISTINCT m.user_id, m.role
      FROM public.organization_members AS m
      WHERE m.organization_id = org_row.id
    LOOP
      -- 销售：当周出团
      IF member.role IN ('sales', 'admin') THEN
        DECLARE
          own_departing integer;
        BEGIN
          SELECT count (*) INTO own_departing
          FROM public.orders AS o
          WHERE o.organization_id = org_row.id
            AND o.deleted_at IS NULL
            AND o.status <> 'cancelled'
            AND o.departure_date BETWEEN week_start AND week_end
            AND coalesce(o.sales_owner_id, o.created_by) = member.user_id;

          IF own_departing > 0 AND NOT EXISTS (
            SELECT 1 FROM public.notifications AS n
            WHERE n.organization_id = org_row.id
              AND n.recipient_id = member.user_id
              AND n.notification_type = 'departure_reminder'
              AND n.created_at >= (today_shanghai::timestamptz AT TIME ZONE 'Asia/Shanghai')
          ) THEN
            INSERT INTO public.notifications (
              organization_id, recipient_id, notification_type, title, body, entity_type, entity_id
            ) VALUES (
              org_row.id, member.user_id, 'departure_reminder',
              '当周出团提醒',
              pg_catalog.concat('本周有 ', own_departing, ' 个团出团，请及时跟进。'),
              'organization', org_row.id
            );
            inserted_count := inserted_count + 1;
          END IF;
        END;
      END IF;

      -- 计调：当周出团 + 当周下团
      IF member.role IN ('departure', 'operator', 'admin') THEN
        IF (departing + returning_count) > 0 AND NOT EXISTS (
          SELECT 1 FROM public.notifications AS n
          WHERE n.organization_id = org_row.id
            AND n.recipient_id = member.user_id
            AND n.notification_type = 'departure_reminder'
            AND n.created_at >= (today_shanghai::timestamptz AT TIME ZONE 'Asia/Shanghai')
        ) THEN
          INSERT INTO public.notifications (
            organization_id, recipient_id, notification_type, title, body, entity_type, entity_id
          ) VALUES (
            org_row.id, member.user_id, 'departure_reminder',
            '当周出团 / 下团提醒',
            pg_catalog.concat('本周出团 ', departing, ' 个团、下团 ', returning_count, ' 个团。'),
            'organization', org_row.id
          );
          inserted_count := inserted_count + 1;
        END IF;
      END IF;

      -- 财务：已付款 / 未付款（带金额与占比）
      IF member.role IN ('finance', 'admin') THEN
        IF payable > 0 AND NOT EXISTS (
          SELECT 1 FROM public.notifications AS n
          WHERE n.organization_id = org_row.id
            AND n.recipient_id = member.user_id
            AND n.notification_type = 'payment_reminder'
            AND n.created_at >= (today_shanghai::timestamptz AT TIME ZONE 'Asia/Shanghai')
        ) THEN
          INSERT INTO public.notifications (
            organization_id, recipient_id, notification_type, title, body, entity_type, entity_id
          ) VALUES (
            org_row.id, member.user_id, 'payment_reminder',
            '已付款 / 未付款提醒',
            pg_catalog.concat(
              '已付 ¥', paid, '（', round(paid / payable * 100, 1), '%），',
              '未付 ¥', payable - paid, '（', round((payable - paid) / payable * 100, 1), '%）。'
            ),
            'organization', org_row.id
          );
          inserted_count := inserted_count + 1;
        END IF;
      END IF;
    END LOOP;
  END LOOP;

  RETURN inserted_count;
END;
$$;


COMMENT ON FUNCTION public.notify_home_reminders () IS '按岗位写当周出团/下团与已付/未付提醒的站内通知。按天幂等（今天已写过则跳过）。由 scheduled 每天调用。';


REVOKE ALL ON FUNCTION public.notify_home_reminders ()
FROM
  PUBLIC,
  anon,
  authenticated;


GRANT
EXECUTE ON FUNCTION public.notify_home_reminders () TO service_role;