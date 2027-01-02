import { describe, expect, it } from 'vitest';

import { normalizeShareExpiry, shareLinkStatus, shareLinkUrl } from './share-link-display';

describe('share link display helpers', () => {
  const now = Date.parse('2027-01-03T00:00:00.000Z');

  it('derives revoked/expired/active status', () => {
    expect(
      shareLinkStatus({ expiresAt: null, revokedAt: '2027-01-03T00:00:00.000Z' }, now),
    ).toBe('revoked');
    expect(
      shareLinkStatus({ expiresAt: '2027-01-02T00:00:00.000Z', revokedAt: null }, now),
    ).toBe('expired');
    expect(
      shareLinkStatus({ expiresAt: '2027-01-04T00:00:00.000Z', revokedAt: null }, now),
    ).toBe('active');
    // 非法时间回退 active，不把坏数据误判为过期。
    expect(shareLinkStatus({ expiresAt: 'not-a-date', revokedAt: null }, now)).toBe('active');
    expect(shareLinkStatus({ expiresAt: null, revokedAt: null }, now)).toBe('active');
  });

  it('builds /s/<token> links without double slashes', () => {
    expect(shareLinkUrl('abc', 'https://app.example.test/')).toBe(
      'https://app.example.test/s/abc',
    );
    expect(shareLinkUrl('abc')).toBe('/s/abc');
  });

  it('treats empty expiry as long-lived and rejects past/invalid expiry', () => {
    expect(normalizeShareExpiry('', now)).toEqual({ iso: null, valid: true });
    expect(normalizeShareExpiry('2027-01-02T00:00', now).valid).toBe(false);
    expect(normalizeShareExpiry('not-a-date', now).valid).toBe(false);
    expect(normalizeShareExpiry('2027-01-04T00:00', now)).toEqual({
      iso: new Date('2027-01-04T00:00').toISOString(),
      valid: true,
    });
  });
});
