import { decryptText, encryptText } from './crypto.js';

describe('encryptText / decryptText', () => {
  beforeAll(() => {
    process.env.JWT_SECRET ??= 'unit-test-secret';
  });

  it('round-trips and never repeats the ciphertext', () => {
    const a = encryptText('K7QM-2XRP');
    const b = encryptText('K7QM-2XRP');
    expect(a).not.toBe(b);
    expect(a).not.toContain('K7QM');
    expect(decryptText(a)).toBe('K7QM-2XRP');
  });

  it('refuses altered or foreign values', () => {
    const value = encryptText('secret');
    const [v, iv, tag, data] = value.split('.');
    const bytes = Buffer.from(data, 'base64url');
    bytes[0] ^= 1;
    expect(
      decryptText([v, iv, tag, bytes.toString('base64url')].join('.')),
    ).toBeNull();
    expect(decryptText('garbage')).toBeNull();
    expect(decryptText('v2.a.b.c')).toBeNull();
  });
});
