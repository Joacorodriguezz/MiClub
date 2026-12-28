import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useMember, useMemberQuery } from '../features/auth/MemberContext';
import { cardUrl } from '../features/libreta/cardUrl';
import { Empty, useTitle } from '../shared/components/layout';
import { Qr } from '../shared/components/Qr';
import { ClubLine, Loaded } from '../shared/components/ui';
import type { MemberCard } from '../shared/types/api';

export function MemberCardPage() {
  useTitle('Carnet');
  const query = useMemberQuery<{ cards: MemberCard[] }>('/me/cards');
  return <Loaded query={query}>{({ cards }) => <Cards cards={cards.filter((c) => c.status !== 'INACTIVE')} />}</Loaded>;
}

/** No muestra deuda ni estado de pago. Solo avisa si el club decidió que con cuotas vencidas no vale, para no enterarse en la puerta. */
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
          {card.sports.length > 0 && <div><dt>Juega en</dt><dd>{card.sports.join(', ')}</dd></div>}
          {card.status === 'SUSPENDED' && <div><dt>Estado</dt><dd>Suspendido</dd></div>}
        </dl>
        {!card.valid && <p>No vale mientras tenga cuotas vencidas. <Link to="/socio/pagar">Pagar</Link></p>}
        <Qr key={card.code} text={cardUrl(window.location.origin, card.code)} label={`Código QR del carnet de ${card.firstName} ${card.lastName}`} />
      </section>
      {cards.length > 1 && (
        <div className="family" role="group" aria-label="Carnet de">
          {cards.map((c) => <button key={c.personId} type="button" aria-current={c === card ? 'true' : undefined} onClick={() => choose(c.personId)}><b>{c.firstName}</b></button>)}
        </div>
      )}
    </div>
  );
}
