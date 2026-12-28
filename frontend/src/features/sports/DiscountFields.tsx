import { useState } from 'react';
import { Field } from '../../shared/components/ui';
import { pesos } from '../../shared/utils/format';
import { percentText, type DiscountValue } from './sports';

/** Cuánto se descuenta: porcentaje o importe fijo. Lo lee `readDiscount` con los campos `type` y `value`. */
export function DiscountFields({ value, full }: { value?: DiscountValue | null; full?: boolean }) {
  const [type, setType] = useState<DiscountValue['valueType']>(value?.valueType ?? 'PERCENT');
  const written = !value || value.valueType !== type ? (full && type === 'PERCENT' ? '100' : '') : type === 'PERCENT' ? percentText(value.percentBp ?? 0) : pesos(value.fixedCents ?? 0).slice(2);
  return (
    <>
      <fieldset>
        <legend>Cómo se descuenta</legend>
        <div className="segments">
          <label><input type="radio" name="type" value="PERCENT" checked={type === 'PERCENT'} onChange={() => setType('PERCENT')} />Porcentaje</label>
          <label><input type="radio" name="type" value="FIXED" checked={type === 'FIXED'} onChange={() => setType('FIXED')} />Importe fijo</label>
        </div>
      </fieldset>
      <Field key={type} label={type === 'PERCENT' ? 'Porcentaje que se descuenta' : 'Pesos que se descuentan por mes'} hint={full && type === 'PERCENT' ? 'Con 100 no paga nada.' : undefined}>
        <input name="value" className="amount" required inputMode="decimal" autoComplete="off" defaultValue={written} />
      </Field>
    </>
  );
}
