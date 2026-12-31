import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useClub, useClubQuery } from '../features/auth/AuthContext';
import { PendingDni } from '../features/imports/PendingDni';
import '../features/imports/imports.css';
import { ApiError } from '../shared/api/client';
import { CheckIcon } from '../shared/components/icons';
import { PageHeader, SETTINGS } from '../shared/components/layout';
import { Field, Loaded, Loading, Notice, Section, Table } from '../shared/components/ui';
import { useAction } from '../shared/hooks/useQuery';
import type { ImportBatch, ImportPlan } from '../shared/types/api';
import { day, plural } from '../shared/utils/format';

const FIELDS: Record<string, string> = {
  ignore: 'No importar', fullName: 'Apellido y nombre', lastName: 'Apellido', firstName: 'Nombre', dni: 'DNI', category: 'Tipo de socio',
  phone: 'Teléfono', email: 'Email', birthDate: 'Nacimiento', joinedOn: 'Fecha de ingreso', status: 'Estado', familyGroup: 'Con quién comparte cuenta',
};

export function ImportPage() {
  const { id } = useParams();
  return id ? <Review id={id} /> : <Upload />;
}

function Upload() {
  const { api } = useClub();
  const navigate = useNavigate();
  const [file, setFile] = useState<File | null>(null);
  const [over, setOver] = useState(false);
  const { run, busy, error } = useAction();
  return (
    <>
      <PageHeader title="Importar el padrón" back={SETTINGS}>
        <p>Subí la planilla como la tenés, sin acomodarla. Antes de guardar vas a ver qué entendimos y qué quedó afuera.</p>
      </PageHeader>
      <form className="sheet form" onSubmit={(event) => {
        event.preventDefault();
        if (!file) return;
        void run(async () => {
          const { id } = await api<{ id: string }>('/imports', {
            method: 'POST', body: file, headers: { 'X-File-Name': encodeURIComponent(file.name) },
          });
          navigate(`/importar/${id}`);
        });
      }}>
        {/* El campo ocupa todo el recuadro: soltar un archivo encima funciona sin código extra. */}
        <label className={`drop${file ? ' full' : ''}${over ? ' over' : ''}`} onDragEnter={() => setOver(true)} onDragLeave={() => setOver(false)} onDrop={() => setOver(false)}>
          <strong>{file ? file.name : 'Elegí la planilla o arrastrala acá'}</strong>
          <small>{file ? 'Tocá para cambiarla' : 'Excel (.xlsx) o CSV, hasta 2 MB'}</small>
          <input type="file" required accept=".xlsx,.csv,.txt" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
        </label>
        <Notice>{error}</Notice>
        <button disabled={busy || !file}>{busy ? 'Subiendo…' : 'Leer planilla'}</button>
        <small>Si la lectura con IA está activa, le mandamos una muestra de la planilla: van los nombres, con los DNI, teléfonos y emails ocultos.</small>
      </form>
    </>
  );
}

function Review({ id }: { id: string }) {
  const { api } = useClub();
  const query = useClubQuery<ImportBatch>(`/imports/${id}`);
  // Cada cambio devuelve la importación entera: se sigue desde ahí, sin esperar otra consulta.
  const [latest, setLatest] = useState<ImportBatch | null>(null);
  const refresh = async () => setLatest(await api<ImportBatch>(`/imports/${id}`));
  const status = (latest ?? query.data)?.status;
  const analyzing = status === 'ANALYZING';
  const confirmed = status === 'CONFIRMED';
  const { reload } = query;
  useEffect(() => {
    if (!analyzing) return;
    const timer = setInterval(reload, 2000);
    return () => clearInterval(timer);
  }, [analyzing, reload]);
  return (
    <>
      <PageHeader title={confirmed ? 'Padrón importado' : 'Revisar la planilla'} back={{ to: '/importar', label: 'Subir otra planilla' }}>
        {!confirmed && <p>Todavía no se guardó nada. Mirá que esté bien y confirmá al final.</p>}
      </PageHeader>
      <Loaded query={query}>
        {(loaded) => {
          const batch = latest ?? loaded;
          return batch.status === 'CONFIRMED' ? <Report batch={batch} /> : (
          <>
            {analyzing && <><Notice kind="info">Estamos leyendo «{batch.fileName}». Puede tardar un minuto; si preferís, ya podés acomodar las columnas a mano.</Notice><Loading label="Leyendo la planilla…" /></>}
            {batch.notice && <Notice kind="info">{batch.notice}</Notice>}
            {!analyzing && !batch.problem && batch.preview && <Findings preview={batch.preview} />}
            <PlanEditor key={`${batch.planSource}:${batch.status}:${JSON.stringify(batch.plan)}`} batch={batch} apply={setLatest} />
            {batch.problem ? <Notice>{batch.problem}</Notice> : !analyzing && batch.preview && <Preview batch={batch} preview={batch.preview} apply={setLatest} refresh={refresh} />}
          </>
          );
        }}
      </Loaded>
    </>
  );
}

