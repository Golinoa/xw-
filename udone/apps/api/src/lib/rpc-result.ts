/**
 * PostgREST 的 RPC 返回形状取决于函数的返回类型：
 * `RETURNS TABLE(...)` 给数组，`RETURNS jsonb` 直接给那个对象。
 *
 * 这不是风格问题，是线上事故的成因：2026-12-14 名单改状态把对象当数组取 `rows[0]`，
 * 拿到的永远是 `undefined`，于是「改成功了但接口回 404」——前端弹「报名不存在」，
 * 数据库里状态已经变了。凡是要读 RPC 单行结果的地方，都走这里。
 */
export function firstRpcRow<T>(value: T | T[] | null | undefined): T | null {
  if (value === null || value === undefined) return null;
  return Array.isArray(value) ? (value[0] ?? null) : value;
}
