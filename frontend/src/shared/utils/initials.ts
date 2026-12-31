/** Lo que comparten muchos nombres de clubes no distingue a ninguno. */
const COMMON = new Set(['club', 'atletico', 'deportivo', 'deportiva', 'sportivo', 'social', 'cultural', 'nautico', 'asociacion', 'sociedad', 'centro', 'fomento', 'biblioteca', 'popular', 'polideportivo']);
const LINKS = new Set(['de', 'del', 'y', 'e', 'en', 'the']);
const ARTICLES = new Set(['el', 'la', 'los', 'las', 'lo']);

const plain = (word: string) => word.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

/**
 * Iniciales para el escudo: dos letras de lo propio del nombre («Club Deportivo Gran Sur» → GS). Si queda una sola palabra
 * se suma su artículo («Los Alerces» → LA) o la primera del nombre («Club Alumni» → CA).
 */
export function initials(name: string): string {
  const words = (name.match(/[\p{L}\p{N}]+/gu) ?? []).filter((w) => !LINKS.has(plain(w)));
  const own = words.filter((w) => !COMMON.has(plain(w)));
  const named = own.filter((w) => !ARTICLES.has(plain(w)));
  const chosen = named.length > 1 ? named : named.length === 1 && own.length > 1 ? own : named.length === 1 && words.length > 1 ? [words[0]!, named[0]!] : words;
  return chosen.slice(0, 2).map((w) => [...w][0]!.toLocaleUpperCase('es-AR')).join('');
}
