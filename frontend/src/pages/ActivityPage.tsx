import { Activity } from '../features/activity/ActivityList';
import { PageHeader } from '../shared/components/layout';

export function ActivityPage() {
  return (
    <>
      <PageHeader title="Actividad" back={{ to: '/club', label: 'El club' }}><p>Qué se hizo en el club, quién y cuándo. Nada se borra.</p></PageHeader>
      <Activity />
    </>
  );
}
