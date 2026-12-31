import { useState, type FormEvent } from 'react';
import { useClub, useClubQuery } from '../features/auth/AuthContext';
import { Needs, useAccess } from '../features/permissions/AccessContext';
import { advancesKept, type CollectionRules, freezeExample, joinExample, type JoinRule, type LateFeeType, lateFeeExample } from '../features/rules/rules';
import { percentText, readDiscount } from '../features/sports/sports';
import { Done, PageHeader, SETTINGS } from '../shared/components/layout';
import { Field, Loaded, Notice, Section } from '../shared/components/ui';
import { useAction } from '../shared/hooks/useQuery';
import type { Category } from '../shared/types/api';
import { day, pesos, today } from '../shared/utils/format';

/** Si el club todavía no puso precios, el ejemplo usa este importe. */
const EXAMPLE_CENTS = 2_000_000;
const LATE: Record<LateFeeType | 'OFF', string> = { OFF: 'Sin recargo', FIXED: 'Monto fijo', PERCENT: 'Porcentaje' };
const JOIN: Record<JoinRule, string> = { FULL_MONTH: 'El mes completo', PRORATED: 'Los días que faltan', NEXT_MONTH: 'Nada hasta el mes siguiente' };

export function RulesPage() {
  return <Needs permission={['finance.view', 'pricing.manage']}><Rules /></Needs>;
}

function Rules() {
  const { can } = useAccess();
  const query = useClubQuery<CollectionRules>('/collection-rules');
  const settings = useClubQuery<{ dueDay: number }>('/organization');
  const categories = useClubQuery<{ categories: Category[] }>(can('members.view') ? '/categories' : null);
  const [done, setDone] = useState('');
  // El ejemplo usa la cuota que más se paga en el club: así el número es uno conocido.
  const typical = categories.data?.categories.filter((c) => c.currentPriceCents).sort((a, b) => b.peopleCount - a.peopleCount)[0]?.currentPriceCents ?? EXAMPLE_CENTS;
  return (
    <>
      <PageHeader title="Reglas de cobro" back={SETTINGS} />
      <Done>{done}</Done>
      <Loaded query={query}>
        {(rules) => <RulesForm key={JSON.stringify(rules)} rules={rules} feeCents={typical} dueDay={settings.data?.dueDay ?? 10} saved={() => { setDone('Reglas guardadas.'); query.reload(); window.dispatchEvent(new Event('collection-rules-saved')); }} />}
      </Loaded>
    </>
  );
}

