-- D5 散拼团：产品/团期/报名。
-- 计调建产品与团期，销售查看并报名；最低成团人数与报名截止都是团期上的可编辑字段，
-- 系统按报名人数自动判定状态，但管理员可复核后改回「未成团」（人数不是唯一事实）。
CREATE TABLE public.group_tour_products (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid (),
  organization_id uuid NOT NULL REFERENCES public.organizations (id) ON DELETE RESTRICT,
  name text NOT NULL CHECK (length(btrim(name)) > 0),
  route_summary text,
  price numeric(14, 2) NOT NULL DEFAULT 0 CHECK (price >= 0),
  is_active boolean NOT NULL DEFAULT TRUE,
  created_by uuid NOT NULL REFERENCES auth.users (id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT group_tour_products_name_key UNIQUE (organization_id, name),
  CONSTRAINT group_tour_products_id_org_key UNIQUE (id, organization_id)
);


CREATE TABLE public.group_tour_departures (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid (),
  organization_id uuid NOT NULL REFERENCES public.organizations (id) ON DELETE RESTRICT,
  product_id uuid NOT NULL,
  departure_date date NOT NULL,
  min_participants integer NOT NULL DEFAULT 1 CHECK (min_participants > 0),
  max_participants integer CHECK (max_participants IS NULL OR max_participants >= min_participants),
  registration_deadline timestamptz,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'confirmed', 'full', 'cancelled')),
  created_by uuid NOT NULL REFERENCES auth.users (id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT group_tour_departures_product_fk FOREIGN KEY (product_id, organization_id) REFERENCES public.group_tour_products (id, organization_id) ON DELETE CASCADE,
  CONSTRAINT group_tour_departures_date_key UNIQUE (product_id, departure_date),
  CONSTRAINT group_tour_departures_id_org_key UNIQUE (id, organization_id)
);


CREATE TABLE public.group_tour_bookings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid (),
  organization_id uuid NOT NULL REFERENCES public.organizations (id) ON DELETE RESTRICT,
  departure_id uuid NOT NULL,
  customer_name text NOT NULL CHECK (length(btrim(customer_name)) > 0),
  phone text,
  participant_count integer NOT NULL DEFAULT 1 CHECK (participant_count > 0),
  note text,
  created_by uuid NOT NULL REFERENCES auth.users (id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT group_tour_bookings_departure_fk FOREIGN KEY (departure_id, organization_id) REFERENCES public.group_tour_departures (id, organization_id) ON DELETE CASCADE
);


CREATE INDEX group_tour_products_org_idx ON public.group_tour_products (organization_id, is_active);


CREATE INDEX group_tour_departures_product_idx ON public.group_tour_departures (organization_id, product_id, departure_date);


CREATE INDEX group_tour_bookings_departure_idx ON public.group_tour_bookings (organization_id, departure_id);


ALTER TABLE public.group_tour_products ENABLE ROW LEVEL SECURITY;


ALTER TABLE public.group_tour_departures ENABLE ROW LEVEL SECURITY;


ALTER TABLE public.group_tour_bookings ENABLE ROW LEVEL SECURITY;


REVOKE ALL ON public.group_tour_products,
public.group_tour_departures,
public.group_tour_bookings
FROM
  public,
  anon,
  authenticated;


GRANT
SELECT
  ON public.group_tour_products,
  public.group_tour_departures,
  public.group_tour_bookings TO authenticated;


CREATE POLICY group_tour_products_reader ON public.group_tour_products FOR
SELECT
  TO authenticated USING (
    organization_id = public.current_organization_id ()
    AND public.has_permission ('order.read')
  );


CREATE POLICY group_tour_departures_reader ON public.group_tour_departures FOR
SELECT
  TO authenticated USING (
    organization_id = public.current_organization_id ()
    AND public.has_permission ('order.read')
  );


CREATE POLICY group_tour_bookings_reader ON public.group_tour_bookings FOR
SELECT
  TO authenticated USING (
    organization_id = public.current_organization_id ()
    AND public.has_permission ('order.read')
  );


