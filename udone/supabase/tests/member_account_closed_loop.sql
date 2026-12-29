-- 员工账户管理闭环：列表/详情邮箱可见性、创建成员、软删除、重新启用、重置密码审计。
-- 只验证数据库层；Auth Admin 建号/改密与 API 错误码映射在 Vitest 单测与本地集成栈验证。
BEGIN;


SELECT
  plan (36);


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
    '91000000-0000-4000-8000-000000000001',
    'authenticated',
    'authenticated',
    'account-admin@example.test',
    '',
    now(),
    '{}',
    '{}',
    now(),
    now()
  ),
  (
    '91000000-0000-4000-8000-000000000002',
    'authenticated',
    'authenticated',
    'account-sales@example.test',
    '',
    now(),
    '{}',
    '{}',
    now(),
    now()
  ),
  (
    '91000000-0000-4000-8000-000000000003',
    'authenticated',
    'authenticated',
    'account-admin2@example.test',
    '',
    now(),
    '{}',
    '{}',
    now(),
    now()
  ),
  (
    '91000000-0000-4000-8000-000000000004',
    'authenticated',
    'authenticated',
    'account-new@example.test',
    '',
    now(),
    '{}',
    '{}',
    now(),
    now()
  ),
  (
    '91000000-0000-4000-8000-000000000005',
    'authenticated',
    'authenticated',
    'account-deleted@example.test',
    '',
    now(),
    '{}',
    '{}',
    now(),
    now()
  ),
  (
    '91000000-0000-4000-8000-000000000006',
    'authenticated',
    'authenticated',
    'account-outsider@example.test',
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
  (
    '92000000-0000-4000-8000-000000000001',
    'account org one',
    '91000000-0000-4000-8000-000000000001'
  ),
  (
    '92000000-0000-4000-8000-000000000002',
    'account org two',
    '91000000-0000-4000-8000-000000000006'
  );


INSERT INTO
  public.organization_members (organization_id, user_id, role, status)
VALUES
  (
    '92000000-0000-4000-8000-000000000001',
    '91000000-0000-4000-8000-000000000001',
    'admin',
    'active'
  ),
  (
    '92000000-0000-4000-8000-000000000001',
    '91000000-0000-4000-8000-000000000002',
    'sales',
    'active'
  ),
  (
    '92000000-0000-4000-8000-000000000001',
    '91000000-0000-4000-8000-000000000003',
    'admin',
    'active'
  ),
  (
    '92000000-0000-4000-8000-000000000001',
    '91000000-0000-4000-8000-000000000005',
    'operator',
    'disabled'
  ),
  (
    '92000000-0000-4000-8000-000000000001',
    '91000000-0000-4000-8000-000000000006',
    'operator',
    'disabled'
  ),
  (
    '92000000-0000-4000-8000-000000000002',
    '91000000-0000-4000-8000-000000000006',
    'admin',
    'active'
  );


UPDATE public.organization_members
SET
  deleted_at = now(),
  deleted_by = '91000000-0000-4000-8000-000000000001'
WHERE
  organization_id = '92000000-0000-4000-8000-000000000001'
  AND user_id IN (
    '91000000-0000-4000-8000-000000000005',
    '91000000-0000-4000-8000-000000000006'
  );


INSERT INTO
  public.profiles (id, display_name)
VALUES
  ('91000000-0000-4000-8000-000000000001', '管理员一'),
  ('91000000-0000-4000-8000-000000000002', '销售甲'),
  ('91000000-0000-4000-8000-000000000003', '管理员二'),
  ('91000000-0000-4000-8000-000000000005', '已删除员工');


SET
  LOCAL ROLE authenticated;


SELECT
  set_config(
    'request.jwt.claims',
    '{"sub":"91000000-0000-4000-8000-000000000001","role":"authenticated"}',
    TRUE
  );


SELECT
  set_config(
    'request.headers',
    '{"x-organization-id":"92000000-0000-4000-8000-000000000001"}',
    TRUE
  );


-- 1/2/3：管理员列表拿到邮箱与加入时间，且不包含软删除成员。
SELECT
  IS (
    (
      SELECT
        count(*)::int
      FROM
        public.list_organization_member_accounts ('92000000-0000-4000-8000-000000000001')
    ),
    3,
    'the member account list excludes soft-deleted members'
  );


SELECT
  IS (
    (
      SELECT
        email
      FROM
        public.list_organization_member_accounts ('92000000-0000-4000-8000-000000000001')
      WHERE
        user_id = '91000000-0000-4000-8000-000000000002'
    ),
    'account-sales@example.test',
    'a manager sees member email addresses'
  );


SELECT
  ok (
    (
      SELECT
        created_at IS NOT NULL
      FROM
        public.list_organization_member_accounts ('92000000-0000-4000-8000-000000000001')
      WHERE
        user_id = '91000000-0000-4000-8000-000000000002'
    ),
    'the member account list carries the join time'
  );


-- 4：没有 member.manage 的成员看列表拿不到邮箱（值为 NULL）。
SELECT
  set_config(
    'request.jwt.claims',
    '{"sub":"91000000-0000-4000-8000-000000000002","role":"authenticated"}',
    TRUE
  );


SELECT
  IS (
    (
      SELECT
        email
      FROM
        public.list_organization_member_accounts ('92000000-0000-4000-8000-000000000001')
      WHERE
        user_id = '91000000-0000-4000-8000-000000000002'
    ),
    NULL::text,
    'a non-manager member does not receive colleague email addresses'
  );


-- 5：普通成员不能创建员工账户。
SELECT
  throws_ok (
    $$ SELECT * FROM public.create_organization_member_account('92000000-0000-4000-8000-000000000001', '91000000-0000-4000-8000-000000000004', 'sales', '新员工') $$,
    '42501',
    'Membership management is not permitted',
    'a member without member.manage cannot create an account'
  );


-- 6：跨组织调用（身份属于组织一但请求上下文伪造为组织二）被拒。
SELECT
  set_config(
    'request.headers',
    '{"x-organization-id":"92000000-0000-4000-8000-000000000002"}',
    TRUE
  );


SELECT
  throws_ok (
    $$ SELECT * FROM public.list_organization_member_accounts('92000000-0000-4000-8000-000000000002') $$,
    '42501',
    'Members are not visible in this organization',
    'a member cannot list another organization roster'
  );


SELECT
  set_config(
    'request.headers',
    '{"x-organization-id":"92000000-0000-4000-8000-000000000001"}',
    TRUE
  );


SELECT
  set_config(
    'request.jwt.claims',
    '{"sub":"91000000-0000-4000-8000-000000000001","role":"authenticated"}',
    TRUE
  );


-- 7：详情含邮箱与显示名。
SELECT
  IS (
    (
      SELECT
        email || '|' || display_name || '|' || role || '|' || status
      FROM
        public.get_organization_member_account (
          '92000000-0000-4000-8000-000000000001',
          '91000000-0000-4000-8000-000000000002'
        )
    ),
    'account-sales@example.test|销售甲|sales|active',
    'the member detail carries email, display name, role and status'
  );


-- 8：软删除成员对详情视为不存在。
SELECT
  throws_ok (
    $$ SELECT * FROM public.get_organization_member_account('92000000-0000-4000-8000-000000000001', '91000000-0000-4000-8000-000000000005') $$,
    'P0002',
    'Member not found',
    'a soft-deleted member is not found in the detail'
  );


-- 9/10：创建成员行 + 昵称回读。
SELECT
  lives_ok (
    $$ SELECT * FROM public.create_organization_member_account('92000000-0000-4000-8000-000000000001', '91000000-0000-4000-8000-000000000004', 'departure', ' 新计调 ') $$,
    'an admin can create a member account row for an existing auth user'
  );


SELECT
  IS (
    (
      SELECT
        role || '|' || status || '|' || display_name
      FROM
        public.get_organization_member_account (
          '92000000-0000-4000-8000-000000000001',
          '91000000-0000-4000-8000-000000000004'
        )
    ),
    'departure|active|新计调',
    'the created membership is stored with trimmed display name'
  );


-- 11/12/13/14：重复创建、非法角色、昵称超长、auth 用户不存在。
SELECT
  throws_ok (
    $$ SELECT * FROM public.create_organization_member_account('92000000-0000-4000-8000-000000000001', '91000000-0000-4000-8000-000000000004', 'sales', NULL) $$,
    '23505',
    'Member already exists',
    'creating a member that already exists is rejected'
  );


SELECT
  throws_ok (
    $$ SELECT * FROM public.create_organization_member_account('92000000-0000-4000-8000-000000000001', '91000000-0000-4000-8000-000000000004', 'guide', NULL) $$,
    '22023',
    'Invalid member account',
    'creating a member with an unknown role is rejected'
  );


SELECT
  throws_ok (
    $$ SELECT * FROM public.create_organization_member_account('92000000-0000-4000-8000-000000000001', '91000000-0000-4000-8000-000000000004', 'sales', repeat('名', 41)) $$,
    '22023',
    'Display name is too long',
    'a display name longer than 40 characters is rejected'
  );


SELECT
  throws_ok (
    $$ SELECT * FROM public.create_organization_member_account('92000000-0000-4000-8000-000000000001', '91000000-0000-4000-8000-0000000000ff', 'sales', NULL) $$,
    'P0002',
    'Member not found',
    'creating a member for a missing auth user is rejected'
  );


-- 15/16：更新/改昵称对软删除成员视为不存在。
SELECT
  throws_ok (
    $$ SELECT * FROM public.update_organization_member('92000000-0000-4000-8000-000000000001', '91000000-0000-4000-8000-000000000005', 'sales', 'active') $$,
    'P0002',
    'Member not found',
    'a soft-deleted member cannot be updated'
  );


SELECT
  throws_ok (
    $$ SELECT * FROM public.set_member_display_name('92000000-0000-4000-8000-000000000001', '91000000-0000-4000-8000-000000000005', '复活') $$,
    'P0002',
    'Member not found',
    'a soft-deleted member cannot be renamed'
  );


-- 17：不能删除自己。
SELECT
  throws_ok (
    $$ SELECT * FROM public.soft_delete_organization_member('92000000-0000-4000-8000-000000000001', '91000000-0000-4000-8000-000000000001') $$,
    '23514',
    'You cannot delete your own account',
    'an admin cannot delete their own account'
  );


-- 18：另一位管理员软删除普通成员。
SELECT
  set_config(
    'request.jwt.claims',
    '{"sub":"91000000-0000-4000-8000-000000000003","role":"authenticated"}',
    TRUE
  );


SELECT
  IS (
    (
      SELECT
        status
      FROM
        public.soft_delete_organization_member (
          '92000000-0000-4000-8000-000000000001',
          '91000000-0000-4000-8000-000000000002'
        )
    ),
    'disabled',
    'another admin can soft-delete a regular member'
  );


-- 19/20/21：删除后列表不含、详情 404、更新 404。
SELECT
  set_config(
    'request.jwt.claims',
    '{"sub":"91000000-0000-4000-8000-000000000001","role":"authenticated"}',
    TRUE
  );


SELECT
  IS (
    (
      SELECT
        count(*)::int
      FROM
        public.list_organization_member_accounts ('92000000-0000-4000-8000-000000000001')
      WHERE
        user_id = '91000000-0000-4000-8000-000000000002'
    ),
    0,
    'the soft-deleted member disappears from the list'
  );


SELECT
  throws_ok (
    $$ SELECT * FROM public.get_organization_member_account('92000000-0000-4000-8000-000000000001', '91000000-0000-4000-8000-000000000002') $$,
    'P0002',
    'Member not found',
    'a soft-deleted member is not found in the detail'
  );


SELECT
  throws_ok (
    $$ SELECT * FROM public.update_organization_member('92000000-0000-4000-8000-000000000001', '91000000-0000-4000-8000-000000000002', 'sales', 'active') $$,
    'P0002',
    'Member not found',
    'a soft-deleted member cannot be updated'
  );


-- 22：软删除成员可被同邮箱回收（大小写与空白归一）。
SELECT
  IS (
    (
      SELECT
        user_id
      FROM
        public.find_reclaimable_member_account (
          '92000000-0000-4000-8000-000000000001',
          ' ACCOUNT-SALES@example.test '
        )
    ),
    '91000000-0000-4000-8000-000000000002'::uuid,
    'a deleted member without other active memberships is reclaimable by email'
  );


-- 23：另一个已删除但仍在别的组织有效的账号不可回收（避免跨组织抢账号）。
SELECT
  IS (
    (
      SELECT
        count(*)::int
      FROM
        public.find_reclaimable_member_account (
          '92000000-0000-4000-8000-000000000001',
          'account-outsider@example.test'
        )
    ),
    0,
    'an email that still has a non-deleted membership elsewhere is not reclaimable'
  );


-- 24/25：同邮箱重新创建复用原行并清空删除标记。
SELECT
  IS (
    (
      SELECT
        role || '|' || status || '|' || display_name
      FROM
        public.create_organization_member_account (
          '92000000-0000-4000-8000-000000000001',
          '91000000-0000-4000-8000-000000000002',
          'finance',
          '销售乙'
        )
    ),
    'finance|active|销售乙',
    'recreating a deleted member reactivates the same row with the new role and name'
  );


SELECT
  IS (
    (
      SELECT
        count(*)::int
      FROM
        public.list_organization_member_accounts ('92000000-0000-4000-8000-000000000001')
      WHERE
        user_id = '91000000-0000-4000-8000-000000000002'
    ),
    1,
    'the reactivated member is visible again'
  );


-- 26/27/28：重置密码审计落库、已删除成员拒绝、非管理员拒绝。
SELECT
  lives_ok (
    $$ SELECT public.record_member_password_reset('92000000-0000-4000-8000-000000000001', '91000000-0000-4000-8000-000000000002') $$,
    'a manager can record a password reset audit event'
  );


SELECT
  throws_ok (
    $$ SELECT public.record_member_password_reset('92000000-0000-4000-8000-000000000001', '91000000-0000-4000-8000-000000000005') $$,
    'P0002',
    'Member not found',
    'a password reset cannot be recorded for a soft-deleted member'
  );


SELECT
  set_config(
    'request.jwt.claims',
    '{"sub":"91000000-0000-4000-8000-000000000002","role":"authenticated"}',
    TRUE
  );


SELECT
  throws_ok (
    $$ SELECT public.record_member_password_reset('92000000-0000-4000-8000-000000000001', '91000000-0000-4000-8000-000000000001') $$,
    '42501',
    'Membership management is not permitted',
    'a member without member.manage cannot record a password reset'
  );


-- 29/30/31：审计记录数量与内容（密码不落审计）。
SELECT
  set_config(
    'request.jwt.claims',
    '{"sub":"91000000-0000-4000-8000-000000000001","role":"authenticated"}',
    TRUE
  );


SELECT
  IS (
    (
      SELECT
        count(*)::int
      FROM
        public.audit_events
      WHERE
        organization_id = '92000000-0000-4000-8000-000000000001'
        AND action = 'member.deleted'
    ),
    1,
    'soft deleting a member writes one member.deleted audit event'
  );


SELECT
  IS (
    (
      SELECT
        metadata
      FROM
        public.audit_events
      WHERE
        organization_id = '92000000-0000-4000-8000-000000000001'
        AND action = 'member.password_reset'
      LIMIT
        1
    ),
    '{}'::jsonb,
    'the password reset audit event never stores password material'
  );


SELECT
  IS (
    (
      SELECT
        count(*)::int
      FROM
        public.audit_events
      WHERE
        organization_id = '92000000-0000-4000-8000-000000000001'
        AND action = 'member.account_created'
    ),
    2,
    'creating and reactivating a member each write member.account_created'
  );


-- 32：没有 member.manage 的成员不能软删除成员。
SELECT
  set_config(
    'request.jwt.claims',
    '{"sub":"91000000-0000-4000-8000-000000000002","role":"authenticated"}',
    TRUE
  );


SELECT
  throws_ok (
    $$ SELECT * FROM public.soft_delete_organization_member('92000000-0000-4000-8000-000000000001', '91000000-0000-4000-8000-000000000001') $$,
    '42501',
    'Membership management is not permitted',
    'a member without member.manage cannot soft-delete anyone'
  );


-- 33：第一位管理员把第二位管理员降为销售，只剩自己一个启用管理员。
SELECT
  set_config(
    'request.jwt.claims',
    '{"sub":"91000000-0000-4000-8000-000000000001","role":"authenticated"}',
    TRUE
  );


SELECT
  lives_ok (
    $$ SELECT * FROM public.update_organization_member('92000000-0000-4000-8000-000000000001', '91000000-0000-4000-8000-000000000003', 'sales', 'active') $$,
    'one admin can demote the other while keeping itself active'
  );


-- 34：给销售岗临时加 member.manage 覆盖，验证非 admin 调用者也不能删除最后一名启用管理员。
RESET ROLE;


INSERT INTO
  public.organization_role_permission_overrides (organization_id, role, permissions)
VALUES
  (
    '92000000-0000-4000-8000-000000000001',
    'sales',
    ARRAY['organization.read', 'member.manage']
  );


SET
  LOCAL ROLE authenticated;


SELECT
  set_config(
    'request.jwt.claims',
    '{"sub":"91000000-0000-4000-8000-000000000003","role":"authenticated"}',
    TRUE
  );


SELECT
  throws_ok (
    $$ SELECT * FROM public.soft_delete_organization_member('92000000-0000-4000-8000-000000000001', '91000000-0000-4000-8000-000000000001') $$,
    '23514',
    'Organization must retain an active admin',
    'deleting the last active admin is rejected even for an overridden manager role'
  );


-- 35/36：直接读表隐藏软删除成员；authenticated 不能绕过 RPC 直接改 deleted_at。
SELECT
  set_config(
    'request.jwt.claims',
    '{"sub":"91000000-0000-4000-8000-000000000001","role":"authenticated"}',
    TRUE
  );


SELECT
  IS (
    (
      SELECT
        count(*)::int
      FROM
        public.organization_members
    ),
    4,
    'direct table reads expose only non-deleted members'
  );


SELECT
  throws_ok (
    $$ UPDATE public.organization_members SET deleted_at = NULL WHERE organization_id = '92000000-0000-4000-8000-000000000001' $$,
    '42501',
    NULL,
    'authenticated members cannot clear deleted_at directly without the RPC'
  );


SELECT
  *
FROM
  finish ();


ROLLBACK;