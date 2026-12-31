import { useState, type ReactNode } from 'react';
import { CheckIcon } from '../../shared/components/icons';
import { Field, Money, Notice, Seal } from '../../shared/components/ui';
import type { Advance, PublicAdvance } from '../../shared/types/api';
import { advancedLabel, type Advanceable, monthsOf, peopleIn, waiting } from './advances';

/** «Adelantar cuotas», plegado. Se abre solo la primera vez que hace falta y después lo maneja la persona. */
export function AdvanceDetails({ needed = false, children }: { needed?: boolean; children: ReactNode }) {
  const [open, setOpen] = useState(needed);
  const [asked, setAsked] = useState(needed);
  if (needed && !asked) {
    setAsked(true);
    setOpen(true);
  }
  return <details className="other-ways" open={open} onToggle={(e) => setOpen(e.currentTarget.open)}><summary>Adelantar cuotas</summary>{children}</details>;
}

/** No se pudieron traer los meses. Se dice, pero no frena el pago de la deuda. */
export const AdvanceUnavailable = ({ query }: { query: { data: unknown; error: string; reload: () => void } }) =>
  query.error && !query.data ? <Notice kind="info">No pudimos ver qué cuotas se pueden adelantar. <button type="button" className="link" onClick={query.reload}>Reintentar</button></Notice> : null;

/** Elegir meses para adelantar, de toda la familia o de un integrante. No suma la deuda: eso lo muestra cada pantalla. */
export function AdvancePicker({ items, chosen, onChange, frozen, disabled, forClub }: {
  items: readonly Advanceable[]; chosen: ReadonlySet<string>; onChange: (next: ReadonlySet<string>) => void;
  frozen: boolean; disabled?: boolean; /** Lo lee el equipo, no la familia. */ forClub?: boolean;
}) {
  const [who, setWho] = useState('');
  const people = peopleIn(items);
  return (
    <>
      <p>{frozen ? `Si la cuota sube, no ${forClub ? 'paga' : 'pagás'} la diferencia.` : `Si la cuota sube antes de ese mes, después ${forClub ? 'paga' : 'pagás'} la diferencia.`}</p>
      {people.length > 1 && (
        <Field label="De quién">
          <select value={who} onChange={(e) => setWho(e.target.value)}>
            <option value="">Toda la familia</option>{people.map((p) => <option key={p.who} value={p.who}>{p.name}</option>)}
          </select>
        </Field>
      )}
      <div className="dues" role="group" aria-label="Meses para adelantar">
        <ul>
          {monthsOf(items, who || null).map((m) => {
            const picked = m.items.filter((i) => chosen.has(i.key)).length;
            const text = <span>{m.label}<small>{m.items.length === 0 && <Seal />} {m.detail}{picked > 0 && picked < m.items.length && `. Elegiste ${picked} de ${m.items.length}`}</small></span>;
            if (m.items.length === 0) return <li key={m.key}><div className="due plain">{text}</div></li>;
            return (
              <li key={m.key}>
                <label className="due check">
                  <input type="checkbox" checked={picked === m.items.length} disabled={disabled} onChange={() => {
                    const next = new Set(chosen);
                    for (const i of m.items) if (picked === m.items.length) next.delete(i.key); else next.add(i.key);
                    onChange(next);
                  }} />
                  <span className="box"><CheckIcon size={14} /></span>{text}<Money cents={m.cents} />
                </label>
              </li>
            );
          })}
        </ul>
      </div>
    </>
  );
}

/** Lo que la familia ya pagó por adelantado y todavía no llegó. Sin nada adelantado no ocupa lugar. */
export function Advanced({ advances }: { advances: readonly (Advance | PublicAdvance)[] }) {
  const rows = waiting(advances);
  if (rows.length === 0) return null;
  return (
    <section className="dues" aria-label="Cuotas adelantadas">
      <h2>Cuotas adelantadas</h2>
      <ul>
        {rows.map((a, i) => {
          const { month, fee } = advancedLabel(a);
          const review = 'status' in a && a.status !== 'PENDING';
          return <li key={i}><div className="due plain"><span>{month}<small>{!review && <Seal />} {[fee, review ? 'El club la está revisando' : a.priceFrozen && 'Si sube, no pagás la diferencia'].filter(Boolean).join('. ')}</small></span><Money cents={'heldCents' in a ? a.heldCents : a.amountCents} /></div></li>;
        })}
      </ul>
    </section>
  );
}
