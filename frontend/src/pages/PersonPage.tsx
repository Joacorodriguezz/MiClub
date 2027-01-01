import { useState, type ReactNode } from 'react';
import { Link, useParams } from 'react-router-dom';
import { ChargeForm, PaymentForm, PromiseForm } from '../features/accounts/forms';
import { useList } from '../features/accounts/ListContext';
import { JoinAccount } from '../features/accounts/People';
import { contact, Fees, History, Payments, usePayKey, type Saved } from '../features/accounts/record';
import { useClub, useClubQuery } from '../features/auth/AuthContext';
import { NoticeFlow } from '../features/debtors/NoticeFlow';
import { PersonAccess, type Access } from '../features/invitations/PersonAccess';
import { cardUrl } from '../features/libreta/cardUrl';
import type { Libreta } from '../features/libreta/libreta';
import { AccountAdvances } from '../features/payments/AccountAdvances';
import { ageText, contactValue, dniText, duesSince, PERSON_STATUS, seniority } from '../features/people/person';
import { PersonEdit } from '../features/people/PersonEdit';
import { useAccess } from '../features/permissions/AccessContext';
import { EndScholarship } from '../features/sports/EndScholarship';
import { CategoryForm, EnrollForm, PositionForm, ScholarshipForm } from '../features/sports/personForms';
import { listed, scholarshipText, type Discipline, type Discounts, type Enrollment } from '../features/sports/sports';
import { Confirm, Dialog } from '../shared/components/Dialog';
import { CardIcon, EditIcon, EnrollIcon, InviteIcon, PayIcon, TellIcon } from '../shared/components/icons';
import { Back, Done, useTitle } from '../shared/components/layout';
import { Qr } from '../shared/components/Qr';
import { Loaded, Money, Notice, Section } from '../shared/components/ui';
import { useAction } from '../shared/hooks/useQuery';
import type { AccountCollection, PersonDetail, Statement } from '../shared/types/api';
import { capital, day, periodName, pesos, shortDay, today } from '../shared/utils/format';

type Panel = 'pay' | 'notice' | 'enroll' | 'card' | 'edit' | 'access' | 'scholarship' | 'charge' | 'promise' | 'share' | 'leave' | { category: Enrollment } | { position: Enrollment } | null;
type Enrollments = { seasonId: string | null; enrollments: Enrollment[] };

export function PersonPage() {
  const { id = '' } = useParams();
  // Cambiar de persona empieza de cero: ningún aviso ni ventana queda de la anterior.
  return <PersonRecord key={id} id={id} />;
}

