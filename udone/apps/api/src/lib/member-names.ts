import type { RestClient } from './rest-client';

/**
 * 批量取创建人显示名。
 *
 * 三个主数据列表（供应商 / 线路 / 客户）的「添加人」列来自这里：`created_by` 是
 * `auth.users.id`，页面上要的是名字，所以统一走 SECURITY DEFINER 的
 * `list_member_display_names()`（它按当前组织回 member→profile 的映射）。
 *
 * 取不到时退回 id 前 8 位而不是空串：名字为空时至少还能看出「是同一个账号建的」，
 * 而空串会让人以为这条数据没有创建人。
 *
 * RPC 失败不抛错——「添加人」是附加信息，不该因为它把整个列表打成 500。
 */
export async function loadMemberDisplayNames(
  client: RestClient,
  organizationId: string,
  userIds: Array<string | null | undefined>,
): Promise<Map<string, string>> {
  const unique = [...new Set(userIds.filter((id): id is string => Boolean(id)))];
  if (unique.length === 0) return new Map();
  const members = await client
    .rest<Array<{ user_id: string; display_name: string | null }>>(
      'rpc/list_member_display_names',
      { organizationId },
    )
    .catch(() => []);
  const wanted = new Set(unique);
  const names = new Map<string, string>();
  for (const member of members ?? []) {
    if (!wanted.has(member.user_id)) continue;
    names.set(member.user_id, member.display_name ?? member.user_id.slice(0, 8));
  }
  return names;
}

/** 聚合列在 PostgREST 里可能是 number 也可能是 string（numeric / bigint 走 JSON 时都可能变字符串）。 */
export function toNumber(value: unknown): number {
  if (value === null || value === undefined) return 0;
  const parsed = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}
