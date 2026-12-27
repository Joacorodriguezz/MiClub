import { useLayoutEffect } from 'react';
import { clubTheme } from '../utils/theme';

/** Tiñe toda la página con los colores del club. Al salir vuelve la paleta de MiClub. */
export function useClubColor(color: string | null | undefined, secondary?: string | null) {
  useLayoutEffect(() => {
    const theme = clubTheme(color, secondary);
    if (!theme) return;
    const root = document.documentElement;
    const meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
    const previous = meta?.content;
    for (const [name, value] of Object.entries(theme)) root.style.setProperty(name, value);
    if (meta) meta.content = theme['--club']!;
    return () => {
      for (const name of Object.keys(theme)) root.style.removeProperty(name);
      if (meta && previous !== undefined) meta.content = previous;
    };
  }, [color, secondary]);
}
