import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useClub, useClubQuery } from '../features/auth/AuthContext';
import { Field, Loaded, Notice, Section, Table } from '../shared/components/ui';
import { useAction } from '../shared/hooks/useQuery';
import type { ImportBatch, ImportPlan } from '../shared/types/api';
import { day } from '../shared/utils/format';

const FIELDS: Record<string, string> = {
  ignore: 'No importar', fullName: 'Apellido y nombre', lastName: 'Apellido', firstName: 'Nombre', dni: 'DNI', category: 'Categoría',
  phone: 'Teléfono', email: 'Email', birthDate: 'Nacimiento', joinedOn: 'Fecha de ingreso', status: 'Estado', familyGroup: 'Grupo familiar',
};

export function ImportPage() {
  const { id } = useParams();
  return id ? <Review id={id} /> : <Upload />;
}

function Upload() {
  const { api } = useClub();
  const navigate = useNavigate();
  const [file, setFile] = useState<File | null>(null);
  const { run, busy, error } = useAction();
  return (
    <>
      <p><Link to="/cuentas">← Socios</Link></p>
      <h1>Importar el padrón</h1>
      <p className="muted">Subí la planilla como la tenés, sin acomodarla. Antes de guardar vas a ver qué entendimos y qué quedó afuera.</p>
      <form className="card form" onSubmit={(event) => {
        event.preventDefault();
        if (!file) return;
        void run(async () => {
          const { id } = await api<{ id: string }>('/imports', {
            method: 'POST', body: file, headers: { 'X-File-Name': encodeURIComponent(file.name) },
          });
          navigate(`/importar/${id}`);
        });
      }}>
        <Field label="Planilla" hint="Excel (.xlsx) o CSV, hasta 2 MB.">
          <input type="file" required accept=".xlsx,.csv,.txt" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
        </Field>
        <p className="muted">Si la lectura con IA está activa, le mandamos una muestra de la planilla: van los nombres, con los DNI, teléfonos y emails ocultos.</p>
        <Notice>{error}</Notice>
        <button disabled={busy || !file}>{busy ? 'Subiendo…' : 'Leer planilla'}</button>
      </form>
    </>
  );
}

function Review({ id }: { id: string }) {
  const query = useClubQuery<ImportBatch>(`/imports/${id}`);
  const analyzing = query.data?.status === 'ANALYZING';
  const { reload } = query;
  useEffect(() => {
    if (!analyzing) return;
    const timer = setInterval(reload, 2000);
    return () => clearInterval(timer);
  }, [analyzing, reload]);
  return (
    <>
      <p><Link to="/importar">← Subir otra planilla</Link></p>
      <h1>Revisar importación</h1>
      <Loaded query={query}>
        {(batch) => batch.status === 'CONFIRMED' ? <Report batch={batch} /> : (
          <>
            {analyzing && <Notice kind="info">Estamos interpretando «{batch.fileName}». Puede tardar un minuto; si preferís, ya podés acomodar las columnas a mano.</Notice>}
            {batch.notice && <Notice kind="info">{batch.notice}</Notice>}
            <PlanEditor key={`${batch.planSource}:${batch.status}`} batch={batch} saved={reload} />
            {batch.problem ? <Notice>{batch.problem}</Notice> : !analyzing && batch.preview && <Preview batch={batch} preview={batch.preview} saved={reload} />}
          </>
        )}
      </Loaded>
    </>
  );
}

