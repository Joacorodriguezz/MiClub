import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Services } from '../../config/services';
import { type Crypto, createCrypto } from '../../infrastructure/crypto/crypto';
import type { PaymentProvider } from '../../infrastructure/payments/provider';
import { adminClient, deleteOrganizations, runtimeClient } from '../../testing/helpers';
import { refreshCredentials } from './credentials';
import { reencryptCredentials } from './reencrypt.service';

/** Rotación de `APP_ENCRYPTION_KEY` contra Postgres real, con el rol de runtime (sujeto a RLS). */
const db = adminClient();
const runtime = runtimeClient();
const key = () => randomBytes(32).toString('base64');
const [oldKey, newKey] = [key(), key()];
const before = createCrypto(oldKey)!;
const rotating = createCrypto(newKey, oldKey)!;
const after = createCrypto(newKey)!;
const orgs: string[] = [];
const users: string[] = [];
const expires = new Date(Date.now() + 86400_000);

async function club(crypto = before) {
  const { id } = await db.organization.create({ data: { name: 'Claves', slug: `key-${randomUUID().slice(0, 12)}` } });
  orgs.push(id);
  const user = await db.user.create({ data: { authUserId: randomUUID(), email: `${randomUUID()}@miclub.test` } });
  users.push(user.id);
  await db.paymentIntegration.create({
    data: {
      organizationId: id, providerUserId: `mp-${id}`, accessTokenEnc: crypto.encrypt(`acceso-${id}`, id),
      refreshTokenEnc: crypto.encrypt(`renovar-${id}`, id), tokenExpiresAt: expires, connectedByUserId: user.id,
    },
  });
  return id;
}
const connected = (organizationId: string) => db.paymentIntegration.findFirstOrThrow({ where: { organizationId } });

// La función recorre todos los clubes de la base: los de otros archivos no tienen por qué abrirse con estas claves.
let foreign = 0;
beforeAll(async () => {
  foreign = (await reencryptCredentials(runtime, rotating)).pending;
});

afterAll(async () => {
  await db.paymentRetiredAccount.deleteMany({ where: { organizationId: { in: orgs } } });
  await deleteOrganizations(db, orgs);
  await db.user.deleteMany({ where: { id: { in: users } } });
  await Promise.all([db.$disconnect(), runtime.$disconnect()]);
});

describe('rotar la clave de las credenciales de cobro', () => {
  it('pasa a la clave nueva las cuentas conectadas y las reemplazadas de todos los clubes, sin reconectar', async () => {
    const [a, b] = [await club(), await club()];
    await db.paymentRetiredAccount.create({
      data: {
        organizationId: a, provider: 'mercado_pago', providerUserId: 'vieja', accessTokenEnc: before.encrypt('retirada', a),
        tokenExpiresAt: expires, keepUntil: expires,
      },
    });
    const done = await club(after);
    const untouched = await connected(done);

    expect(await reencryptCredentials(runtime, rotating)).toEqual({ changed: 3, pending: foreign });
    for (const id of [a, b]) {
      const row = await connected(id);
      expect(after.decrypt(row.accessTokenEnc, id)).toBe(`acceso-${id}`);
      expect(after.decrypt(row.refreshTokenEnc!, id)).toBe(`renovar-${id}`);
      expect(row.status).toBe('CONNECTED');
    }
    const retired = await db.paymentRetiredAccount.findFirstOrThrow({ where: { organizationId: a } });
    expect(after.decrypt(retired.accessTokenEnc!, a)).toBe('retirada');
    expect(retired.refreshTokenEnc).toBeNull();
    expect(await connected(done)).toEqual(untouched);

    // Repetirlo, ya sin la clave anterior, no cambia nada.
    expect(await reencryptCredentials(runtime, after)).toEqual({ changed: 0, pending: foreign });
  });

  it('si justo se están renovando los tokens no los pisa: queda pendiente y pasa en la vuelta siguiente', async () => {
    const id = await club();
    const row = await connected(id);
    const provider = {
      id: 'mercado_pago',
      // El proveedor ya dio los tokens nuevos y todavía no se guardaron: acá corre la rotación.
      refresh: async () => {
        expect(await reencryptCredentials(runtime, rotating)).toEqual({ changed: 0, pending: foreign + 1 });
        return { providerUserId: row.providerUserId, accessToken: 'acceso-nuevo', refreshToken: 'renovar-nuevo', expiresAt: expires };
      },
    } as unknown as PaymentProvider;
    await refreshCredentials({ client: runtime, crypto: before } as unknown as Services & { crypto: Crypto }, id, provider, row.providerUserId, row.accessTokenEnc);
    expect(before.decrypt((await connected(id)).refreshTokenEnc!, id)).toBe('renovar-nuevo');
    expect(await reencryptCredentials(runtime, rotating)).toEqual({ changed: 1, pending: foreign });
    expect(after.decrypt((await connected(id)).refreshTokenEnc!, id)).toBe('renovar-nuevo');
  });

  it('lo que no se abre con ninguna de las dos se informa y no se toca', async () => {
    const lost = await club(createCrypto(key())!);
    const row = await connected(lost);
    expect(await reencryptCredentials(runtime, rotating)).toEqual({ changed: 0, pending: foreign + 1 });
    expect(await connected(lost)).toEqual(row);
  });
});
