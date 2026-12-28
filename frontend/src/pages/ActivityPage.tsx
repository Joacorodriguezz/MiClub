import { Activity } from '../features/activity/ActivityList';
import { PageHeader, SETTINGS } from '../shared/components/layout';

export function ActivityPage() {
  return (
    <>
      <PageHeader title="Actividad" back={SETTINGS}><p>Qué se hizo en el club, quién y cuándo. Nada se borra.</p></PageHeader>
      <Activity />
    </>
  );
}
