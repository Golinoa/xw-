import type { StorageAdapter } from './adapter';

/**
 * 附件回收的通用部分（P3-19）。
 *
 * 四条回收路径（删天 / 覆盖保存 / 删线路 / 换封面）语义相同：
 * DB 先删掉不再被引用的 `tenant_attachments` 行并返回 storage_path，
 * Worker 再拿着路径去删对象。DB 不认识对象存储，所以对象删除只能在 Worker 做。
 */
export interface PurgedAttachment {
  attachmentId: string;
  storagePath: string;
}

/** RPC 返回 `{ status, removed: [{attachmentId, storagePath}] }`；形状不对就当没有。 */
export function parsePurgedAttachments(payload: unknown): PurgedAttachment[] {
  if (!payload || typeof payload !== 'object') return [];
  const rows = (payload as { removed?: unknown }).removed;
  if (!Array.isArray(rows)) return [];
  return rows.flatMap((row) => {
    if (!row || typeof row !== 'object') return [];
    const attachmentId = (row as { attachmentId?: unknown }).attachmentId;
    const storagePath = (row as { storagePath?: unknown }).storagePath;
    if (
      typeof attachmentId !== 'string' ||
      typeof storagePath !== 'string' ||
      storagePath === ''
    ) {
      return [];
    }
    return [{ attachmentId, storagePath }];
  });
}

/**
 * 逐个删对象。
 *
 * 失败不回滚也不上报 500：行已经没了，用户看到的是成功；对象留在桶里是孤儿，
 * 可用日志（event + storagePath）手工重试。让一次成功的删除因对象回收失败变 503，
 * 只会让用户对已经消失的附件反复重试。
 */
export async function deletePurgedObjects(
  adapter: Pick<StorageAdapter, 'deleteObject'>,
  removed: readonly PurgedAttachment[],
  event: string,
): Promise<number> {
  let failures = 0;
  for (const item of removed) {
    try {
      await adapter.deleteObject(item.storagePath);
    } catch (cause) {
      failures += 1;
      console.warn(
        JSON.stringify({
          event,
          attachmentId: item.attachmentId,
          storagePath: item.storagePath,
          message: cause instanceof Error ? cause.message : String(cause),
        }),
      );
    }
  }
  return failures;
}
