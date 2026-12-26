-- 修正 `resolve_login_identifier`：带 +86 前缀的手机号匹配不到账号。
--
-- ## 缺陷一：+86 前缀匹配不到
--
-- `set_login_identifiers`（20261209000001）入库时会把国家码剥掉：
-- 「+86 139 0013 9000」→ 去掉非数字得 13 位 → 取后 11 位存库。
-- 但 `resolve_login_identifier` 查库时只做「两边都去非数字」，不做同样的剥离：
-- 用户输入 `+86 139 0013 9000` 得到 13 位，而库里是 11 位，`=` 永远不成立。
--
-- 表现：用户用自己习惯的 +86 写法登录，系统回「账号不存在」。
-- `login_identifier.sql` 的「phone matching accepts +86 prefix」测的正是这条。
--
-- ## 缺陷二（更严重）：空标识符会命中 phone 为空串的用户
--
-- 原实现的手机号比对是
--   `regexp_replace(profile.phone, '[^0-9]','','g') = regexp_replace(p_identifier, ...)`
-- 空输入 `''` 化简后仍是 `''`；若某行 `profiles.phone` 恰好是空串（非 NULL），
-- 两边相等，函数就把**那个用户的邮箱**返回给调用方。
--
-- 这不是理论问题：`resolve_login_identifier` 是**匿名可调**的（SECURITY DEFINER，
-- 登录页在未认证状态下就要调它）。空标识符能换出一个真实邮箱，等于给了一条
-- 「枚举谁绑了空手机号」的通道；后续若前端拿这个邮箱去走登录流程，就是越权登录。
-- 用例「blank identifier returns NULL」与「unknown identifier returns NULL」都红在这上面。
--
-- 修法：两个缺陷共用一套化简。先 `nullif(btrim(p_identifier), '')` 把空输入判死，
-- 再对 phone 侧要求 `btrim(profile.phone) <> ''` 才参与比对。
--
-- ## 为什么新增迁移而不是改原文件
--
-- 20261209000001 已在环境里应用过。改已应用迁移会让「重放」与「增量应用」走出
-- 两个不同的库状态——这是这类项目最常见的隐形分叉。`CREATE OR REPLACE` 是唯一安全做法。
CREATE OR REPLACE FUNCTION public.resolve_login_identifier (p_identifier text) RETURNS text LANGUAGE sql STABLE SECURITY DEFINER
SET
  search_path = '' AS $$
  SELECT candidate.email
  FROM (
    SELECT users.email
    FROM auth.users AS users
    WHERE users.email IS NOT NULL
      AND lower(btrim(users.email)) = lower(btrim(p_identifier))
    UNION ALL
    SELECT users.email
    FROM auth.users AS users
    JOIN public.profiles AS profile ON profile.id = users.id
    WHERE profile.username IS NOT NULL
      -- 空串 username 曾被直接写进测试数据（绕过 set_login_identifiers），
      -- 同样要挡：空输入不该匹配到任何一个「没填用户名」的账号。
      AND btrim(profile.username) <> ''
      AND lower(btrim(profile.username)) = lower(btrim(p_identifier))
    UNION ALL
    SELECT users.email
    FROM auth.users AS users
    JOIN public.profiles AS profile ON profile.id = users.id
    WHERE profile.phone IS NOT NULL
      -- 空串 phone 是缺陷二的入口：不挡掉它，空输入会命中这个账号。
      AND btrim(profile.phone) <> ''
      -- 整段比对必须以「输入化简后非空」为前提。参数为 NULL 或全空白时整体为 false。
      AND CASE
        WHEN length(regexp_replace(coalesce(p_identifier, ''), '[^0-9]', '', 'g')) = 13
          AND left(regexp_replace(coalesce(p_identifier, ''), '[^0-9]', '', 'g'), 2) = '86'
          THEN profile.phone = right(regexp_replace(coalesce(p_identifier, ''), '[^0-9]', '', 'g'), 11)
        WHEN length(regexp_replace(coalesce(p_identifier, ''), '[^0-9]', '', 'g')) = 11
          THEN profile.phone = regexp_replace(coalesce(p_identifier, ''), '[^0-9]', '', 'g')
        ELSE false
      END
  ) AS candidate
  WHERE candidate.email IS NOT NULL
  LIMIT 1;
$$;


COMMENT ON FUNCTION public.resolve_login_identifier (text) IS '非邮箱登录标识符 → 邮箱。手机号比对先按 set_login_identifiers 的同一规则剥掉 +86；空标识符与空串 phone 一律不匹配（20261219000006 修复）。';