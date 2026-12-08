/**
 * 全局 5xx toast 去重器。
 *
 * 后端不可用时，一个页面往往并发发出多个请求；api-client 每次最终失败都会
 * 派发一次 SERVER_ERROR_EVENT。若不去重，同样一句「服务暂时不可用」会连弹数条，
 * 盖住页面内容。这里按文案去重：同一句在窗口期内只放行第一次。
 * 不同文案（例如权限错误与服务错误）互不影响，仍各自提示。
 */
export function createToastDeduplicator(windowMs = 5000) {
  let lastText = '';
  let lastAt = Number.NEGATIVE_INFINITY;

  return function shouldShow(text: string, now: number = Date.now()): boolean {
    if (text === lastText && now - lastAt < windowMs) return false;
    lastText = text;
    lastAt = now;
    return true;
  };
}