function PlanEditor({ batch, saved }: { batch: ImportBatch; saved: () => void }) {
  const { api } = useClub();
  const [plan, setPlan] = useState<ImportPlan>(batch.plan);
  const { run, busy, error } = useAction();
  const sheet = batch.sheets[plan.sheet] ?? batch.sheets[0]!;
  const width = Math.max(...sheet.head.map((r) => r.length), 1);
  const fieldOf = (index: number) => plan.columns.find((c) => c.index === index)?.field ?? 'ignore';
  const setField = (index: number, field: string) => setPlan({
    ...plan,
    // Un dato sale de una sola columna: elegirlo acá lo saca de donde estaba.
    columns: Array.from({ length: width }, (_, i) => {
      const current = plan.columns.find((c) => c.index === i) ?? { index: i, field: 'ignore', confidence: 'low' as const };
      if (i === index) return { ...current, field, confidence: 'high' as const };
      return field !== 'ignore' && current.field === field ? { ...current, field: 'ignore' } : current;
    }),
  });
  const doubtful = plan.columns.some((c) => c.field !== 'ignore' && c.confidence !== 'high');
  const changed = JSON.stringify(plan) !== JSON.stringify(batch.plan);
  return (
    <details className="card" open={Boolean(batch.problem) || batch.planSource === 'rules' || doubtful}>
      <summary>Cómo leímos las columnas {batch.planSource === 'ai' && '(con IA)'}</summary>
      <div className="grid">
        {batch.sheets.length > 1 && (
          <Field label="Hoja">
            <select value={plan.sheet} onChange={(e) => setPlan({ ...plan, sheet: Number(e.target.value), headerRow: 0, columns: [], discardRows: [] })}>
              {batch.sheets.map((s, i) => <option key={i} value={i}>{s.name} ({s.rowCount} filas)</option>)}
            </select>
          </Field>
        )}
        <Field label="Fila de encabezados">
          <select value={plan.headerRow} onChange={(e) => setPlan({ ...plan, headerRow: Number(e.target.value) })}>
            <option value={-1}>No tiene</option>
            {Array.from({ length: Math.max(sheet.head.length, plan.headerRow + 1) }, (_, i) => <option key={i} value={i}>Fila {i + 1}</option>)}
          </select>
        </Field>
        {plan.columns.some((c) => c.field === 'fullName') && (
          <Field label="Orden del nombre">
            <select value={plan.nameOrder} onChange={(e) => setPlan({ ...plan, nameOrder: e.target.value as ImportPlan['nameOrder'] })}>
              <option value="LAST_FIRST">Apellido y nombre</option><option value="FIRST_LAST">Nombre y apellido</option>
            </select>
          </Field>
        )}
      </div>
      <div className="table" tabIndex={0} role="region" aria-label="Columnas de la planilla">
        <table>
          <thead><tr>{Array.from({ length: width }, (_, i) => (
            <th key={i} scope="col">
              <select aria-label={`Columna ${i + 1}`} value={fieldOf(i)} onChange={(e) => setField(i, e.target.value)}>
                {Object.entries(FIELDS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
              </select>
              {plan.columns.find((c) => c.index === i && c.field !== 'ignore' && c.confidence !== 'high') && <small>Revisar</small>}
            </th>
          ))}</tr></thead>
          <tbody>{sheet.head.map((row, i) => <tr key={i} className={i === plan.headerRow ? 'header-row' : undefined}>{Array.from({ length: width }, (_, c) => <td key={c}>{row[c]}</td>)}</tr>)}</tbody>
        </table>
      </div>
      <Notice>{error}</Notice>
      <button type="button" disabled={busy || (!changed && batch.status === 'READY')} onClick={() => void run(async () => {
        await api(`/imports/${batch.id}/plan`, { method: 'PUT', body: plan });
        saved();
      })}>Aplicar cambios</button>
    </details>
  );
}

function Preview({ batch, preview, saved }: { batch: ImportBatch; preview: NonNullable<ImportBatch['preview']>; saved: () => void }) {
  const { api } = useClub();
  const [excluded, setExcluded] = useState<ReadonlySet<number>>(new Set());
  const [split, setSplit] = useState<ReadonlySet<number>>(new Set());
  const [onlyWarnings, setOnlyWarnings] = useState(false);
  const { run, busy, error } = useAction();
  const toggle = (set: ReadonlySet<number>, value: number) => {
    const next = new Set(set);
    if (!next.delete(value)) next.add(value);
    return next;
  };
  const included = preview.people.filter((p) => !excluded.has(p.row));
  const families = preview.groups.map((g, index) => ({ ...g, index })).filter((g) => g.rows.length > 1);
  const byRow = new Map(preview.people.map((p) => [p.row, p]));
  const shown = preview.people.filter((p) => !onlyWarnings || p.warnings.length > 0);
  const warnings = preview.people.filter((p) => p.warnings.length > 0).length;
  return (
    <>
      <section className="card lead-stat">
        <h2>{included.length} socios para importar</h2>
        <p>{preview.categories.map((c) => `${c.name} (${c.count})`).join(', ')}</p>
        <p className="muted">Grupos familiares: {families.length}. Filas descartadas: {preview.discarded.length}. Socios con avisos: {warnings}.</p>
        <Notice>{error}</Notice>
        <div className="row">
          <button type="button" disabled={busy || included.length === 0} onClick={() => void run(async () => {
            await api(`/imports/${batch.id}/confirm`, {
              method: 'POST', body: { excludedRows: [...excluded], splitGroups: [...split], expectedPeople: included.length },
            });
            saved();
          })}>{busy ? 'Importando…' : `Importar ${included.length} socios`}</button>
          {error && <button type="button" className="secondary" onClick={saved}>Actualizar</button>}
        </div>
      </section>
      {families.length > 0 && (
        <Section title="Grupos familiares">
          <p className="muted">Cada grupo comparte una cuenta y recibe una sola cuota. Desmarcá los que no son familia.</p>
          <ul className="list">
            {families.map((g) => (
              <li key={g.index}>
                <label className="choice">
                  <input type="checkbox" checked={!split.has(g.index)} onChange={() => setSplit(toggle(split, g.index))} />
                  <span><strong>{g.name}</strong><small>{g.rows.map((r) => byRow.get(r)?.firstName).join(', ')} · {g.reason}</small></span>
                </label>
              </li>
            ))}
          </ul>
        </Section>
      )}
      {preview.discarded.length > 0 && (
        <Section title="Filas descartadas">
          <Table caption="Filas descartadas" head={['Fila', 'Motivo', 'Contenido']}>
            {preview.discarded.slice(0, 200).map((d) => <tr key={d.row}><td>{d.row + 1}</td><td>{d.reason}</td><td>{d.content}</td></tr>)}
          </Table>
        </Section>
      )}
      <Section title="Socios" actions={warnings > 0 && (
        <label className="choice"><input type="checkbox" checked={onlyWarnings} onChange={(e) => setOnlyWarnings(e.target.checked)} /><span>Solo con avisos</span></label>
      )}>
        <Table caption="Socios a importar" head={['Importar', 'Apellido y nombre', 'DNI', 'Categoría', 'Nacimiento', 'Avisos']}>
          {shown.slice(0, 500).map((p) => (
            <tr key={p.row} className={excluded.has(p.row) ? 'reversed' : undefined}>
              <td><input type="checkbox" aria-label={`Importar a ${p.lastName}, ${p.firstName}`} checked={!excluded.has(p.row)} onChange={() => setExcluded(toggle(excluded, p.row))} /></td>
              <th scope="row">{p.lastName}, {p.firstName}</th><td>{p.dni}</td><td>{p.category}</td>
              <td>{p.birthDate && day(p.birthDate)}</td><td>{p.warnings.join('. ')}</td>
            </tr>
          ))}
        </Table>
        {shown.length > 500 && <p className="muted">Se muestran los primeros 500 de {shown.length}. Se importan todos.</p>}
      </Section>
    </>
  );
}

function Report({ batch }: { batch: ImportBatch }) {
  const r = batch.report;
  if (!r) return null;
  return (
    <>
      <Notice kind="ok">Se importaron {r.people} socios en {r.accounts} cuentas.</Notice>
      {r.newCategories.length > 0 && <p>Se crearon las categorías {r.newCategories.join(', ')}. <Link to="/categorias">Poné sus precios</Link> para poder emitir.</p>}
      {r.discarded.length > 0 && (
        <Section title={`Filas que no entraron: ${r.discarded.length}`}>
          <Table caption="Filas descartadas" head={['Fila', 'Motivo']}>{r.discarded.slice(0, 500).map((d) => <tr key={d.row}><td>{d.row}</td><td>{d.reason}</td></tr>)}</Table>
        </Section>
      )}
    </>
  );
}
