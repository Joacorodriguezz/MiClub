import { Confirm } from '../../shared/components/Dialog';
import { Notice } from '../../shared/components/ui';
import { useAction } from '../../shared/hooks/useQuery';
import { useClub } from '../auth/AuthContext';
import { useAccess } from '../permissions/AccessContext';

export function EndScholarship({ id, name, saved }: { id: string; name: string; saved: (text: string) => void }) {
  const { api } = useClub();
  const { can } = useAccess();
  const { run, busy, error } = useAction();
  if (!can('discounts.manage')) return null;
  return (
    <div>
      <Confirm label="Terminar beca" title={`Terminar la beca de ${name}`} question="Desde la próxima emisión paga la cuota completa. Las cuotas ya emitidas no cambian." disabled={busy}
        onConfirm={() => void run(async () => { await api(`/scholarships/${id}/revoke`, { method: 'POST', body: {} }); saved(`Terminó la beca de ${name}.`); })} />
      <Notice>{error}</Notice>
    </div>
  );
}
