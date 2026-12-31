import { useSupportContact } from './support.ts';

/** Sin el teléfono ni los códigos no hay forma de entrar por cuenta propia: se dice a quién pedir ayuda, sin prometer un atajo. */
export function LostAccess() {
  const contact = useSupportContact();
  return (
    <p>
      Sin el teléfono ni los códigos de recuperación no se puede ingresar, tampoco cambiando la contraseña. Hablá con quien administra tu
      club. Si sos el dueño, comunicate con el equipo de MiClub{contact && <> (<b>{contact}</b>)</>}: el equipo lo apaga después de
      confirmar que la cuenta es tuya. Desde la app nadie lo puede apagar por vos.
    </p>
  );
}
