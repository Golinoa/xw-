import { describe, expect, it } from 'vitest';
import { SECURITY_HEADERS } from '../middleware/security-headers';
import { SECURITY_TXT, securityTxtResponse } from './security-txt';

describe('security.txt', () => {
  it('serves RFC 9116 fields as UTF-8 plain text with security headers', async () => {
    const response = securityTxtResponse();

    expect(response.status).toBe(200);
    expect(response.headers.get('Content-Type')).toContain('text/plain; charset=utf-8');
    for (const [name, value] of Object.entries(SECURITY_HEADERS)) {
      expect(response.headers.get(name)).toBe(value);
    }
    const body = await response.text();
    expect(body).toContain('Contact: https://');
    expect(body).toMatch(/^Expires: \d{4}-\d{2}-\d{2}T/m);
    expect(body).toContain('Canonical: https://');
    expect(body.endsWith('\n')).toBe(true);
    expect(SECURITY_TXT).toBe(body);
  });
});