function RulesForm({ rules: { lateFee, joinProration, freezeAdvancePrice, autoIssue, transfersEnabled, pendingAdvances }, feeCents, dueDay, saved }: { rules: CollectionRules; feeCents: number; dueDay: number; saved: () => void }) {
  const { api } = useClub();
  const { can } = useAccess();
  const manage = can('pricing.manage');
  const { run, busy, error, setError } = useAction();
  const [kind, setKind] = useState<LateFeeType | 'OFF'>(lateFee.enabled ? lateFee.type! : 'OFF');
  const [fixed, setFixed] = useState(lateFee.fixedCents ? pesos(lateFee.fixedCents).slice(2) : '');
  const [percent, setPercent] = useState(lateFee.percentBp ? percentText(lateFee.percentBp) : '');
  const [days, setDays] = useState(String(lateFee.daysAfterDue ?? 10));
  const [join, setJoin] = useState(joinProration);
  const [freeze, setFreeze] = useState(freezeAdvancePrice);
  const [auto, setAuto] = useState(autoIssue.enabled);
  const [transferIntake, setTransferIntake] = useState(transfersEnabled);
  const [issueDay, setIssueDay] = useState(String(autoIssue.day));
  const value = kind === 'OFF' ? null : readDiscount(kind, kind === 'FIXED' ? fixed : percent);
  const wait = /^\d{1,3}$/.test(days) && Number(days) >= 1 && Number(days) <= 365 ? Number(days) : null;
  // El próximo vencimiento: la primera cuota a la que le podría tocar.
  const now = today();
  const [year, month] = now.split('-').map(Number) as [number, number];
  const thisMonth = `${now.slice(0, 8)}${String(dueDay).padStart(2, '0')}`;
  const due = thisMonth >= now ? thisMonth : `${month === 12 ? year + 1 : year}-${String((month % 12) + 1).padStart(2, '0')}-${String(dueDay).padStart(2, '0')}`;

  function submit(event: FormEvent) {
    event.preventDefault();
    if (kind !== 'OFF' && !value) return setError(kind === 'FIXED' ? 'Escribí el recargo en pesos, así: 1.500' : 'Escribí un porcentaje de hasta 100, por ejemplo 10.');
    if (kind !== 'OFF' && !wait) return setError('Escribí los días de espera, de 1 a 365.');
    const chosen = Number(issueDay);
    if (auto && !(Number.isInteger(chosen) && chosen >= 1 && chosen <= 28)) return setError('El día de emisión va de 1 a 28.');
    void run(async () => {
      await api('/collection-rules', {
        method: 'PUT',
        body: {
          lateFee: value ? { enabled: true, type: kind, fixedCents: value.fixedCents, percentBp: value.percentBp, daysAfterDue: wait }
            : { enabled: false, type: lateFee.type, fixedCents: lateFee.fixedCents, percentBp: lateFee.percentBp, daysAfterDue: lateFee.daysAfterDue },
          joinProration: join, freezeAdvancePrice: freeze,
          autoIssue: { enabled: auto, day: auto ? chosen : autoIssue.day }, transfersEnabled: transferIntake,
        },
      });
      saved();
    });
  }

  return (
    <form className="form sheet" onSubmit={submit}>
      <Section title="Emisión de cuotas">
        <label className="choice"><input type="checkbox" checked={auto} disabled={!manage} onChange={(e) => setAuto(e.target.checked)} /><span>Las cuotas se emiten solas cada mes</span></label>
        {auto
          ? <Field label="Día del mes (1 a 28)"><input required inputMode="numeric" autoComplete="off" disabled={!manage} value={issueDay} onChange={(e) => { setIssueDay(e.target.value.trim()); setError(''); }} /></Field>
          : <p>Apagada: hay que preparar y emitir cada mes desde Cuotas.</p>}
      </Section>
      <Section title="Transferencias del banco">
        <label className="choice"><input type="checkbox" checked={transferIntake} disabled={!manage || busy} onChange={(e) => setTransferIntake(e.target.checked)} /><span>Reconocer transferencias<small>Permite cargar el extracto del banco para identificar a qué socio corresponde cada movimiento.</small></span></label>
      </Section>
      <Section title="Recargo por mora">
        <p>Se suma una sola vez por cada cuota que se paga tarde, y figura aparte de la cuota.</p>
        <fieldset disabled={!manage}>
          <legend>Cuánto se cobra</legend>
          <div className="segments">
            {(Object.keys(LATE) as (keyof typeof LATE)[]).map((k) => <label key={k}><input type="radio" name="late" checked={kind === k} onChange={() => { setKind(k); setError(''); }} />{LATE[k]}</label>)}
          </div>
        </fieldset>
        {kind !== 'OFF' && (
          <>
            <div className="grid">
              {kind === 'FIXED'
                ? <Field label="Recargo en pesos"><input required inputMode="decimal" autoComplete="off" disabled={!manage} value={fixed} onChange={(e) => { setFixed(e.target.value); setError(''); }} /></Field>
                : <Field label="Porcentaje de lo que falta pagar"><input required inputMode="decimal" autoComplete="off" disabled={!manage} value={percent} onChange={(e) => { setPercent(e.target.value); setError(''); }} /></Field>}
              <Field label="Días después del vencimiento"><input required inputMode="numeric" autoComplete="off" disabled={!manage} value={days} onChange={(e) => { setDays(e.target.value.trim()); setError(''); }} /></Field>
            </div>
            <div role="status">{value && wait && <p><b>Ejemplo.</b> {lateFeeExample(feeCents, due, wait, value)}</p>}</div>
            <p>{lateFee.enabledOn
              ? `Alcanza a las cuotas que vencen desde el ${day(lateFee.enabledOn)}. Si cambiás el importe o los días, los recargos ya cobrados quedan como están.`
              : 'No es para atrás: alcanza a las cuotas que vencen desde el día en que lo guardás. A las que ya vencieron no se les suma nada.'}</p>
          </>
        )}
        {kind === 'OFF' && lateFee.enabled && <p>Los recargos que ya se cobraron siguen en la cuenta de cada socio. Si más adelante lo volvés a poner, vale solo para las cuotas que venzan desde ese día.</p>}
      </Section>
      <Section title="Altas a mitad de mes">
        <fieldset disabled={!manage}>
          <legend>Qué paga ese mes quien entra con el mes empezado</legend>
          <div className="checks-list">
            {(Object.keys(JOIN) as JoinRule[]).map((k) => (
              <label key={k}><input type="radio" name="join" checked={join === k} onChange={() => setJoin(k)} /><span><b>{JOIN[k]}</b><small>{joinExample(k, feeCents)}</small></span></label>
            ))}
          </div>
        </fieldset>
        <p className="muted">Los ejemplos son para una cuota de {pesos(feeCents)} y un alta el día 16 de un mes de 30. Vale para la cuota social y las disciplinas, desde la próxima emisión.</p>
      </Section>
      <Section title="Cuotas adelantadas">
        <label className="choice"><input type="checkbox" checked={freeze} disabled={!manage} onChange={(e) => setFreeze(e.target.checked)} /><span>Quien adelanta conserva el precio</span></label>
        <p role="status"><b>Ejemplo.</b> {freezeExample(freeze, feeCents)}</p>
        {advancesKept(pendingAdvances) && <p>{advancesKept(pendingAdvances)}</p>}
      </Section>
      <Notice>{error}</Notice>
      {manage ? <button disabled={busy}>{busy ? 'Guardando…' : 'Guardar reglas'}</button> : <p>Para cambiarlas hace falta el permiso «Precios y disciplinas». Lo asigna el dueño del club.</p>}
    </form>
  );
}
