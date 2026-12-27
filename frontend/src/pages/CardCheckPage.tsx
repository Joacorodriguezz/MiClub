import { useEffect } from 'react';
import { Link, Navigate, useParams } from 'react-router-dom';
import { useAuth, useClubRequest, useRequest } from '../features/auth/AuthContext';
import { ApiError } from '../shared/api/client';
import { ClubLine, Loading, Notice } from '../shared/components/ui';
import { useClubColor } from '../shared/hooks/useClubColor';
import { useQuery } from '../shared/hooks/useQuery';
import type { CardCheck, Club } from '../shared/types/api';

type InClub = ReturnType<typeof useClubRequest>;

/** Null si el carnet no es de este club. Cualquier otro error (sin señal, por ejemplo) se muestra como error. */
async function lookup(inClub: InClub, clubId: string, code: string, signal: AbortSignal): Promise<CardCheck | null> {
  try {
    return (await (await inClub(clubId, `/cards/${encodeURIComponent(code)}`, { signal })).json()) as CardCheck;
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) return null;
    throw error;
  }
}

/**
 * Lo que abre el QR del carnet (`/c/<código>`) con la cámara del teléfono. Solo responde a alguien del equipo del club;
 * para cualquier otra persona, o un código que no existe, la pantalla es la misma.
 */
export function CardCheckPage() {
  const { code = '' } = useParams();
  const { session } = useAuth();
  const asUser = useRequest(null);
  const inClub = useClubRequest();
  useEffect(() => { document.title = 'Carnet | MiClub'; }, []);
  const query = useQuery(session ? `card:${session.user.id}:${code}` : null, async (signal) => {
    const { organizations } = (await (await asUser('/me/organizations', { signal })).json()) as { organizations: Club[] };
    // El QR no dice de qué club es: quien trabaja en varios no tiene que elegir antes de escanear.
    const found = await Promise.all(organizations.map(async (club) => ({ club, card: await lookup(inClub, club.id, code, signal) })));
    return { match: found.find((f) => f.card) ?? null };
  });

  if (session === null) return <Navigate to={`/ingresar?volver=${encodeURIComponent(`/c/${code}`)}`} replace />;
  if (query.error) {
    return (
      <main className="narrow">
        <h1>No pudimos leer el carnet</h1>
        <Notice>{query.error}</Notice>
        <button type="button" onClick={query.reload}>Reintentar</button>
      </main>
    );
  }
  if (!query.data) return <main className="narrow"><Loading label="Buscando el carnet…" /></main>;
  const { match } = query.data;
  if (!match?.card) {
    return (
      <main className="narrow">
        <h1>No encontramos este carnet</h1>
        <p>Solo el equipo del club puede verificar los carnets de sus socios. Si sos del equipo, revisá que hayas ingresado con tu cuenta y que el carnet sea de tu club.</p>
        <p><Link className="button" to="/entrar">Ir a mi cuenta</Link></p>
      </main>
    );
  }
  return <Verified club={match.club} card={match.card} />;
}

function Verified({ club, card }: { club: Club; card: CardCheck }) {
  useClubColor(club.color, club.secondaryColor);
  return (
    <main className="card-check">
      <section className="card-face" aria-label="Carnet verificado">
        <ClubLine name={club.name} />
        <h1>{card.firstName}<br />{card.lastName}</h1>
        <dl>
          <div><dt>Socio</dt><dd>{card.categoryName}</dd></div>
          {card.sports.length > 0 && <div><dt>Juega en</dt><dd>{card.sports.join(', ')}</dd></div>}
        </dl>
      </section>
      <div className="verdict" role="status">
        {card.suspended && <p><strong>Suspendido</strong></p>}
        <p><strong>{card.upToDate ? 'Al día' : 'No está al día'}</strong></p>
        {!card.upToDate && (card.valid
          ? <p>Tiene cuotas vencidas. En este club el carnet vale igual.</p>
          : <p><b>El carnet no vale:</b> tiene cuotas vencidas, y este club pide estar al día.</p>)}
        {card.familyDebt && <p>La familia tiene un cargo sin pagar.</p>}
      </div>
      <p><Link className="button wide secondary" to="/">Ir al club</Link></p>
    </main>
  );
}