/** Ficha de un socio: quién es, qué hace en el club, qué se puede hacer con él y cómo está con la cuota. */
export function PersonRecord({ id }: { id: string }) {
  const { api } = useClub();
  const list = useList();
  const { can, label } = useAccess();
  // Sin «Ver deudas y pagos» la plata ni se pide.
  const money = can('finance.view');
  const query = useClubQuery<PersonDetail>(`/people/${id}`);
  const p = query.data;
  const alone = p?.sharesWith.length === 0;
  const account = p && `/accounts/${p.accountId}`;
  const [year, setYear] = useState(() => Number(today().slice(0, 4)));
  const statement = useClubQuery<Statement>(money && account ? `${account}/statement` : null);
  const collection = useClubQuery<AccountCollection>(money && account ? `${account}/collection` : null);
  // Con la cuenta para sí, también entra lo que se cobró a la cuenta y no a la persona.
  const libreta = useClubQuery<Libreta>(money && account ? `${alone ? account : `/people/${id}`}/libreta?year=${year}` : null);
  const sports = useClubQuery<Enrollments>(`/people/${id}/enrollments`);
  const discounts = useClubQuery<Discounts>(can(['finance.view', 'pricing.manage']) ? '/discounts' : null);
  const access = useClubQuery<Access>(can('people.invite') ? `/people/${id}/access` : null);
  const [panel, setPanel] = useState<Panel>(null);
  const [done, setDone] = useState<ReactNode>(null);
  const { run, busy, error } = useAction();
  useTitle(p ? `${p.firstName} ${p.lastName}` : 'Ficha');

  const open = (next: Panel) => () => { setDone(null); setPanel(next); };
  const close = () => setPanel(null);
  const saved: Saved = (message = null) => {
    setPanel(null);
    setDone(message);
    for (const q of [query, statement, collection, libreta, sports, discounts]) q.reload();
    list.changed();
  };
  const change = (body: unknown, message: string) => run(async () => { await api(`/people/${id}`, { method: 'PATCH', body }); saved(message); });
  const payable = can('payments.record') && statement.data !== null;
  usePayKey(payable, () => setPanel('pay'));

  return (
    <article className="person">
      <Back to={`${list.base}?${list.search}`} label={list.label} />
      <Loaded query={query}>
        {(p) => {
          const name = `${p.firstName} ${p.lastName}`;
          const here = p.status !== 'INACTIVE';
          const edits = can('members.edit') && here;
          const owes = statement.data !== null && statement.data.totals.debtCents > 0;
          const actions = [
            payable && { icon: PayIcon, text: 'Cobrar', panel: 'pay' as const, main: true },
            can('debtors.notify') && owes && { icon: TellIcon, text: 'Avisar', panel: 'notice' as const },
            edits && p.status === 'ACTIVE' && { icon: EnrollIcon, text: 'Inscribir', panel: 'enroll' as const },
            here && p.card !== null && { icon: CardIcon, text: 'Carnet', panel: 'card' as const },
            edits && { icon: EditIcon, text: 'Editar', panel: 'edit' as const },
            can('people.invite') && here && { icon: InviteIcon, text: 'Invitar', panel: 'access' as const },
          ].filter((a) => a !== false);
          return (
            <>
              <header className="top"><div>
                <h1>{name}</h1>
                <p>{[PERSON_STATUS[p.status] + (p.leftOn ? ` desde el ${day(p.leftOn)}` : ''), p.birthDate && ageText(p.birthDate, today()), p.dni ? `DNI ${dniText(p.dni)}` : 'Falta el DNI'].filter(Boolean).join('. ')}</p>
              </div></header>
              <Done>{done}</Done>
              <Notice>{error}</Notice>
              <div className="person-top">
                <div>
                  <Loaded query={sports}>{(s) => (
                    <Sports person={p} enrollments={s.enrollments.filter((e) => !e.endedOn || e.endedOn >= today())} edits={edits} busy={busy}
                      onCategory={(category) => open({ category })()}
                      onPosition={(position) => open({ position })()}
                      onLeave={(e) => void run(async () => { await api(`/enrollments/${e.id}/end`, { method: 'POST', body: {} }); saved(`${p.firstName} dejó ${e.disciplineName}.`); })} />
                  )}</Loaded>
                  {actions.length > 0 && (
                    <div className="deeds" role="group" aria-label={`Acciones para ${p.firstName}`}>
                      {actions.map(({ icon: Icon, text, panel: next, main }) => (
                        <button key={text} type="button" className={main ? undefined : 'secondary'} aria-keyshortcuts={main ? 'P' : undefined} onClick={open(next)}><Icon />{text}</button>
                      ))}
                    </div>
                  )}
                </div>
                <Dues person={p} statement={statement.data} collection={collection.data}
                  actions={money && <>
                    {can('debtors.notify') && owes && <button type="button" className="link" onClick={open('promise')}>Anotar promesa</button>}
                    {can('billing.issue') && here && <button type="button" className="link" onClick={open('charge')}>Agregar cargo</button>}
                  </>} />
              </div>
              {!money && <p className="section">Para ver las cuotas y los pagos te falta el permiso «{label('finance.view')}».</p>}
              {money && <Loaded query={libreta}>{(l) => <Fees flat libreta={l} first={Math.min(l.year, Number(p.joinedOn.slice(0, 4)))} onYear={setYear} />}</Loaded>}
              {statement.data && <AccountAdvances accountId={p.accountId} advances={statement.data.advances.filter((a) => alone || a.personId === id)} saved={saved} />}
              <div className="person-more">
                {money && <div>
                  <Loaded query={statement}>{(s) => <Payments accountId={p.accountId} title={alone ? 'Pagos recientes' : 'Pagos de la cuenta'} statement={s} saved={saved} />}</Loaded>
                  {collection.data && <History collection={collection.data} />}
                </div>}
                <div>
                  <Facts person={p} actions={edits && <>
                    {alone && <button type="button" className="link" onClick={open('share')}>Compartir la cuenta</button>}
                    <button type="button" className="link" disabled={busy} onClick={() => void (p.status === 'ACTIVE' ? change({ status: 'SUSPENDED' }, `${p.firstName} quedó en suspenso.`) : change({ status: 'ACTIVE' }, `${p.firstName} volvió a estar en actividad.`))}>{p.status === 'ACTIVE' ? 'Suspender' : 'Reactivar'}</button>
                    <button type="button" className="link" onClick={open('leave')}>Dar de baja</button>
                  </>} />
                  <Benefits person={p} statement={statement.data} discounts={discounts} saved={saved} give={can('discounts.manage') && here && <button type="button" className="link" onClick={open('scholarship')}>Dar una beca</button>} />
                  {access.data && <AppAccess access={access.data} manage={here && <button type="button" className="link" onClick={open('access')}>Administrar</button>} />}
                  {sports.data && <Past enrollments={sports.data.enrollments.filter((e) => e.endedOn && e.endedOn < today())} />}
                </div>
              </div>

              {panel === 'pay' && statement.data && <Dialog title={`Cobrar a ${p.firstName}`} onClose={close}>
                {!alone && <p>El pago entra a la cuenta que comparte con {others(p)} y cubre primero lo más viejo de todos.</p>}
                <PaymentForm account={{ id: p.accountId, name: alone ? name : p.accountName }} statement={statement.data} saved={saved} />
              </Dialog>}
              {panel === 'notice' && <NoticeFlow accountIds={[p.accountId]} onNoticed={() => undefined} onClose={() => { close(); collection.reload(); list.changed(); }} />}
              {panel === 'promise' && statement.data && <Dialog title="Anotar promesa" onClose={close}><PromiseForm accountId={p.accountId} debtCents={statement.data.totals.debtCents} saved={saved} /></Dialog>}
              {panel === 'charge' && <Dialog title="Agregar cargo" onClose={close}><ChargeForm accountId={p.accountId} saved={saved} /></Dialog>}
              {panel === 'enroll' && <Dialog title={`Inscribir a ${p.firstName}`} onClose={close}>
                {p.birthDate ? <Enroll person={p} taken={sports.data?.enrollments ?? []} saved={saved} /> : (
                  <><p>Falta la fecha de nacimiento: de ahí sale la categoría.</p><div className="dialog-actions"><button type="button" onClick={open('edit')}>Cargarla</button></div></>
                )}
              </Dialog>}
              {panel !== null && typeof panel === 'object' && 'category' in panel && <Dialog title={`Categoría de ${p.firstName}`} onClose={close}><CategoryForm enrollment={panel.category} seasonId={sports.data?.seasonId ?? null} saved={saved} /></Dialog>}
              {panel !== null && typeof panel === 'object' && 'position' in panel && <Dialog title={`Posición de ${p.firstName}`} onClose={close}><PositionForm enrollment={panel.position} saved={saved} /></Dialog>}
              {panel === 'scholarship' && <Dialog title={`Beca para ${p.firstName}`} onClose={close}><ScholarshipForm person={p} enrollments={sports.data?.enrollments ?? []} saved={saved} /></Dialog>}
              {panel === 'card' && p.card && <Dialog title={`Carnet de ${p.firstName}`} onClose={close}><Card person={p} card={p.card} /></Dialog>}
              {panel === 'edit' && <Dialog title="Editar socio" onClose={close}><PersonEdit person={p} saved={saved} /></Dialog>}
              {panel === 'access' && <Dialog title={`Acceso de ${p.firstName} a la app`} onClose={close}><PersonAccess personId={id} changed={access.reload} /></Dialog>}
              {panel === 'share' && <Dialog title={`Compartir la cuenta de ${p.firstName}`} onClose={close}><JoinAccount accountId={p.accountId} saved={saved} /></Dialog>}
              {panel === 'leave' && <Dialog title={`Dar de baja a ${name}`} onClose={close}>
                <p>La baja es definitiva. Su historia y sus deudas se conservan.</p>
                <div className="dialog-actions">
                  <button type="button" className="secondary" onClick={close}>Cancelar</button>
                  <button type="button" className="danger" disabled={busy} onClick={() => { close(); void change({ status: 'INACTIVE' }, `${name} ya no es parte del padrón.`); }}>Dar de baja</button>
                </div>
              </Dialog>}
            </>
          );
        }}
      </Loaded>
    </article>
  );
}

