import { useState, type FormEvent } from 'react';
import { useClub, useClubQuery } from '../features/auth/AuthContext';
import { useAccess } from '../features/permissions/AccessContext';
import { DiscountFields } from '../features/sports/DiscountFields';
import { EndScholarship } from '../features/sports/EndScholarship';
import { discountText, readDiscount, scholarshipText, type DiscountRule, type Discounts, type DiscountValue } from '../features/sports/sports';
import { Dialog } from '../shared/components/Dialog';
import { Done, PageHeader, SETTINGS } from '../shared/components/layout';
import { Loaded, Notice, Section, Table } from '../shared/components/ui';
import { useAction } from '../shared/hooks/useQuery';
import { capital, day } from '../shared/utils/format';

type Kind = DiscountRule['kind'];
const RULES: { kind: Kind; path: string; title: string; detail: string }[] = [
  { kind: 'SIBLING', path: 'sibling', title: 'Hermanos', detail: 'El que paga la cuota más alta la paga entera. Los demás tienen el descuento.' },
  { kind: 'MULTI_DISCIPLINE', path: 'multi-discipline', title: 'Más de una disciplina', detail: 'La más cara se paga entera. Las otras tienen el descuento.' },
];
const SCOPES = { FAMILY: 'Toda la familia', SAME_DISCIPLINE: 'Solo si hacen la misma disciplina' };

export function DiscountsPage() {
  const { can } = useAccess();
  const manage = can('pricing.manage');
  const query = useClubQuery<Discounts>('/discounts');
  const [editing, setEditing] = useState<Kind | null>(null);
  const [done, setDone] = useState('');
  const [shown, setShown] = useState(15);
  const saved = (text: string) => { setEditing(null); setDone(text); query.reload(); };
  return (
    <>
      <PageHeader title="Descuentos y becas" back={SETTINGS}>
        <p>Se aplican solos al emitir la cuota y quedan escritos en la cuenta de cada familia. No cambian lo que ya se emitió. La cuota social solo se descuenta con una beca.</p>
      </PageHeader>
      <Done>{done}</Done>
      <Loaded query={query}>
        {({ rules, stackDiscounts, scholarships }) => {
          const target = RULES.find((r) => r.kind === editing);
          return (
            <>
              <Table stack caption="Descuentos automáticos" head={['Descuento', 'Cómo se aplica', { label: 'Cuánto', money: true }, '']}>
                {RULES.map((r) => {
                  const rule = rules.find((x) => x.kind === r.kind);
                  const on = rule?.active ? rule : null;
                  return (
                    <tr key={r.kind}>
                      <th scope="row" className="name">{r.title}</th>
                      <td className="under">{on?.siblingScope === 'SAME_DISCIPLINE' ? `${SCOPES.SAME_DISCIPLINE}. ` : ''}{r.detail}</td>
                      <td className="num main">{on ? discountText(on) : 'Sin descuento'}</td>
                      <td className="act beside">{manage && <button type="button" className="link" onClick={() => { setDone(''); setEditing(r.kind); }}>{on ? 'Cambiar' : 'Poner descuento'}<span className="sr"> por {r.title.toLowerCase()}</span></button>}</td>
                    </tr>
                  );
                })}
              </Table>
              <Stack value={stackDiscounts} manage={manage} saved={saved} />
              <Section title={scholarships.length > 0 ? `Becas: ${scholarships.length}` : 'Becas'}>
                <p>Se dan desde la ficha del socio, en «Disciplinas y becas». El motivo lo ve el club, no la familia.</p>
                {scholarships.length === 0 ? <p>No hay becas vigentes.</p> : (
                  <Table stack caption="Becas" head={['Socio', 'Beca', 'Motivo', 'Vigencia', '']}>
                    {scholarships.slice(0, shown).map((s) => (
                      <tr key={s.id}>
                        <th scope="row" className="name full">{s.personName}</th>
                        <td className="under full">{capital(scholarshipText(s))}</td>
                        <td className="under full">{s.reason}</td>
                        <td className="under full">Desde el {day(s.validFrom)}{s.validTo && ` hasta el ${day(s.validTo)}`}</td>
                        <td className="act"><EndScholarship id={s.id} name={s.personName} saved={saved} /></td>
                      </tr>
                    ))}
                  </Table>
                )}
                {scholarships.length > shown && <p><button type="button" className="secondary" onClick={() => setShown(shown + 50)}>Ver más becas</button></p>}
              </Section>
              {target && (
                <Dialog title={`Descuento: ${target.title.toLowerCase()}`} onClose={() => setEditing(null)}>
                  <RuleForm path={target.path} kind={target.kind} rule={rules.find((r) => r.kind === target.kind) ?? null} saved={saved} />
                </Dialog>
              )}
            </>
          );
        }}
      </Loaded>
    </>
  );
}

/** Si a alguien le tocan dos descuentos: gana el mayor, o se suman. */
function Stack({ value, manage, saved }: { value: boolean; manage: boolean; saved: (text: string) => void }) {
  const { api } = useClub();
  const { run, busy, error } = useAction();
  const set = (stackDiscounts: boolean) => void run(async () => {
    await api('/discounts/settings', { method: 'PUT', body: { stackDiscounts } });
    saved(stackDiscounts ? 'Desde ahora los descuentos se suman.' : 'Desde ahora se aplica solo el descuento mayor.');
  });
  return (
    <fieldset className="section" disabled={!manage || busy}>
      <legend>Si a un socio le tocan dos descuentos</legend>
      <div className="segments">
        <label><input type="radio" name="stack" checked={!value} onChange={() => set(false)} />Solo el mayor</label>
        <label><input type="radio" name="stack" checked={value} onChange={() => set(true)} />Se suman</label>
      </div>
      <Notice>{error}</Notice>
    </fieldset>
  );
}

function RuleForm({ path, kind, rule, saved }: { path: string; kind: Kind; rule: DiscountRule | null; saved: (text: string) => void }) {
  const { api } = useClub();
  const { run, busy, error, setError } = useAction();
  const [scope, setScope] = useState<keyof typeof SCOPES>(rule?.siblingScope ?? 'FAMILY');
  const send = (value: DiscountValue, active: boolean, text: string) => void run(async () => {
    await api(`/discounts/rules/${path}`, { method: 'PUT', body: { valueType: value.valueType, percentBp: value.percentBp, fixedCents: value.fixedCents, active, ...(kind === 'SIBLING' ? { siblingScope: scope } : {}) } });
    saved(text);
  });
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const value = readDiscount(form.get('type') as DiscountValue['valueType'], String(form.get('value')));
    if (!value) return setError('Escribí un porcentaje de 1 a 100, o un importe como 5.000.');
    send(value, true, 'Descuento guardado. Rige desde la próxima emisión.');
  }
  return (
    <form className="form" onSubmit={submit}>
      <DiscountFields value={rule} />
      {kind === 'SIBLING' && (
        <fieldset>
          <legend>Quiénes cuentan como hermanos</legend>
          <div className="segments">
            {Object.entries(SCOPES).map(([key, label]) => <label key={key}><input type="radio" name="scope" checked={scope === key} onChange={() => setScope(key as keyof typeof SCOPES)} />{label}</label>)}
          </div>
        </fieldset>
      )}
      <Notice>{error}</Notice>
      <div className="dialog-actions">
        {rule?.active && <button type="button" className="secondary" disabled={busy} onClick={() => send(rule, false, 'Se quitó el descuento.')}>Quitar el descuento</button>}
        <button disabled={busy}>Guardar descuento</button>
      </div>
    </form>
  );
}
