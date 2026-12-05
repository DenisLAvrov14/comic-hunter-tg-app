import { describe, expect, it } from 'vitest';
import { TokenCipher } from './crypto';

describe('TokenCipher', () => {
  const cipher = new TokenCipher('k'.repeat(32));

  it('расшифровывает своё, каждый раз с новым IV', () => {
    const a = cipher.encrypt('refresh-token');
    expect(cipher.decrypt(a)).toBe('refresh-token');
    expect(cipher.encrypt('refresh-token')).not.toBe(a);
    expect(a).not.toContain('refresh-token');
  });

  it('не принимает подменённые данные и чужой ключ', () => {
    const sealed = cipher.encrypt('refresh-token');
    const [v, iv, tag, data] = sealed.split('.');
    const flipped = Buffer.from(data!, 'base64url');
    flipped[0] = flipped[0]! ^ 1;
    expect(() => cipher.decrypt([v, iv, tag, flipped.toString('base64url')].join('.'))).toThrow();
    expect(() => new TokenCipher('z'.repeat(32)).decrypt(sealed)).toThrow();
  });

  it('короткий ключ — ошибка конфигурации', () => {
    expect(() => new TokenCipher('short')).toThrow(/GOOGLE_TOKEN_KEY/);
  });
});
