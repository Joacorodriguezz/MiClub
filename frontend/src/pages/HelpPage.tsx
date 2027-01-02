import { Link, useParams } from 'react-router-dom';
import { useTwoFactor } from '../features/auth/useTwoFactor';
import { GUIDES, TWO_FACTOR_GUIDE, type Guide } from '../features/help/guides';
import { useAccess } from '../features/permissions/AccessContext';
import { Empty, PageHeader, SETTINGS } from '../shared/components/layout';

const HELP = { to: '/club/ayuda', label: 'Ayuda' };

/** Las guías de lo que la persona puede hacer, y la de su propia cuenta. */
function useGuides(): Guide[] {
  const { role, can, transfersEnabled, pendingTransfers } = useAccess();
  const { offered } = useTwoFactor();
  return [...GUIDES.filter((g) => (g.permission === 'owner' ? role === 'OWNER' : can(g.permission!)) && (g.slug !== 'transferencias' || transfersEnabled || pendingTransfers > 0)), ...(offered ? [TWO_FACTOR_GUIDE] : [])];
}

/** Cómo se hace lo de todos los días. Cada persona ve las guías de lo que puede hacer. */
export function HelpPage() {
  const guides = useGuides();
  return (
    <>
      <PageHeader title="Ayuda" back={SETTINGS} />
      {guides.length === 0 ? <Empty title="Todavía no hay guías para vos">Aparecen según lo que podés hacer en el club. Los permisos los asigna el dueño.</Empty> : (
        <ul className="places rows sheet">
          {guides.map((g) => <li key={g.slug}><Link to={`/club/ayuda/${g.slug}`}><span><b>{g.title}</b><small>{g.detail}</small></span></Link></li>)}
        </ul>
      )}
    </>
  );
}

export function GuidePage() {
  const { slug } = useParams();
  const mine = useGuides();
  const guide = [...GUIDES, TWO_FACTOR_GUIDE].find((g) => g.slug === slug);
  if (!guide) return <><PageHeader title="Ayuda" back={HELP} /><Empty title="Esta guía no existe" actions={<Link className="button" to={HELP.to}>Ver las guías</Link>} /></>;
  return (
    <>
      <PageHeader title={guide.title} back={HELP}><p>{guide.detail}.</p></PageHeader>
      <GuideBody guide={guide} />
      {mine.includes(guide) && <p><Link className="button" to={guide.action.to}>{guide.action.label}</Link></p>}
    </>
  );
}

export function GuideBody({ guide }: { guide: Pick<Guide, 'steps' | 'notes'> }) {
  return (
    <div className="guide">
      <ol>{guide.steps.map((step, i) => <li key={i}>{step}</li>)}</ol>
      {guide.notes.map((n) => <section key={n.title}><h2>{n.title}</h2>{typeof n.text === 'string' ? <p>{n.text}</p> : n.text}</section>)}
    </div>
  );
}
