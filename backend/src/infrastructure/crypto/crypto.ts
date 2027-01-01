import { createCipheriv, createDecipheriv, createHmac, hkdfSync, randomBytes, timingSafeEqual } from 'node:crypto';

export interface Crypto {
  /** Cifra con AES-256-GCM. `context` (el club) queda atado: no se descifra con otro. */
  encrypt(plain: string, context: string): string;
  decrypt(sealed: string, context: string): string;
  /** Lo mismo, cifrado con la clave actual. Si ya lo estaba, lo devuelve igual. */
  reseal(sealed: string, context: string): string;
  /** Token firmado y con propósito: el de un link de pago no sirve como otra cosa. */
  sign(purpose: string, payload: string): string;
  /** Devuelve el payload o null si la firma no corresponde. */
  verify(purpose: string, token: string): string | null;
}

export function safeEqual(a: Buffer, b: Buffer): boolean {
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Las claves derivadas de una clave maestra de 32 bytes en base64. */
function deriveKeys(name: string, rawKey: string) {
  const master = Buffer.from(rawKey.trim(), 'base64');
  if (master.length !== 32) {
    throw new Error(`${name} tiene que ser de 32 bytes en base64 (openssl rand -base64 32).`);
  }
  const derive = (info: string) => Buffer.from(hkdfSync('sha256', master, 'miclub', info, 32));
  const encryptionKey = derive('encryption');
  return {
    encryptionKey,
    mac: (purpose: string, payload: string) =>
      createHmac('sha256', derive(`sign:${purpose}`)).update(payload).digest().subarray(0, 16),
    open(sealed: string, context: string): string {
      if (!sealed.startsWith('v1.')) throw new Error('Formato de cifrado desconocido');
      const raw = Buffer.from(sealed.slice(3), 'base64url');
      const decipher = createDecipheriv('aes-256-gcm', encryptionKey, raw.subarray(0, 12), { authTagLength: 16 })
        .setAAD(Buffer.from(context))
        .setAuthTag(raw.subarray(12, 28));
      return Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString('utf8');
    },
  };
}

/**
 * `APP_ENCRYPTION_KEY`: 32 bytes en base64. Null si no está; error si está mal.
 *
 * `rawPrevious` (`APP_ENCRYPTION_KEY_PREVIOUS`) es la clave anterior mientras dura una rotación: abre y verifica lo que
 * se cifró o firmó con ella, pero nunca cifra ni firma.
 */
export function createCrypto(rawKey: string | undefined, rawPrevious?: string): Crypto | null {
  if (!rawKey?.trim()) return null;
  const current = deriveKeys('APP_ENCRYPTION_KEY', rawKey);
  const previous = rawPrevious?.trim() ? deriveKeys('APP_ENCRYPTION_KEY_PREVIOUS', rawPrevious) : null;
  const { encryptionKey, mac } = current;
  /** AES-GCM autentica: con la clave equivocada falla, nunca devuelve basura. */
  const openWithAny = (sealed: string, context: string) => {
    try {
      return { plain: current.open(sealed, context), isCurrent: true };
    } catch (error) {
      if (!previous) throw error;
      return { plain: previous.open(sealed, context), isCurrent: false };
    }
  };

  const crypto: Crypto = {
    encrypt(plain, context) {
      const iv = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', encryptionKey, iv).setAAD(Buffer.from(context));
      const data = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
      return `v1.${Buffer.concat([iv, cipher.getAuthTag(), data]).toString('base64url')}`;
    },
    decrypt(sealed, context) {
      return openWithAny(sealed, context).plain;
    },
    reseal(sealed, context) {
      const { plain, isCurrent } = openWithAny(sealed, context);
      return isCurrent ? sealed : crypto.encrypt(plain, context);
    },
    sign(purpose, payload) {
      return `${Buffer.from(payload).toString('base64url')}.${mac(purpose, payload).toString('base64url')}`;
    },
    verify(purpose, token) {
      const [body, signature, extra] = token.split('.');
      if (!body || !signature || extra !== undefined) return null;
      const payload = Buffer.from(body, 'base64url').toString('utf8');
      const given = Buffer.from(signature, 'base64url');
      return [current, previous].some((key) => key && safeEqual(key.mac(purpose, payload), given)) ? payload : null;
    },
  };
  return crypto;
}
