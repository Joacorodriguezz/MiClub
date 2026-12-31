import { createInterface } from 'node:readline';
import { parseArgs } from 'node:util';
import { readAuthEnv } from '../../config/auth';
import { createIdentity, type Identity } from './identity';
import { findResetTarget, resetTwoFactor } from './resetTwoFactor';

export interface Console {
  ask(question: string): Promise<string>;
  print(line: string): void;
}

const USAGE = 'Uso: npm run auth:reset-2fa -- --email <mail> --motivo "<por qué>" --quien "<tu nombre>"';

/** Devuelve el código de salida. Nada de lo que imprime es un secreto. */
export async function runReset(
  { pool, notifySecurity }: Pick<Identity, 'pool' | 'notifySecurity'>,
  argv: string[],
  io: Console,
): Promise<number> {
  const { values } = parseArgs({
    args: argv,
    options: { email: { type: 'string' }, motivo: { type: 'string' }, quien: { type: 'string' } },
  });
  const email = (values.email ?? (await io.ask('Mail de la cuenta: '))).trim().toLowerCase();
  const reason = (values.motivo ?? (await io.ask('Motivo (y cómo confirmaste la identidad): '))).trim();
  const actor = (values.quien ?? (await io.ask('Quién lo hace (tu nombre): '))).trim();
  if (!email || reason.length < 10 || !actor) {
    io.print('Faltan datos: hacen falta el mail, un motivo de al menos 10 caracteres y quién lo hace.');
    io.print(USAGE);
    return 1;
  }

  const target = await findResetTarget(pool, email);
  if (target === 'unknown') {
    io.print('No hay ninguna cuenta con ese mail. No se cambió nada.');
    return 1;
  }
  if (target === 'no-two-factor') {
    io.print('Esa cuenta no tiene el segundo factor activado. No se cambió nada.');
    return 1;
  }

  io.print('Se va a reiniciar el segundo factor de:');
  io.print(`  Nombre: ${target.name}`);
  io.print(`  Mail: ${target.email}`);
  io.print(`  Cuenta creada: ${target.createdAt.toISOString().slice(0, 10)}`);
  io.print(`  Sesiones abiertas que se van a cerrar: ${target.openSessions}`);
  io.print('Se borran el secreto y los códigos de recuperación y se olvidan los dispositivos de confianza.');
  if ((await io.ask('Para confirmar, escribí el mail de la cuenta: ')).trim().toLowerCase() !== target.email) {
    io.print('No coincide. No se cambió nada.');
    return 1;
  }

  await resetTwoFactor(pool, target, { actor, reason });
  await notifySecurity(target.userId, 'reset');
  io.print('Listo. La persona ingresa con su contraseña y puede volver a activar el segundo factor.');
  return 0;
}

async function main(): Promise<void> {
  const env = readAuthEnv();
  if (!env) throw new Error('Falta la configuración de identidad (AUTH_DATABASE_URL y BETTER_AUTH_SECRET)');
  const identity = createIdentity({ env });
  const terminal = createInterface({ input: process.stdin, output: process.stdout });
  // Por línea y no con `question`: así también funciona con la entrada redirigida.
  const lines = terminal[Symbol.asyncIterator]();
  try {
    process.exitCode = await runReset(identity, process.argv.slice(2), {
      ask: async (question) => {
        process.stdout.write(question);
        return (await lines.next()).value ?? '';
      },
      print: (line) => process.stdout.write(`${line}\n`),
    });
  } finally {
    terminal.close();
    await identity.close();
  }
}

if (require.main === module) {
  main().catch((error: unknown) => {
    process.stderr.write(`${error instanceof Error ? error.message : 'No se pudo reiniciar el segundo factor'}\n`);
    process.exitCode = 1;
  });
}
