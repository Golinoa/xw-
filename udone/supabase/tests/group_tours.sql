-- D5 散拼团：计调配团期（最低人数可编辑），销售报名，成团状态按人数自动判定。
BEGIN;

SELECT
  plan (8);

INSERT INTO
  auth.users (
    id,
    aud,
    role,
    email,
    encrypted_password,
    email_confirmed_at,
    raw_app_meta_data,
    raw_user_meta_data,
    created_at,
    updated_at
  )
VALUES
  (
    'd1000000-0000-4000-8000-000000000001',
    'authenticated',
    'authenticated',
    'group-tour@example.test',
    '',
    now(),
    '{}',
    '{}',
    now(),
    now()
  );

INSERT INTO
  public.organizations (id, name, created_by)
VALUES
  ('d2000000-0000-4000-8000-000000000001', 'group tour org', 'd1000000-0000-4000-8000-000000000001');

INSERT INTO
  public.organization_members (organization_id, user_id, role)
VALUES
  ('d2000000-0000-4000-8000-000000000001', 'd1000000-0000-4000-8000-000000000001', 'departure');

SET
  local role authenticated;

SELECT
  set_config(
    'request.headers',
    '{"x-organization-id":"d2000000-0000-4000-8000-000000000001"}',
    TRUE
  );

SELECT
  set_config(
    'request.jwt.claims',
    '{"sub":"d1000000-0000-4000-8000-000000000001","role":"authenticated"}',
    TRUE
  );

SELECT
  is (
    (
      public.upsert_group_tour_product (
        NULL,
        '云南六日散拼',
        '昆明大理丽江',
        2000,
        TRUE
      )
    ) ->> 'status',
    'saved',
    'a tour operator creates a product'
  );

SELECT
  is (
    (
      public.upsert_group_tour_departure (
        NULL,
        (
          SELECT
            id
          FROM
            public.group_tour_products
          LIMIT
            1
        ),
        '2027-06-01'::date,
        2,
        NULL,
        NULL,
        'open'
      )
    ) ->> 'status',
    'saved',
    'a departure with an editable minimum is created'
  );

SELECT
  is (
    (
      public.create_group_tour_booking (
        (
          SELECT
            id
          FROM
            public.group_tour_departures
          LIMIT
            1
        ),
        '张三',
        '13800000000',
        1,
        NULL
      )
    ) ->> 'status',
    'booked',
    'a single participant can book'
  );

SELECT
  is (
    (
      SELECT
        status
      FROM
        public.group_tour_departures
      LIMIT
        1
    ),
    'open',
    'one participant is below the editable minimum'
  );

SELECT
  is (
    (
      public.create_group_tour_booking (
        (
          SELECT
            id
          FROM
            public.group_tour_departures
          LIMIT
            1
        ),
        '李四',
        NULL,
        1,
        NULL
      )
    ) ->> 'status',
    'booked',
    'a second participant can book'
  );

SELECT
  is (
    (
      SELECT
        status
      FROM
        public.group_tour_departures
      LIMIT
        1
    ),
    'confirmed',
    'reaching the minimum automatically confirms the departure'
  );

SELECT
  is (
    (
      public.upsert_group_tour_departure (
        (
          SELECT
            id
          FROM
            public.group_tour_departures
          LIMIT
            1
        ),
        NULL,
        NULL,
        2,
        2,
        NULL,
        'open'
      )
    ) ->> 'status',
    'saved',
    'the minimum can be edited after bookings exist'
  );

SELECT
  ok (
    (
      SELECT
        count(*) = 2
      FROM
        public.group_tour_bookings
    ) IS TRUE,
    'both bookings are recorded'
  );

ROLLBACK;