const others = (p: PersonDetail) => listed(p.sharesWith.map((o) => o.firstName));

/** Lo primero que se busca de alguien: qué hace y en qué categoría juega. */
function Sports({ person, enrollments, edits, busy, onCategory, onPosition, onLeave }: {
  person: PersonDetail; enrollments: Enrollment[]; edits: boolean; busy: boolean; onCategory: (e: Enrollment) => void; onPosition: (e: Enrollment) => void; onLeave: (e: Enrollment) => void;
}) {
  const { role } = useAccess();
  if (enrollments.length === 0) return <p className="no-sport">Sin disciplina. Socio {person.categoryName.toLowerCase()}.</p>;
  return (
    <>
    <ul className="plays" aria-label="Disciplinas">
      {enrollments.map((e) => (
        <li key={e.id}>
          <p><span>{e.disciplineName}</span> <b className={e.category ? undefined : 'none'}>{e.category?.name ?? 'Sin categoría'}</b></p>
          <small>{e.leagueName}, {e.startedOn > today() ? 'empieza' : 'desde'} el {shortDay(e.startedOn)}{e.position && `, ${e.position}`}{e.category?.isException && `. Categoría elegida por el club: ${e.exceptionReason}`}</small>
          {edits && !e.endedOn && (
            <div className="row">
              <button type="button" className="link" onClick={() => onPosition(e)}>{e.position ? 'Cambiar' : 'Agregar'} posición<span className="sr"> en {e.disciplineName}</span></button>
              <button type="button" className="link" onClick={() => onCategory(e)}>Cambiar categoría<span className="sr"> en {e.disciplineName}</span></button>
              <Confirm label={`Dejar ${e.disciplineName}`} title={`${person.firstName} deja ${e.disciplineName}`} question="Desde el mes que viene no se le cobra más. Lo que debe hasta hoy queda." disabled={busy} onConfirm={() => onLeave(e)} />
            </div>
          )}
        </li>
      ))}
    </ul>
    {/* Un DT ve solo sus planteles y entra por ahí; el dueño los ve todos. */}
    {role === 'OWNER' && <p><Link to={`/planteles/jugador/${person.id}`}>Partidos y minutos</Link></p>}
    </>
  );
}