function Findings({ preview }: { preview: NonNullable<ImportBatch['preview']> }) {
  return (
    <dl className="sum">
      <div><dt>Socios encontrados</dt><dd>{preview.people.length}</dd></div>
      <div><dt>Con avisos para mirar</dt><dd>{preview.people.filter((p) => p.warnings.length > 0).length}</dd></div>
      {preview.pending.length > 0 && <div><dt>Quedan afuera por el DNI</dt><dd>{preview.pending.length}</dd></div>}
      <div><dt>Filas que no son socios</dt><dd>{preview.discarded.length}</dd></div>
    </dl>
  );
}

function PlanEditor({ batch, apply }: { batch: ImportBatch; apply: (batch: ImportBatch) => void }) {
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
    <details className="sheet" open={Boolean(batch.problem) || batch.planSource === 'rules' || doubtful}>
      <summary>Cómo leímos las columnas {batch.planSource === 'ai' && '(con IA)'}</summary>
      <p>Al lado de cada columna de tu planilla está el dato que tomamos. Cambialo si no corresponde.</p>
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
      <Table stack caption="Columnas de la planilla" head={['Columna de tu planilla', 'Ejemplos', 'Qué es']}>
        {Array.from({ length: width }, (_, i) => {
          const title = (plan.headerRow >= 0 && sheet.head[plan.headerRow]?.[i]?.trim()) || `Columna ${i + 1}`;
          const samples = sheet.head.slice(plan.headerRow + 1).map((row) => row[i]?.trim()).filter(Boolean).slice(0, 3);
          return (
            <tr key={i}>
              <th scope="row" className="name full">{title}{plan.columns.some((c) => c.index === i && c.field !== 'ignore' && c.confidence !== 'high') && <> <span className="tag wait">Revisar</span></>}</th>
              <td className="under full">{samples.length > 0 ? samples.join(', ') : 'Vacía'}</td>
              <td className="pick-field"><select aria-label={`Qué es «${title}»`} value={fieldOf(i)} onChange={(e) => setField(i, e.target.value)}>
                {Object.entries(FIELDS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
              </select></td>
            </tr>
          );
        })}
      </Table>
      <Notice>{error}</Notice>
      <button type="button" disabled={busy || (!changed && batch.status === 'READY')} onClick={() => void run(async () => {
        apply(await api<ImportBatch>(`/imports/${batch.id}/plan`, { method: 'PUT', body: plan }));
      })}>Aplicar cambios</button>
    </details>
  );
}

function Preview({ batch, preview, apply, refresh }: {
  batch: ImportBatch; preview: NonNullable<ImportBatch['preview']>; apply: (batch: ImportBatch) => void; refresh: () => Promise<void>;
}) {
  const { api } = useClub();
  const [excluded, setExcluded] = useState<ReadonlySet<number>>(new Set());
  // Filas de los grupos que van a compartir la cuenta. No el número de grupo: corregir un DNI puede cambiarlo.
  const [joined, setJoined] = useState<ReadonlySet<number>>(new Set());
  // Con otra hoja u otras columnas, una fila ya es de otra persona: lo destildado no vale.
  const plan = JSON.stringify(batch.plan);
  const [seen, setSeen] = useState(plan);
  if (seen !== plan) {
    setSeen(plan);
    setExcluded(new Set());
    setJoined(new Set());
  }
  const [onlyWarnings, setOnlyWarnings] = useState(false);
  const [visible, setVisible] = useState(50);
  const { run, busy, error } = useAction();
  const toggle = (set: ReadonlySet<number>, value: number) => {
    const next = new Set(set);
    if (!next.delete(value)) next.add(value);
    return next;
  };
  const included = preview.people.filter((p) => !excluded.has(p.row));
  const groups = preview.groups.map((g, index) => ({ ...g, index })).filter((g) => g.rows.length > 1);
  const together = groups.filter((g) => g.rows.some((r) => joined.has(r)));
  const allTogether = together.length === groups.length;
  const byRow = new Map(preview.people.map((p) => [p.row, p]));
  const shown = preview.people.filter((p) => !onlyWarnings || p.warnings.length > 0);
  const warnings = preview.people.filter((p) => p.warnings.length > 0).length;
  return (
    <>
      <PendingDni batchId={batch.id} version={preview.version} plan={plan} rows={preview.pending} busy={busy} apply={apply} refresh={refresh} />
      {preview.categories.length > 0
        ? <p>Por tipo de socio: {preview.categories.map((c) => `${c.name} (${c.count})`).join(', ')}.</p>
        : <p>Todavía no hay socios para cargar{preview.pending.length === 0 && preview.discarded.length > 0 && '. Abajo está el motivo de cada fila'}.</p>}
      {preview.discarded.length > 0 && (
        <Section title="Filas descartadas">
          <Discarded rows={preview.discarded.map((d) => ({ ...d, row: d.row + 1 }))} />
        </Section>
      )}
      {preview.people.length > 0 && (
        <>
          <Section title="Socios" actions={warnings > 0 && (
            <label className="choice"><input type="checkbox" checked={onlyWarnings} onChange={(e) => setOnlyWarnings(e.target.checked)} /><span>Solo con avisos</span></label>
          )}>
            <Table stack pick caption="Socios de la planilla" head={['', 'Socio', 'DNI', 'Nacimiento', 'Tipo de socio', 'Para mirar']}>
              {shown.slice(0, visible).map((p) => (
                <tr key={p.row} className={excluded.has(p.row) ? 'left-out' : undefined}>
                  <Pick label={`Importar a ${p.firstName} ${p.lastName}`} checked={!excluded.has(p.row)} toggle={() => setExcluded(toggle(excluded, p.row))} />
                  <th scope="row" className="name">{p.lastName}, {p.firstName}</th>
                  <td className="under"><span className="unit">DNI </span>{p.dni}</td>
                  <td className="off-phone">{p.birthDate && day(p.birthDate)}</td>
                  <td className="side">{p.category}</td>
                  <td className="under"><b>{p.warnings.join('. ')}</b></td>
                </tr>
              ))}
            </Table>
            {shown.length > visible && <p><button type="button" className="secondary" onClick={() => setVisible(visible + 100)}>Ver más</button> Se ven {visible} de {shown.length}. Se importan todos los tildados.</p>}
          </Section>
          {groups.length > 0 && (
            <details className="sheet">
              <summary>Compartir cuenta (opcional)</summary>
              <p>Cada socio entra con su cuenta. Si estos pagan juntos, marcalos: van a tener una sola cuenta, un solo aviso y un solo link para pagar.</p>
              <Table stack pick caption="Quiénes pueden compartir cuenta" head={['', 'Apellido', 'Quiénes', 'Por qué']}>
                {groups.map((g) => (
                  <tr key={g.index}>
                    <Pick label={`Juntar a ${g.rows.map((r) => byRow.get(r)?.firstName).join(', ')}`} checked={together.includes(g)} toggle={() => {
                      const next = new Set(joined);
                      for (const r of g.rows) if (together.includes(g)) next.delete(r); else next.add(r);
                      setJoined(next);
                    }} />
                    <th scope="row" className="name">{byRow.get(g.rows[0]!)?.lastName}</th>
                    <td className="under">{g.rows.map((r) => byRow.get(r)?.firstName).join(', ')}</td>
                    <td className="under">{g.reason}</td>
                  </tr>
                ))}
              </Table>
              {groups.length > 1 && <button type="button" className="secondary" onClick={() => setJoined(new Set(allTogether ? [] : groups.flatMap((g) => g.rows)))}>{allTogether ? 'No juntar a nadie' : `Juntar los ${groups.length} grupos`}</button>}
            </details>
          )}
          <div className="confirm-bar">
            <div className="line">
              <p><strong>{plural(included.length, 'socio', 'socios')}</strong>{excluded.size > 0 && `, sacaste ${excluded.size}`}{together.length > 0 && `, ${plural(together.length, 'cuenta compartida', 'cuentas compartidas')}`}{preview.pending.length > 0 && `. ${plural(preview.pending.length, 'queda afuera', 'quedan afuera')} por el DNI`}</p>
              <div className="row">
                <button type="button" disabled={busy || included.length === 0} onClick={() => void run(async () => {
                  const rows = new Set(preview.people.map((p) => p.row));
                  try {
                    await api(`/imports/${batch.id}/confirm`, {
                      method: 'POST', body: {
                        excludedRows: [...excluded].filter((r) => rows.has(r)), joinGroups: together.map((g) => g.index), expectedPeople: included.length, version: preview.version,
                      },
                    });
                  } catch (e) {
                    // El aviso queda, pero sobre lo que hay ahora.
                    if (e instanceof ApiError && e.status === 409) await refresh();
                    throw e;
                  }
                  await refresh();
                })}>{busy ? 'Importando…' : `Importar ${plural(included.length, 'socio', 'socios')}`}</button>
              </div>
            </div>
            <Notice>{error}</Notice>
          </div>
        </>
      )}
    </>
  );
}

/** Casilla de una fila: la acción está escrita para quien no la ve. */
function Pick({ label, checked, toggle }: { label: string; checked: boolean; toggle: () => void }) {
  return (
    <td className="ck"><label className="check">
      <input type="checkbox" checked={checked} onChange={toggle} /><span className="box"><CheckIcon size={14} /></span><span className="sr">{label}</span>
    </label></td>
  );
}

function Report({ batch }: { batch: ImportBatch }) {
  const r = batch.report;
  if (!r) return null;
  return (
    <>
      <Notice kind="ok">Se importaron {plural(r.people, 'socio', 'socios')}{r.accounts < r.people && `, en ${plural(r.accounts, 'cuenta', 'cuentas')}`}.</Notice>
      {r.pendingCount > 0 && (
        <Section title={`Quedaron afuera por el DNI: ${r.pendingCount}`}>
          <p>Cargalos a mano en <Link to="/socios">Socios</Link> con su DNI, o corregí la planilla y volvé a subirla: los que ya entraron no se repiten.</p>
          <Discarded caption="Socios que no entraron por el DNI" rows={r.pending} />
        </Section>
      )}
      <section className="sheet">
        <h2>Qué sigue</h2>
        {r.newCategories.length > 0 ? (
          <>
            <p>Se crearon los tipos de socio {r.newCategories.join(', ')}. Poneles precio para poder emitir la cuota.</p>
            <div className="row"><Link className="button" to="/categorias">Cargar precios</Link><Link className="button secondary" to="/socios">Ver socios</Link></div>
          </>
        ) : (
          <>
            <p>El padrón ya está cargado. Podés revisarlo o emitir la cuota del mes.</p>
            <div className="row"><Link className="button" to="/cuotas">Emitir cuota</Link><Link className="button secondary" to="/socios">Ver socios</Link></div>
          </>
        )}
      </section>
      {r.discarded.length > 0 && (
        <Section title={`Filas que no entraron: ${r.discarded.length}`}>
          <Discarded rows={r.discarded} />
        </Section>
      )}
    </>
  );
}

function Discarded({ rows, caption = 'Filas que quedan afuera' }: { rows: { row: number; reason: string; content?: string }[]; caption?: string }) {
  const said = rows.some((d) => d.content);
  const [visible, setVisible] = useState(20);
  return (
    <>
      <Table stack caption={caption} head={said ? ['Fila', 'Por qué', 'Qué decía'] : ['Fila', 'Por qué']}>
        {rows.slice(0, visible).map((d) => (
          <tr key={d.row}>
            <th scope="row" className="name nowrap full">Fila {d.row}</th>
            <td className="under full">{d.reason}</td>
            {said && <td className="under full">{d.content}</td>}
          </tr>
        ))}
      </Table>
      {rows.length > visible && <p><button type="button" className="secondary" onClick={() => setVisible(visible + 100)}>Ver más</button></p>}
    </>
  );
}
