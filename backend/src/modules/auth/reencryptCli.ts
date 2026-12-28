import { readAuthEnv } from '../../config/auth';
import { log } from '../../infrastructure/logging/logger';
import { createIdentity } from './identity';

/** `npm run auth:reencrypt`: paso de la rotación de `BETTER_AUTH_SECRET` (ver el README del módulo). */
async function main(): Promise<void> {
  const env = readAuthEnv();
  if (!env?.secrets) throw new Error('Falta la configuración de identidad con BETTER_AUTH_SECRETS');
  const identity = createIdentity({ env });
  try {
    const { changed, pending } = await identity.reencryptTwoFactor();
    log({ level: 'info', msg: `segundo factor: ${changed} cuentas vueltas a cifrar` });
    if (pending > 0) throw new Error(`Quedan ${pending} cuentas con el secreto viejo: NO retirarlo`);
  } finally {
    await identity.close();
  }
}

if (require.main === module) {
  main().catch((error: unknown) => {
    log({ level: 'error', msg: error instanceof Error ? error.message : 'No se pudo volver a cifrar' });
    process.exitCode = 1;
  });
}