function Enroll({ person, taken, saved }: { person: PersonDetail; taken: Enrollment[]; saved: Saved }) {
  const query = useClubQuery<{ disciplines: Discipline[] }>('/disciplines');
  return <Loaded query={query}>{({ disciplines }) => <EnrollForm person={person} disciplines={disciplines} taken={taken} saved={saved} />}</Loaded>;
}

/** Lo que debe esta persona. Si comparte la cuenta, el total va aparte y nunca sumado a lo suyo. */
function Dues({ person: p, statement, collection, actions }: { person: PersonDetail; statement: Statement | null; collection: AccountCollection | null; actions: ReactNode }) {
  const shared = p.sharesWith.length > 0;
  const money = p.debtCents !== null;
  if (!money && !shared) return null;
  const free = statement ? statement.totals.creditCents - statement.totals.advanceCents : 0;
  const notDue = (p.debtCents ?? 0) - (p.overdueCents ?? 0);
  return (
    <div>
      {money && (
        <div className="owes" role="group" aria-label="Deuda">
          {p.debtCents! > 0 && <p><Money cents={p.debtCents!} big /></p>}
          <p className={p.debtCents === 0 ? 'settled' : undefined}>
            {duesSince(p)}
            {p.overdueCents! > 0 && notDue > 0 && `. ${pesos(notDue)} todavía no venció`}
            {shared && p.accountLevelCents! > 0 && `. ${pesos(p.accountLevelCents!)} son de la cuenta`}
            {!shared && free > 0 && `. Tiene ${pesos(free)} a cuenta de la próxima cuota`}
          </p>
          {p.accountDebtCents! > 0 && collection && <p>{capital(contact(collection))}</p>}
        </div>
      )}
      {shared && (
        <div className="shares">
          <p>Comparte cuenta con {p.sharesWith.map((o, i) => <span key={o.id}>{i > 0 && (i === p.sharesWith.length - 1 ? ' y ' : ', ')}<Link to={`/socios/${o.id}`}>{o.firstName} {o.lastName}</Link>{o.status === 'INACTIVE' && ' (baja)'}</span>)}.</p>
          {money && p.accountDebtCents! > 0 && <p>La cuenta debe <Money cents={p.accountDebtCents!} strong /> en total{p.unassignedDebtCents! > 0 && `, ${pesos(p.unassignedDebtCents!)} sin persona`}.</p>}
        </div>
      )}
      <div className="row">{shared && <Link className="tap" to={`/cuentas/${p.accountId}`}>Ver la cuenta</Link>}{actions}</div>
    </div>
  );
}

