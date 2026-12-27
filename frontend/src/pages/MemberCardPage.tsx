import { useEffect, useState } from 'react';
import { useMember, useMemberQuery } from '../features/auth/MemberContext';
import { Empty, useTitle } from '../shared/components/layout';
import { ClubLine, Loaded, Notice } from '../shared/components/ui';
import type { MemberCard } from '../shared/types/api';

export function MemberCardPage() {
  useTitle('Carnet');
  const query = useMemberQuery<{ cards: MemberCard[] }>('/me/cards');
  return <Loaded query={query}>{({ cards }) => <Cards cards={cards.filter((c) => c.status !== 'INACTIVE')} />}</Loaded>;
}

/** El carnet funciona aunque se deba: no muestra deuda ni estado de pago. */
function Cards({ cards }: { cards: MemberCard[] }) {
  const { club, clubs, selectClub } = useMember();
  const [chosen, choose] = useState<string | null>(null);
  const card = cards.find((c) => c.personId === chosen) ?? cards[0];
  if (!card) return <div className="narrow"><Empty title="Todavía no hay carnet">Aparece cuando el club te vincula con un socio activo.</Empty></div>;
  return (
    <div className="member-card">
      <section className="card-face" aria-label="Carnet">
        <ClubLine name={club.name} clubs={clubs} value={club.id} onChange={selectClub} />
        <h1>{card.firstName}<br />{card.lastName}</h1>
        <dl>
          <div><dt>Socio</dt><dd>{card.categoryName}</dd></div>
          {card.disciplines.length > 0 && <div><dt>{card.disciplines.length === 1 ? 'Disciplina' : 'Disciplinas'}</dt><dd>{card.disciplines.join(', ')}</dd></div>}
          {card.status === 'SUSPENDED' && <div><dt>Estado</dt><dd>Suspendido</dd></div>}
        </dl>
        <Qr key={card.code} code={card.code} name={`${card.firstName} ${card.lastName}`} />
      </section>
      {cards.length > 1 && (
        <div className="family" role="group" aria-label="Carnet de">
          {cards.map((c) => <button key={c.personId} type="button" aria-current={c === card ? 'true' : undefined} onClick={() => choose(c.personId)}><b>{c.firstName}</b></button>)}
        </div>
      )}
    </div>
  );
}

/** El generador se descarga aparte: el resto de la cuenta no lo necesita. */
function Qr({ code, name }: { code: string; name: string }) {
  const [drawn, setDrawn] = useState<{ size: number; path: string } | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let current = true;
    import('../features/libreta/qr').then(({ cardUrl, qrPath }) => { if (current) setDrawn(qrPath(cardUrl(window.location.origin, code))); }, () => { if (current) setFailed(true); });
    return () => { current = false; };
  }, [code]);
  if (failed) return <Notice>No se pudo dibujar el código. Revisá la conexión y volvé a entrar.</Notice>;
  return (
    <div className="qr">
      {drawn && (
        <svg viewBox={`-3 -3 ${drawn.size + 6} ${drawn.size + 6}`} role="img" aria-label={`Código QR del carnet de ${name}`} shapeRendering="crispEdges"><path d={drawn.path} fill="#000" /></svg>
      )}
    </div>
  );
}
