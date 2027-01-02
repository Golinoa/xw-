import type { useAuthStore } from '#/store';

import { compressImage } from '#/lib/image-compress';
import { uploadToSignedUrl } from '#/lib/upload-signed';

type AuthStore = ReturnType<typeof useAuthStore>;

/** 线路图只走这两个实体类型；`route_itinerary_item` 按设计 M4 后置。 */
export type RouteImageEntityType = 'route_cover' | 'route_itinerary_day';

/** 契约白名单里的图片类型。压缩后一律是 webp，原图直通时可能是 png/jpeg。 */
type RouteImageContentType = 'image/jpeg' | 'image/png' | 'image/webp';

/**
 * 线路图上传的单一入口：压缩 → 建 pending → 直传 → complete。
 *
 * 封面与每日配图共用它，页面里不再各写一遍三步链路；
 * `byteSize`/`contentType` 必须用压缩后的真实值，否则 complete 的 HEAD 对账会 400。
 */
export async function uploadRouteImage(
  authStore: AuthStore,
  input: { entityId: string; entityType: RouteImageEntityType; file: File },
): Promise<string> {
  const compressed = await compressImage(input.file);
  if (!compressed.type.startsWith('image/')) {
    throw new Error('only images can be uploaded as route images');
  }

  const created = await authStore.api.call('createTenantAttachment', {
    body: {
      byteSize: compressed.size,
      contentType: compressed.type as RouteImageContentType,
      entityId: input.entityId,
      entityType: input.entityType,
      fileName: compressed.name,
    },
  });

  const response = await uploadToSignedUrl(created, compressed);
  if (!response.ok) throw new Error(`upload rejected with ${response.status}`);

  await authStore.api.call('completeTenantAttachment', {
    body: { attachmentId: created.attachmentId },
    params: { attachmentId: created.attachmentId },
  });

  return created.attachmentId;
}

/**
 * 批量签名预览地址。
 *
 * 列表接口不带签名 URL（它只是一张表），所以缩略图要按 id 再签一次；
 * 单张失败不影响其它张，失败的那张前端显占位。
 */
export async function loadAttachmentUrls(
  authStore: AuthStore,
  attachmentIds: readonly string[],
): Promise<Record<string, string>> {
  const entries = await Promise.all(
    attachmentIds.map(async (attachmentId) => {
      try {
        const access = await authStore.api.call('accessTenantAttachment', {
          params: { attachmentId },
        });
        return [attachmentId, access.url] as const;
      } catch {
        return null;
      }
    }),
  );
  return Object.fromEntries(entries.filter((entry): entry is readonly [string, string] => !!entry));
}
