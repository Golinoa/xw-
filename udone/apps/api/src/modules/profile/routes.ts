import { Hono } from 'hono';
import { ROUTES, updateMyProfileRequestSchema } from '@erp/contracts';
import { parseJson, respond } from '../../lib/contract';
import { requireAuth } from '../../middleware/auth';
import type { ApiEnvironment } from '../../middleware/auth';
import { getProfile, updateProfile } from './profile-service';

/**
 * 个人资料。路径不带组织段：组织由 X-Organization-ID 决定，而这里要回答的是
 * 「我在当前这个组织里叫什么、这个组织的服务到期了没有」。
 */
export const profileRoutes = new Hono<ApiEnvironment>();
profileRoutes.use(ROUTES.getProfile.path, requireAuth());

profileRoutes.get(ROUTES.getProfile.path, async (context) => {
  const profile = await getProfile(context.env, context.get('authToken'), context.get('auth'));
  return respond(context, 'getProfile', { profile });
});

profileRoutes.patch(ROUTES.updateProfile.path, async (context) => {
  const { displayName } = await parseJson(context, updateMyProfileRequestSchema);
  const profile = await updateProfile(
    context.env,
    context.get('authToken'),
    context.get('auth'),
    displayName,
  );
  return respond(context, 'updateProfile', { profile });
});