/** Lo que el club sabe de la persona. Un dato nuevo es un renglón más de esta lista; los que faltan no dejan hueco. */
function Facts({ person: p, actions }: { person: PersonDetail; actions: ReactNode }) {
  const shared = p.sharesWith.length > 0;
  const phone = contactValue(p.phone, p.ownPhone, !shared);
  const email = contactValue(p.email, p.ownEmail, !shared);
  const facts: [string, ReactNode][] = [
    ['Tipo de socio', p.categoryName],
    ['Nacimiento', p.birthDate && day(p.birthDate)],
    ['En el club', `Desde el ${day(p.joinedOn)}, ${seniority(p.joinedOn, p.leftOn ?? today())}`],
    [shared ? 'Teléfono para avisos de pago' : 'Teléfono', phone && <a href={`tel:${phone.replace(/[^\d+]/g, '')}`}>{phone}</a>],
    [shared ? 'Email para avisos de pago' : 'Email', email && <a href={`mailto:${email}`}>{email}</a>],
    ...(shared ? [
      ['Teléfono propio', p.ownPhone && <a href={`tel:${p.ownPhone.replace(/[^\d+]/g, '')}`}>{p.ownPhone}</a>] as [string, ReactNode],
      ['Email propio', p.ownEmail && <a href={`mailto:${p.ownEmail}`}>{p.ownEmail}</a>] as [string, ReactNode],
    ] : []),
    ['Contacto de emergencia', p.emergencyName && `${p.emergencyName}${p.emergencyRelation ? ` (${p.emergencyRelation})` : ''}`],
    ['Teléfono de emergencia', p.emergencyPhone && <a className="tap" href={`tel:${p.emergencyPhone.replace(/[^\d+]/g, '')}`}>{p.emergencyPhone}</a>],
  ];
  return (
    <Section title="Datos">
      <dl className="data">{facts.filter(([, value]) => value).map(([name, value]) => <div key={name}><dt>{name}</dt><dd>{value}</dd></div>)}</dl>
      {actions && <div className="row">{actions}</div>}
    </Section>
  );
}

