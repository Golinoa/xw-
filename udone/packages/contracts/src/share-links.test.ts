import { describe, expect, it } from 'vitest';
import {
  DEFAULT_SHARE_LINK_OPTIONS,
  createShareLinkRequestSchema,
  resolveShareLinkOptions,
  shareTokenSchema,
} from './share-links';

describe('share link contracts', () => {
  it('uses owner-approved defaults: route hides price/contact, order shows everything', () => {
    expect(DEFAULT_SHARE_LINK_OPTIONS.route).toEqual({
      showPrice: false,
      showContact: false,
      showImages: true,
      showDescriptions: true,
    });
    expect(DEFAULT_SHARE_LINK_OPTIONS.order).toEqual({
      showPrice: true,
      showContact: true,
      showImages: true,
      showDescriptions: true,
    });
    expect(resolveShareLinkOptions('route', undefined)).toEqual(
      DEFAULT_SHARE_LINK_OPTIONS.route,
    );
    expect(resolveShareLinkOptions('order', { showPrice: false })).toEqual({
      ...DEFAULT_SHARE_LINK_OPTIONS.order,
      showPrice: false,
    });
  });

  it('accepts only 43-character lowercase hex tokens (aligned with 20270101000004_share_links.sql)', () => {
    expect(shareTokenSchema.safeParse('a'.repeat(43)).success).toBe(true);
    expect(shareTokenSchema.safeParse('0123456789abcdef0123456789abcdef0123456789a').success).toBe(
      true,
    );
    expect(shareTokenSchema.safeParse('A'.repeat(43)).success).toBe(false);
    expect(shareTokenSchema.safeParse('a'.repeat(42)).success).toBe(false);
    expect(shareTokenSchema.safeParse('g'.repeat(43)).success).toBe(false);
  });

  it('rejects unknown option keys and allows null/long-lived expiry', () => {
    expect(
      createShareLinkRequestSchema.safeParse({
        entityType: 'order',
        entityId: 'd3000000-0000-4000-8000-000000000001',
        options: { unknown: true },
      }).success,
    ).toBe(false);
    expect(
      createShareLinkRequestSchema.safeParse({
        entityType: 'order',
        entityId: 'd3000000-0000-4000-8000-000000000001',
        options: { showPrice: false },
        expiresAt: null,
      }).success,
    ).toBe(true);
  });
});