-- 产品与团期由计调维护（order.write）；报名也走同一权限，销售两者都有。
CREATE OR REPLACE FUNCTION public.upsert_group_tour_product (
  requested_product_id uuid,
  requested_name text,
  requested_route_summary text,
  requested_price numeric,
  requested_is_active boolean
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET
  search_path = '' AS $$
DECLARE
  current_org_id uuid := public.current_organization_id ();
  product_id uuid;
BEGIN
  IF current_org_id IS NULL THEN
    RETURN jsonb_build_object ('status', 'organization_required');
  END IF;
  IF NOT public.has_permission ('order.write') THEN
    RETURN jsonb_build_object ('status', 'permission_denied');
  END IF;
  IF btrim(coalesce(requested_name, '')) = ''
    OR requested_price IS NULL
    OR requested_price < 0 THEN
    RETURN jsonb_build_object ('status', 'invalid_product');
  END IF;

  IF requested_product_id IS NULL THEN
    INSERT INTO public.group_tour_products (
      organization_id, name, route_summary, price, is_active, created_by
    )
    VALUES (
      current_org_id, btrim(requested_name), NULLIF(btrim(coalesce(requested_route_summary, '')), ''),
      requested_price, coalesce(requested_is_active, TRUE), auth.uid ()
    )
    RETURNING id INTO product_id;
  ELSE
    UPDATE public.group_tour_products AS product
    SET
      name = btrim(requested_name),
      route_summary = NULLIF(btrim(coalesce(requested_route_summary, '')), ''),
      price = requested_price,
      is_active = coalesce(requested_is_active, product.is_active),
      updated_at = pg_catalog.now ()
    WHERE product.id = requested_product_id
      AND product.organization_id = current_org_id
    RETURNING product.id INTO product_id;
  END IF;

  IF product_id IS NULL THEN
    RETURN jsonb_build_object ('status', 'product_not_found');
  END IF;
  RETURN jsonb_build_object ('status', 'saved', 'product_id', product_id);
END;
$$;


CREATE OR REPLACE FUNCTION public.upsert_group_tour_departure (
  requested_departure_id uuid,
  requested_product_id uuid,
  requested_departure_date date,
  requested_min_participants integer,
  requested_max_participants integer,
  requested_registration_deadline timestamptz,
  requested_status text
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET
  search_path = '' AS $$
DECLARE
  current_org_id uuid := public.current_organization_id ();
  departure_id uuid;
BEGIN
  IF current_org_id IS NULL THEN
    RETURN jsonb_build_object ('status', 'organization_required');
  END IF;
  IF NOT public.has_permission ('order.write') THEN
    RETURN jsonb_build_object ('status', 'permission_denied');
  END IF;
  -- 新增必须给出团日期；更新时日期不可改，所以允许传 NULL 表示保留原值。
  IF (requested_departure_id IS NULL AND requested_departure_date IS NULL)
    OR requested_min_participants IS NULL
    OR requested_min_participants < 1
    OR requested_status NOT IN ('open', 'confirmed', 'full', 'cancelled')
    OR (
      requested_max_participants IS NOT NULL
      AND requested_max_participants < requested_min_participants
    ) THEN
    RETURN jsonb_build_object ('status', 'invalid_departure');
  END IF;

  IF requested_departure_id IS NULL THEN
    INSERT INTO public.group_tour_departures (
      organization_id, product_id, departure_date, min_participants, max_participants,
      registration_deadline, status, created_by
    )
    SELECT
      current_org_id, product.id, requested_departure_date, requested_min_participants,
      requested_max_participants, requested_registration_deadline, requested_status, auth.uid ()
    FROM public.group_tour_products AS product
    WHERE product.id = requested_product_id
      AND product.organization_id = current_org_id
    RETURNING id INTO departure_id;
  ELSE
    UPDATE public.group_tour_departures AS departure
    SET
      min_participants = requested_min_participants,
      max_participants = requested_max_participants,
      registration_deadline = requested_registration_deadline,
      status = requested_status,
      updated_at = pg_catalog.now ()
    WHERE departure.id = requested_departure_id
      AND departure.organization_id = current_org_id
    RETURNING departure.id INTO departure_id;
  END IF;

  IF departure_id IS NULL THEN
    RETURN jsonb_build_object ('status', 'departure_not_found');
  END IF;
  RETURN jsonb_build_object ('status', 'saved', 'departure_id', departure_id);
END;
$$;


CREATE OR REPLACE FUNCTION public.create_group_tour_booking (
  requested_departure_id uuid,
  requested_customer_name text,
  requested_phone text,
  requested_participant_count integer,
  requested_note text
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET
  search_path = '' AS $$
DECLARE
  current_org_id uuid := public.current_organization_id ();
  departure_row public.group_tour_departures%rowtype;
  booked integer;
  booking_id uuid;
BEGIN
  IF current_org_id IS NULL THEN
    RETURN jsonb_build_object ('status', 'organization_required');
  END IF;
  IF NOT public.has_permission ('order.write') THEN
    RETURN jsonb_build_object ('status', 'permission_denied');
  END IF;
  IF btrim(coalesce(requested_customer_name, '')) = ''
    OR requested_participant_count IS NULL
    OR requested_participant_count < 1 THEN
    RETURN jsonb_build_object ('status', 'invalid_booking');
  END IF;

  SELECT * INTO departure_row
  FROM public.group_tour_departures AS departure
  WHERE departure.id = requested_departure_id
    AND departure.organization_id = current_org_id FOR UPDATE;

  IF NOT FOUND OR departure_row.status = 'cancelled' THEN
    RETURN jsonb_build_object ('status', 'departure_not_found');
  END IF;
  IF departure_row.registration_deadline IS NOT NULL
    AND departure_row.registration_deadline < pg_catalog.now () THEN
    RETURN jsonb_build_object ('status', 'registration_closed');
  END IF;

  SELECT coalesce(sum(booking.participant_count), 0) INTO booked
  FROM public.group_tour_bookings AS booking
  WHERE booking.departure_id = departure_row.id;

  IF departure_row.max_participants IS NOT NULL
    AND booked + requested_participant_count > departure_row.max_participants THEN
    RETURN jsonb_build_object ('status', 'departure_full');
  END IF;

  INSERT INTO public.group_tour_bookings (
    organization_id, departure_id, customer_name, phone, participant_count, note, created_by
  )
  VALUES (
    current_org_id, departure_row.id, btrim(requested_customer_name),
    NULLIF(btrim(coalesce(requested_phone, '')), ''), requested_participant_count,
    NULLIF(btrim(coalesce(requested_note, '')), ''), auth.uid ()
  )
  RETURNING id INTO booking_id;

  -- 成团判定：报名人数达到最低人数即自动标记；满员优先。
  UPDATE public.group_tour_departures AS departure
  SET
    status = CASE
      WHEN departure.max_participants IS NOT NULL
        AND booked + requested_participant_count >= departure.max_participants THEN 'full'
      WHEN booked + requested_participant_count >= departure.min_participants THEN 'confirmed'
      ELSE 'open'
    END,
    updated_at = pg_catalog.now ()
  WHERE departure.id = departure_row.id;

  RETURN jsonb_build_object ('status', 'booked', 'booking_id', booking_id);
END;
$$;


REVOKE ALL ON FUNCTION public.upsert_group_tour_product (uuid, text, text, numeric, boolean),
public.upsert_group_tour_departure (uuid, uuid, date, integer, integer, timestamptz, text),
public.create_group_tour_booking (uuid, text, text, integer, text)
FROM
  public,
  anon;


GRANT
EXECUTE ON FUNCTION public.upsert_group_tour_product (uuid, text, text, numeric, boolean),
public.upsert_group_tour_departure (uuid, uuid, date, integer, integer, timestamptz, text),
public.create_group_tour_booking (uuid, text, text, integer, text) TO authenticated,
service_role;
