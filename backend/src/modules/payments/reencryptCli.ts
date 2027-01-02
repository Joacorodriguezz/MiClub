import { createCrypto } from '../../infrastructure/crypto/crypto';
import { createJobsClient } from '../../infrastructure/database/runtimeClient';
import { log } from '../../infrastructure/logging/logger';
import { reencryptCredentials } from './reencrypt.service';

/** `npm run payments:reencrypt`: paso de la rotación de `APP_ENCRYPTION_KEY` (ver el README del módulo). */
async function main(): Promise<void> {
  const url = process.env.RUNTIME_DATABASE_URL?.trim();
  if (!url) throw new Error('Falta RUNTIME_DATABASE_URL');
  const crypto = createCrypto(process.env.APP_ENCRYPTION_KEY, process.env.APP_ENCRYPTION_KEY_PREVIOUS);
  if (!crypto) throw new Error('Falta APP_ENCRYPTION_KEY');
  const client = createJobsClient(url);
  try {
    const { changed, pending } = await reencryptCredentials(client, crypto);
    log({ level: 'info', msg: `credenciales de cobro: ${changed} cuentas vueltas a cifrar` });
    if (pending > 0) throw new Error(`Quedan ${pending} cuentas sin pasar a la clave nueva: NO retirar la anterior`);
  } finally {
    await client.$disconnect();
  }
}

if (require.main === module) {
  main().catch((error: unknown) => {
    log({ level: 'error', msg: error instanceof Error ? error.message : 'No se pudo volver a cifrar' });
    process.exitCode = 1;
  });
}
