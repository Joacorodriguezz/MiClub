export type StatusTone = 'ok' | 'bad' | 'neutral';

const marks: Record<StatusTone, string> = { ok: '✓', bad: '!', neutral: '–' };

/**
 * Estado con color **y** texto. La marca (✓ ! –) es una pista de forma para quien no
 * distingue colores; se oculta a lectores de pantalla porque el texto ya lo dice.
 */
export function StatusBadge({ tone, children }: { tone: StatusTone; children: string }) {
  return (
    <span className={`badge badge--${tone}`}>
      <span className="badge__mark" aria-hidden="true">
        {marks[tone]}
      </span>
      {children}
    </span>
  );
}
