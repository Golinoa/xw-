/**
 * 彻底删除失败时的展示计算。
 *
 * 服务端把「哪些客户还被订单引用」放在 409 的 `details.blockedCustomers` 里
 * （`ids` 之外没有契约字段：错误详情是自由形状）。这里只做两件事：
 * 把未知形状解析成受控结构，再把长列表折成一条能读完的提示。
 */

export interface PurgeBlockedDetail {
  id?: string;
  name: string;
  orderCount?: number;
}

export interface BlockedCustomersSummary {
  /** 前 `limit` 位客户名称。 */
  names: string[];
  /** 没列出来、只报了数量的客户数。 */
  hidden: number;
  /** 这些被挡住的客户名下订单总数。 */
  orderCount: number;
}

/** `details` 是 unknown：逐项收敛，坏数据丢掉而不是让整个提示炸掉。 */
export function parseBlockedCustomers(details: unknown): PurgeBlockedDetail[] {
  if (typeof details !== 'object' || details === null) return [];
  const raw = (details as { blockedCustomers?: unknown }).blockedCustomers;
  if (!Array.isArray(raw)) return [];
  const parsed: PurgeBlockedDetail[] = [];
  for (const entry of raw) {
    if (typeof entry !== 'object' || entry === null) continue;
    const { id, name, orderCount } = entry as {
      id?: unknown;
      name?: unknown;
      orderCount?: unknown;
    };
    if (typeof name !== 'string' || name.trim() === '') continue;
    parsed.push({
      ...(typeof id === 'string' ? { id } : {}),
      name,
      ...(typeof orderCount === 'number' && Number.isFinite(orderCount) ? { orderCount } : {}),
    });
  }
  return parsed;
}

/** 前 `limit` 位报名字，其余折成数量：一条消息刷满屏幕等于没提示。 */
export function blockedCustomersSummary(
  blocked: readonly PurgeBlockedDetail[],
  limit = 5,
): BlockedCustomersSummary {
  let orderCount = 0;
  for (const item of blocked) orderCount += item.orderCount ?? 0;
  return {
    names: blocked.slice(0, limit).map((item) => item.name),
    hidden: Math.max(0, blocked.length - limit),
    orderCount,
  };
}
