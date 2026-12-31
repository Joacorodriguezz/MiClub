import { useEffect, useState } from 'react';

/**
 * Contacto del equipo de MiClub (un email o un teléfono), de la configuración del servidor (`SUPPORT_CONTACT`).
 * Sin contacto, o si no se puede leer, los textos no inventan uno.
 */
export async function fetchSupportContact(signal?: AbortSignal): Promise<string | null> {
  try {
    const response = await fetch('/api/v1/public/support', { headers: { Accept: 'application/json' }, credentials: 'omit', signal });
    if (!response.ok) return null;
    const { contact } = (await response.json()) as { contact?: unknown };
    return typeof contact === 'string' && contact ? contact : null;
  } catch {
    return null;
  }
}

export function useSupportContact(): string | null {
  const [contact, setContact] = useState<string | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    void fetchSupportContact(controller.signal).then(setContact);
    return () => controller.abort();
  }, []);
  return contact;
}
