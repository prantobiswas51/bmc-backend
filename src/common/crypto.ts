import {
  createCipheriv,
  createDecipheriv,
  hkdfSync,
  randomBytes,
} from 'node:crypto';

/**
 * Reversible encryption for the few secrets a super admin must be able to read again
 * (device secret, claim code). AES-256-GCM; the key is derived from SECRETS_KEY, or from
 * JWT_SECRET when that is not set. Changing the key makes stored values unreadable.
 */
let cachedKey: Buffer | undefined;

function key(): Buffer {
  if (!cachedKey) {
    const source = process.env.SECRETS_KEY || process.env.JWT_SECRET;
    if (!source) throw new Error('SECRETS_KEY or JWT_SECRET must be set');
    cachedKey = Buffer.from(
      hkdfSync('sha256', source, 'bongomaker', 'device-secrets-v1', 32),
    );
  }
  return cachedKey;
}

/** `v1.iv.tag.ciphertext` (base64url). */
export function encryptText(plain: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key(), iv);
  const data = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return ['v1', iv, cipher.getAuthTag(), data]
    .map((part) =>
      typeof part === 'string' ? part : part.toString('base64url'),
    )
    .join('.');
}

/** Null when the value was made with another key or was altered. */
export function decryptText(stored: string): string | null {
  const [version, iv, tag, data] = stored.split('.');
  if (version !== 'v1' || !iv || !tag || !data) return null;
  try {
    const decipher = createDecipheriv(
      'aes-256-gcm',
      key(),
      Buffer.from(iv, 'base64url'),
    );
    decipher.setAuthTag(Buffer.from(tag, 'base64url'));
    return Buffer.concat([
      decipher.update(Buffer.from(data, 'base64url')),
      decipher.final(),
    ]).toString('utf8');
  } catch {
    return null;
  }
}
