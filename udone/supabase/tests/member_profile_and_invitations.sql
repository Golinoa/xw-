-- 成员昵称、邀请可见性与个人资料（20261218000001_member_profile_and_invitations）。
-- 只验证数据库层：接口层的错误码映射与界面在单测/集成测试里验。
BEGIN;

SELECT
  plan (15);

INSERT INTO
  auth.users (id, aud, role, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
VALUES
  ('f1000000-0000-4000-8000-000000000001', 'authenticated', 'authenticated', 'profile-admin@example.test', '', now(), '{}', '{}', now(), now()),
  ('f1000000-0000-4000-8000-000000000002', 'authenticated', 'authenticated', 'profile-sales@example.test', '', now(), '{}', '{}', now(), now());

INSERT INTO
  public.organizations (id, name, created_by)
VALUES
  ('f2000000-0000-4000-8000-000000000001', 'profile org', 'f1000000-0000-4000-8000-000000000001');

INSERT INTO
  public.organization_members (organization_id, user_id, role)
VALUES
  ('f2000000-0000-4000-8000-000000000001', 'f1000000-0000-4000-8000-000000000001', 'admin'),
  ('f2000000-0000-4000-8000-000000000001', 'f1000000-0000-4000-8000-000000000002', 'sales');

-- 一条待接受、一条已接受：撤销与重发对两者的行为必须不同。
INSERT INTO
  public.organization_invitations (id, organization_id, normalized_email, role, status, invited_by, expires_at)
VALUES
  ('f3000000-0000-4000-8000-000000000001', 'f2000000-0000-4000-8000-000000000001', 'invite-pending@example.test', 'sales', 'pending', 'f1000000-0000-4000-8000-000000000001', now() + interval '7 days'),
  ('f3000000-0000-4000-8000-000000000002', 'f2000000-0000-4000-8000-000000000001', 'invite-accepted@example.test', 'sales', 'accepted', 'f1000000-0000-4000-8000-000000000001', now() + interval '7 days');

SET
  LOCAL ROLE authenticated;

SELECT
  set_config('request.jwt.claims', '{"sub":"f1000000-0000-4000-8000-000000000001","role":"authenticated"}', TRUE);

SELECT
  set_config('request.headers', '{"x-organization-id":"f2000000-0000-4000-8000-000000000001"}', TRUE);

-- 1/2：本人改昵称
SELECT
  lives_ok (
    $$ SELECT * FROM public.set_self_display_name(' 张经理 ') $$,
    'a user can rename themselves'
  );

SELECT
  is (
    (SELECT display_name FROM public.profiles WHERE id = 'f1000000-0000-4000-8000-000000000001'),
    '张经理',
    'the self rename is trimmed and stored'
  );

-- 3/4：管理员改别人的昵称
SELECT
  lives_ok (
    $$ SELECT * FROM public.set_member_display_name('f2000000-0000-4000-8000-000000000001', 'f1000000-0000-4000-8000-000000000002', '李销售') $$,
    'an admin can rename another member'
  );

-- 读回别人的昵称也得跳出 RLS：`profiles` 只让自己看自己那一行。
-- 和本文件后面「another user profile stays untouched」是同一个坑 ——
-- 断言要证明的是「数据被写对了」，不是「我能不能看见别人」。
-- 用 service_role 读（能看见）而不用改产品策略（那才是真放水）。
RESET ROLE;

SET
  local role service_role;

SELECT
  is (
    (SELECT display_name FROM public.profiles WHERE id = 'f1000000-0000-4000-8000-000000000002'),
    '李销售',
    'the member rename is stored'
  );

RESET ROLE;

SET
  LOCAL ROLE authenticated;

-- 5：超长昵称
SELECT
  throws_ok (
    $$ SELECT * FROM public.set_member_display_name('f2000000-0000-4000-8000-000000000001', 'f1000000-0000-4000-8000-000000000002', repeat('名', 41)) $$,
    '22023',
    'Display name is too long',
    'a display name longer than 40 characters is rejected'
  );

-- 6：目标不是本组织成员
SELECT
  throws_ok (
    $$ SELECT * FROM public.set_member_display_name('f2000000-0000-4000-8000-000000000001', 'f1000000-0000-4000-8000-0000000000ff', '无名氏') $$,
    'P0002',
    'Member not found',
    'renaming a non-member fails as missing'
  );

-- 7：邀请列表带邀请人显示名
SELECT
  is (
    (SELECT invited_by_name FROM public.list_organization_invitations('f2000000-0000-4000-8000-000000000001') WHERE invitation_id = 'f3000000-0000-4000-8000-000000000001'),
    '张经理',
    'the invitation list carries the inviter display name'
  );

-- 8/9：撤销待接受邀请
SELECT
  lives_ok (
    $$ SELECT * FROM public.revoke_organization_invitation('f3000000-0000-4000-8000-000000000001') $$,
    'a pending invitation can be revoked'
  );

-- 撤销后的状态经 RPC 回读，不直接查基表。
--
-- `organization_invitations` 刻意只 GRANT 给 service_role、且不建 RLS 策略
-- （见 20261003000004:94 的唯一一条授权）——邀请记录含被邀请人邮箱与临时凭证，
-- 不该让前端直连。原写法用 authenticated 身份直接 SELECT 基表，必然
-- `permission denied`：测试绕过了它自己产品的访问边界。
--
-- 改读 `revoke_organization_invitation` 的返回值：它显式回
-- `(invitation_id, invitation_status)`，状态是函数自己回显的——
-- 比读基表更直接，也顺带证明「撤销」这个动作真的把状态改掉了。
--
-- 不能用 `list_organization_invitations`：它只返回 pending / accepted
-- （20261218000002 的 WHERE 条件），撤销后的记录按设计就不在列表里。
SELECT
  is (
    (
      SELECT invitation_status
      FROM public.revoke_organization_invitation('f3000000-0000-4000-8000-000000000001')
    ),
    'revoked',
    'the revoked invitation is no longer pending'
  );

-- 10：已接受的邀请不能撤销
SELECT
  throws_ok (
    $$ SELECT * FROM public.revoke_organization_invitation('f3000000-0000-4000-8000-000000000002') $$,
    '23514',
    'Invitation was already accepted',
    'an accepted invitation cannot be revoked'
  );

-- 11：重发取数
SELECT
  is (
    (SELECT invitation_email FROM public.invitation_resend_target('f3000000-0000-4000-8000-000000000002')),
    'invite-accepted@example.test',
    'the resend target returns the invited email'
  );

-- 12：未知邀请
SELECT
  throws_ok (
    $$ SELECT * FROM public.invitation_resend_target('f3000000-0000-4000-8000-0000000000ff') $$,
    'P0002',
    'Invitation not found',
    'resending an unknown invitation fails as missing'
  );

-- 13/14：个人资料（本人视角）
SELECT
  is (
    (SELECT organization_name FROM public.get_my_profile()),
    'profile org',
    'the profile reports the organization name'
  );

SELECT
  is (
    (SELECT service_status FROM public.get_my_profile()),
    'none',
    'without an ops subscription the service status is none rather than a made-up date'
  );

-- 15：没有 member.manage 的人不能改别人的昵称
SELECT
  set_config('request.jwt.claims', '{"sub":"f1000000-0000-4000-8000-000000000002","role":"authenticated"}', TRUE);

SELECT
  throws_ok (
    $$ SELECT * FROM public.set_member_display_name('f2000000-0000-4000-8000-000000000001', 'f1000000-0000-4000-8000-000000000001', '篡改') $$,
    '42501',
    'Membership management is not permitted',
    'a member without member.manage cannot rename others'
  );

ROLLBACK;
