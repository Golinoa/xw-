import { describe, expect, it } from 'vitest';
import type { ApiEnvironment } from '../../middleware/auth';
import { apiKeyHint, openApiKey, sealApiKey } from './ai-provider';

const env = { SUPABASE_SERVICE_ROLE_KEY: 'service-role-secret' } as ApiEnvironment['Bindings'];

describe('sealApiKey / openApiKey', () => {
  it('round-trips a key without storing the plaintext anywhere in the ciphertext', async () => {
    const sealed = await sealApiKey('sk-live-1234567890', env);

    expect(sealed.startsWith('v1.')).toBe(true);
    expect(sealed).not.toContain('sk-live');
    await expect(openApiKey(sealed, env)).resolves.toBe('sk-live-1234567890');
  });

  it('produces a different ciphertext each time (random IV)', async () => {
    const [first, second] = await Promise.all([
      sealApiKey('sk-live-1234567890', env),
      sealApiKey('sk-live-1234567890', env),
    ]);

    expect(first).not.toBe(second);
  });

  it('returns null instead of throwing when the service-role secret changed', async () => {
    const sealed = await sealApiKey('sk-live-1234567890', env);
    const rotated = { SUPABASE_SERVICE_ROLE_KEY: 'another-secret' } as ApiEnvironment['Bindings'];

    await expect(openApiKey(sealed, rotated)).resolves.toBeNull();
  });

  it('returns null for a tampered or foreign payload', async () => {
    const sealed = await sealApiKey('sk-live-1234567890', env);
    const tampered = sealed.slice(0, -4) + 'AAAA';

    await expect(openApiKey(tampered, env)).resolves.toBeNull();
    await expect(openApiKey('not-a-ciphertext', env)).resolves.toBeNull();
  });
});

describe('apiKeyHint', () => {
  it('keeps only the last four characters', () => {
    expect(apiKeyHint('sk-live-1234567890')).toBe('••••7890');
  });
});