function Benefits({ person: p, statement, discounts, saved, give }: {
  person: PersonDetail; statement: Statement | null; discounts: { data: Discounts | null; error: string }; saved: Saved; give: ReactNode;
}) {
  const scholarships = discounts.data?.scholarships.filter((s) => s.personId === p.id) ?? [];
  // Los automáticos (hermanos, varias disciplinas) se leen de su última cuota: ahí está lo que de verdad se descontó.
  const month = (c: Statement['charges'][number]) => (c.period ? c.period.year * 12 + c.period.month : 0);
  const fees = statement?.charges.filter((c) => c.personId === p.id && c.period && !c.lateFee) ?? [];
  const last = Math.max(0, ...fees.map(month));
  const automatic = fees.filter((c) => month(c) === last).flatMap((c) => c.adjustments
    .filter((a) => (a.kind === 'SIBLING' || a.kind === 'MULTI_DISCIPLINE') && a.amountCents > 0).map((a) => ({ ...a, period: c.period!, id: c.id })));
  if (scholarships.length + automatic.length === 0 && !give && !discounts.error) return null;
  return (
    <Section title="Becas y descuentos" actions={give}>
      <Notice>{discounts.error}</Notice>
      {scholarships.length + automatic.length === 0 ? !discounts.error && <p>No tiene.</p> : (
        <ul className="rows">
          {scholarships.map((s) => (
            <li key={s.id} className="line price-line"><div>Beca: {scholarshipText(s)}<small>{s.reason}. Desde el {day(s.validFrom)}{s.validTo && ` hasta el ${day(s.validTo)}`}</small></div><EndScholarship id={s.id} name={p.firstName} saved={saved} /></li>
          ))}
          {automatic.map((a) => <li key={`${a.id}.${a.kind}`} className="line price-line"><div>{a.reason}<small>En la cuota de {periodName(a.period)}</small></div><span><Money cents={-a.amountCents} /></span></li>)}
        </ul>
      )}
    </Section>
  );
}

function AppAccess({ access: { links, invitations }, manage }: { access: Access; manage: ReactNode }) {
  return (
    <Section title="Acceso a la app" actions={manage}>
      {links.length + invitations.length === 0 ? <p>Todavía nadie ve sus cuotas ni su carnet desde la app.</p> : (
        <ul className="rows">
          {links.map((l) => <li key={l.id}>{l.email ?? 'Cuenta vinculada'}<small>Tiene acceso desde el {shortDay(l.createdAt)}</small></li>)}
          {invitations.map((i) => <li key={i.id}>{i.invitedEmail}<small>Invitación pendiente, vence el {shortDay(i.expiresAt)}</small></li>)}
        </ul>
      )}
    </Section>
  );
}

function Past({ enrollments }: { enrollments: Enrollment[] }) {
  if (enrollments.length === 0) return null;
  return (
    <Section title="Disciplinas anteriores">
      <ul className="rows">{enrollments.map((e) => <li key={e.id}>{[e.disciplineName, e.category?.name].filter(Boolean).join(' ')}<small>{e.leagueName}, del {day(e.startedOn)} al {day(e.endedOn!)}</small></li>)}</ul>
    </Section>
  );
}

/** El mismo código que el socio lleva en su teléfono, para mostrarlo o sacarle una foto en el club. */
function Card({ person: p, card }: { person: PersonDetail; card: NonNullable<PersonDetail['card']> }) {
  return (
    <>
      <p>{[`${p.firstName} ${p.lastName}`, `Socio ${p.categoryName.toLowerCase()}`, ...p.sports.map((s) => [s.disciplineName, s.category].filter(Boolean).join(' '))].join('. ')}.</p>
      {p.status === 'SUSPENDED' ? <Notice kind="info">Está en suspenso: al leerlo, avisa.</Notice> : !card.valid && <Notice kind="info">No vale mientras tenga cuotas vencidas.</Notice>}
      <Qr text={cardUrl(window.location.origin, card.code)} label={`Código QR del carnet de ${p.firstName} ${p.lastName}`} />
    </>
  );
}
