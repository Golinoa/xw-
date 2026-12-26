import type { ApiEnvironment } from '../../middleware/auth';
import { createServiceRestClient } from '../../lib/rest-client';

/**
 * 每日首页提醒：按岗位写站内通知。
 *
 * 客户：「提醒在首页显示的同时，还要发消息。」
 *
 * ## 为什么挂在这里（scheduled）而不是请求链里
 *
 * 提醒是「今天该看什么」的日粒度结论。写在请求链里（比如每次有人打开首页
 * 就写一条）会变成：刷新一次写一条，通知面板被刷爆。
 *
 * ## 为什么只调一次、不传日期
 *
 * 函数自己取「今天」（Asia/Shanghai），并由它**按天幂等**（今天已写过就跳过）。
 * 这里只负责把它叫醒；判断逻辑在 SQL 里，与 `tenant_home_reminders()` 同一套口径。
 *
 * ## 为什么用 service_role 客户端
 *
 * 定时任务没有用户 JWT（没有 auth.uid()），而 `notify_home_reminders` 需要
 * 读写全租户的通知（它自己是 SECURITY DEFINER，但函数本身也只授权给
 * service_role 执行）。这是基础设施式的跨租户作业，不是业务读写。
 *
 * ## 失败不抛
 *
 * scheduled 的失败不会有人看到，抛出去只会让整个 cron 记一次错误；
 * 这里吞掉并返回 0——提醒不是关键路径，明天还会再跑。
 */
export async function runHomeReminders(env: ApiEnvironment['Bindings']): Promise<number> {
  const client = createServiceRestClient(env);
  try {
    const result = await client.rest<number>('rpc/notify_home_reminders', {
      method: 'POST',
      body: {},
    });
    return typeof result === 'number' ? result : 0;
  } catch {
    return 0;
  }
}
