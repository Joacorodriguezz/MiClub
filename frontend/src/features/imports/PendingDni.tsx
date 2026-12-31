import { useState } from 'react';
import { ApiError } from '../../shared/api/client';
import { Notice, Section, Table } from '../../shared/components/ui';
import { useAction } from '../../shared/hooks/useQuery';
import type { ImportBatch } from '../../shared/types/api';
import { useClub } from '../auth/AuthContext';

type Row = NonNullable<ImportBatch['preview']>['pending'][number];
const PAGE = 50;

/**
 * Los socios que no entran por el DNI, con la corrección en la misma fila. Si otra persona cambió la importación no se
 * reenvía nada solo: la fila puede ser de otro socio. Lo escrito queda a la vista.
 */
export function PendingDni({ batchId, version, plan, rows, busy: otherBusy, apply, refresh }: {
  batchId: string; version: string; /** Cómo se leyó la planilla: si cambia, cada fila puede ser otra persona. */ plan: string; rows: Row[]; busy: boolean; apply: (batch: ImportBatch) => void; refresh: () => Promise<void>;
}) {
  const { api } = useClub();
  const { run, busy, error, setError } = useAction();
  const [fixed, setFixed] = useState<{ row: number; name: string } | null>(null);
  const [typed, setTyped] = useState<Readonly<Record<number, { name: string; dni: string }>>>({});
  const [seen, setSeen] = useState(plan);
  if (seen !== plan) {
    setSeen(plan);
    setTyped({});
    setFixed(null);
  }
  const [conflict, setConflict] = useState('');
  const [visible, setVisible] = useState(PAGE);

  const written = Object.entries(typed).filter(([, t]) => t.dni.trim()).map(([row, t]) => `${t.dni.trim()} para ${t.name} (fila ${Number(row) + 1})`).join(', ');

  const send = (row: number, name: string, dni: string) => void run(async () => {
    setConflict('');
    setFixed(null);
    try {
      const next = await api<ImportBatch>(`/imports/${batchId}/rows/${row}/dni`, { method: 'PUT', body: { dni, version } });
      apply(next);
      const still = next.preview?.pending.find((p) => p.row === row);
      if (still && dni) setError(`${name}: ${still.reason}.`);
      else if (dni) setFixed({ row, name });
      if (!still) setTyped((all) => Object.fromEntries(Object.entries(all).filter(([k]) => Number(k) !== row)));
    } catch (e) {
      if (!(e instanceof ApiError) || e.status !== 409) throw e;
      await refresh();
      setConflict(`Otra persona cambió esta importación. Revisá la fila y corregila de nuevo.${written ? ` Habías escrito ${written}.` : ''}`);
    }
  });

  if (rows.length === 0 && !fixed && !conflict && !error) return null;
  return (
    <Section title={rows.length > 0 ? `Quedan afuera por el DNI: ${rows.length}` : 'Todos tienen su DNI'}>
      {rows.length > 0 && <p>Corregilos acá para que entren. Los que dejes así no se importan.</p>}
      <div role="status">{fixed && <p>{fixed.name} ya entra. <button type="button" className="link" disabled={busy || otherBusy} onClick={() => send(fixed.row, fixed.name, '')}>Deshacer</button></p>}</div>
      {conflict && <Notice kind="info">{conflict}</Notice>}
      <Notice>{error}</Notice>
      {rows.length > 0 && (
        <Table stack caption="Socios que quedan afuera por el DNI" head={['Socio', 'Fila', 'Qué pasa', 'DNI correcto']}>
          {rows.slice(0, visible).map((p) => {
            const name = `${p.firstName} ${p.lastName}`.trim();
            return (
              <tr key={p.row}>
                <th scope="row" className="name">{[p.lastName, p.firstName].filter(Boolean).join(', ')}</th>
                <td className="side"><span className="unit">Fila </span>{p.row + 1}</td>
                <td className="under full">{p.reason}{p.rawDni && `. En la planilla dice ${p.rawDni}`}</td>
                <td className="full">
                  <form className="dni-fix" onSubmit={(event) => { event.preventDefault(); send(p.row, name, (typed[p.row]?.dni ?? '').trim()); }}>
                    <input aria-label={`DNI de ${name}`} required inputMode="numeric" autoComplete="off" maxLength={15} value={typed[p.row]?.dni ?? ''} onChange={(e) => setTyped({ ...typed, [p.row]: { name, dni: e.target.value } })} />
                    <button className="secondary" disabled={busy || otherBusy}>Guardar<span className="sr"> el DNI de {name}</span></button>
                  </form>
                </td>
              </tr>
            );
          })}
        </Table>
      )}
      {rows.length > visible && <p><button type="button" className="secondary" onClick={() => setVisible(visible + PAGE)}>Ver más</button> Se ven {visible} de {rows.length}.</p>}
    </Section>
  );
}
