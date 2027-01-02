import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it, vi } from 'vitest';

import { ApiClientError, createApiClient } from '#/lib/api-client';

/**
 * 第三轮对抗复核（b0d88d7）：GET 行程 404 的前端行为。
 *
 * 后端在 orders 行不可读时返回 404 NOT_FOUND；前端 describeError 只把 CONFLICT
 * 映射为「他人已修改」，其余直接展示 ApiClientError 的 message，因此 404 必须
 * 拿到可读的 NOT_FOUND 文案、不能落成 CONFLICT。
 */
const SECTION_PATH = join(__dirname, 'order-itinerary-section.vue');
const ZH_SHELL = join(__dirname, '../../../locales/langs/zh-CN/shell.json');

const ORDER_ID = '11111111-1111-4111-8111-111111111111';

describe('R3-404：前端拿到 404 不应提示「他人已修改」', () => {
  it('listOrderItinerary 404 NOT_FOUND 映射为可读文案且不重试', async () => {
    const calls: string[] = [];
    const fetcher = vi.fn(async (input: any) => {
      calls.push(String(input));
      return Response.json(
        { code: 'NOT_FOUND', message: 'Order not found', requestId: 'req-404' },
        { status: 404, headers: { 'Content-Type': 'application/json' } },
      );
    });
    const api = createApiClient({
      baseUrl: '',
      fetcher: fetcher as unknown as typeof fetch,
      getAccessToken: () => 'token-1',
      getOrganizationId: () => 'org-alpha',
      maxServerErrorRetries: 2,
      retryDelayMs: 0,
    });

    const error = await api
      .call('listOrderItinerary', { params: { orderId: ORDER_ID } })
      .catch((error_: unknown) => error_);

    expect(error).toBeInstanceOf(ApiClientError);
    const clientError = error as ApiClientError;
    expect(clientError.status).toBe(404);
    expect(clientError.code).toBe('NOT_FOUND');
    expect(clientError.code).not.toBe('CONFLICT');
    expect(clientError.message).toBe('记录不存在或已被删除');
    expect(calls).toHaveLength(1);
    expect(calls[0]).toContain(`/api/orders/${ORDER_ID}/itinerary`);
  });

  it('404 文案与「他人已修改」不同，且组件 describeError 只对 CONFLICT 走 changedByOthers', () => {
    const section = readFileSync(SECTION_PATH, 'utf8');
    const shell = JSON.parse(readFileSync(ZH_SHELL, 'utf8')) as {
      itinerary: { changedByOthers: string };
    };
    expect(section).toMatch(
      /if \(cause\.code === 'CONFLICT'\) return \$t\('shell\.itinerary\.changedByOthers'\);/,
    );
    expect(section).toMatch(/return cause\.message;/);
    expect(section).not.toMatch(/cause\.code === 'NOT_FOUND'[\s\S]{0,80}changedByOthers/);
    expect('记录不存在或已被删除').not.toBe(shell.itinerary.changedByOthers);
  });
});
