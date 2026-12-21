-- D5 散拼团：计调配团期（最低人数可编辑），销售报名，成团状态按人数自动判定。
BEGIN;

SELECT
  plan (20);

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

-- 另一个组织：用于验证跨组织隔离（当前会话只有前一个组织的成员身份）。
INSERT INTO
  public.organizations (id, name, created_by)
VALUES
  ('d2000000-0000-4000-8000-000000000002', 'other group tour org', 'd1000000-0000-4000-8000-000000000001');

INSERT INTO
  public.group_tour_products (id, organization_id, name, price, created_by)
VALUES
  ('d3000000-0000-4000-8000-000000000001', 'd2000000-0000-4000-8000-000000000002', '外团散拼', 1000, 'd1000000-0000-4000-8000-000000000001');

INSERT INTO
  public.group_tour_departures (id, organization_id, product_id, departure_date, min_participants, status, created_by)
VALUES
  ('d4000000-0000-4000-8000-000000000001', 'd2000000-0000-4000-8000-000000000002', 'd3000000-0000-4000-8000-000000000001', '2027-09-01', 1, 'open', 'd1000000-0000-4000-8000-000000000001');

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

-- 满员优先：min=2 max=3，报满 3 人后应标 full 而不是 confirmed。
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
          WHERE
            organization_id = 'd2000000-0000-4000-8000-000000000001'
          LIMIT
            1
        ),
        '2027-07-01'::date,
        2,
        3,
        NULL,
        'open'
      )
    ) ->> 'status',
    'saved',
    'a departure with a maximum is created'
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
          WHERE
            departure_date = '2027-07-01'
          LIMIT
            1
        ),
        '王五',
        NULL,
        2,
        NULL
      )
    ) ->> 'status',
    'booked',
    'two participants can book the capped departure'
  );

SELECT
  is (
    (
      SELECT
        status
      FROM
        public.group_tour_departures
      WHERE
        departure_date = '2027-07-01'
    ),
    'confirmed',
    'reaching the minimum without filling the cap confirms the departure'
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
          WHERE
            departure_date = '2027-07-01'
          LIMIT
            1
        ),
        '赵六',
        NULL,
        1,
        NULL
      )
    ) ->> 'status',
    'booked',
    'the last seat can be booked'
  );

SELECT
  is (
    (
      SELECT
        status
      FROM
        public.group_tour_departures
      WHERE
        departure_date = '2027-07-01'
    ),
    'full',
    'filling the cap marks the departure full instead of confirmed'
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
          WHERE
            departure_date = '2027-07-01'
          LIMIT
            1
        ),
        '孙七',
        NULL,
        1,
        NULL
      )
    ) ->> 'status',
    'departure_full',
    'booking past the cap is rejected as departure_full'
  );

SELECT
  is (
    (
      SELECT
        coalesce(sum(participant_count), 0)
      FROM
        public.group_tour_bookings
      WHERE
        departure_id = (
          SELECT
            id
          FROM
            public.group_tour_departures
          WHERE
            departure_date = '2027-07-01'
        )
    ),
    3::bigint,
    'the rejected booking is not recorded'
  );

-- 报名截止：过了截止时间后拒绝报名。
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
          WHERE
            organization_id = 'd2000000-0000-4000-8000-000000000001'
          LIMIT
            1
        ),
        '2027-08-01'::date,
        1,
        NULL,
        pg_catalog.now () - interval '1 day',
        'open'
      )
    ) ->> 'status',
    'saved',
    'a departure with a past registration deadline is created'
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
          WHERE
            departure_date = '2027-08-01'
          LIMIT
            1
        ),
        '周八',
        NULL,
        1,
        NULL
      )
    ) ->> 'status',
    'registration_closed',
    'booking after the registration deadline is rejected'
  );

-- 已取消的团期不能再报名。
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
          WHERE
            organization_id = 'd2000000-0000-4000-8000-000000000001'
          LIMIT
            1
        ),
        '2027-09-01'::date,
        1,
        NULL,
        NULL,
        'cancelled'
      )
    ) ->> 'status',
    'saved',
    'a cancelled departure is created'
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
          WHERE
            departure_date = '2027-09-01'
            AND organization_id = 'd2000000-0000-4000-8000-000000000001'
          LIMIT
            1
        ),
        '吴九',
        NULL,
        1,
        NULL
      )
    ) ->> 'status',
    'departure_not_found',
    'booking a cancelled departure is rejected as departure_not_found'
  );

-- 跨组织隔离：本组织成员不能给别的组织的团期报名。
SELECT
  is (
    (
      public.create_group_tour_booking (
        'd4000000-0000-4000-8000-000000000001',
        '郑十',
        NULL,
        1,
        NULL
      )
    ) ->> 'status',
    'departure_not_found',
    'a member of another organization cannot book this departure'
  );

ROLLBACK;
