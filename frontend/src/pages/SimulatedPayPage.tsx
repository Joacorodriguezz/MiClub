import { useSearchParams } from 'react-router-dom';
import { safeReturn } from '../features/auth/return';
import { ApiError, request } from '../shared/api/client';
import { Loaded, Money, Notice } from '../shared/components/ui';
import { useAction, useQuery } from '../shared/hooks/useQuery';

interface Checkout { providerName: string; organizationName: string; amountCents: number; status: null | 'PENDING' | 'APPROVED' | 'REJECTED'; expired: boolean }
type Result = 'approve' | 'pending' | 'reject';

/**
 * Sitio de pago SIMULADO del entorno local y de la demostración (`PAYMENTS_PROVIDER=fake`): hace de medio de cobro para
 * recorrer el flujo sin credenciales ni plata. Lo que se elige acá llega a la cuenta por el mismo camino que un pago real.
 */
export function SimulatedPayPage() {
  const [params] = useSearchParams();
  const connecting = params.get('conectar');
  return (
    <main className="narrow">
      <h1>Pago simulado</h1>
      <Notice kind="info">Esto es una simulación para probar MiClub: no se cobra nada.</Notice>
      {connecting ? (
        <>
          <p>El club va a cobrar con una cuenta de mentira.</p>
          <p><a className="button" href={`/mercado-pago/conectar?${new URLSearchParams({ code: 'simulado', state: connecting })}`}>Autorizar</a></p>
        </>
      ) : <Pay checkout={params.get('clave') ?? ''} back={backTo(params.get('volver'))} />}
    </main>
  );
}

/** Solo se vuelve a una pantalla de esta misma app. */
function backTo(raw: string | null): string {
  try {
    const url = new URL(raw ?? '', window.location.origin);
    if (url.origin === window.location.origin) return safeReturn(url.pathname + url.search) ?? '/socio';
  } catch { /* se queda con la pantalla del socio */ }
  return '/socio';
}

function Pay({ checkout, back }: { checkout: string; back: string }) {
  const path = `/public/simulated-checkouts/${encodeURIComponent(checkout)}`;
  const query = useQuery(checkout ? path : null, async (signal) => (await (await request(path, { signal })).json()) as Checkout);
  const { run, busy, error } = useAction();
  // Como un medio real, avisa en la dirección cómo terminó. La app no se queda con eso: le pregunta a la API.
  const ending = (status: string) => `${back}${back.includes('?') ? '&' : '?'}status=${status}`;
  const choose = (result: Result) => void run(async () => {
    const response = await request(path, { method: 'POST', body: { result } }).catch((e: unknown) => {
      // Pudo vencer o aprobarse en otra pestaña: se vuelve a mirar cómo está.
      if (e instanceof ApiError && e.status === 409) query.reload();
      throw e;
    });
    const { status } = (await response.json()) as { status: string };
    window.location.assign(ending(status.toLowerCase()));
  });
  if (!checkout) return <Notice>A este link de pago le falta una parte. Volvé a la app y empezá de nuevo.</Notice>;
  return (
    <Loaded query={query}>
      {(c) => (
        <>
          <p>{c.organizationName}</p>
          <p><Money cents={c.amountCents} big /></p>
          {c.status === 'APPROVED' ? <p>Este pago ya se aprobó.</p>
            : c.expired ? <><p>Este link de pago venció. No se cobró nada.</p><p><a className="button wide" href={ending('null')}>Empezar el pago de nuevo</a></p></> : (
              <div className="pay-result">
                <button type="button" className="wide" disabled={busy} onClick={() => choose('approve')}>Aprobar el pago</button>
                <button type="button" className="secondary wide" disabled={busy} onClick={() => choose('pending')}>Dejarlo pendiente</button>
                <button type="button" className="secondary wide" disabled={busy} onClick={() => choose('reject')}>Rechazarlo</button>
              </div>
            )}
          {!c.expired && <Notice>{error}</Notice>}
          {(!c.expired || c.status === 'APPROVED') && <p><a className="tap" href={c.status === 'APPROVED' ? ending('approved') : ending('null')}>{c.status === 'APPROVED' ? 'Volver al club' : 'Volver sin pagar'}</a></p>}
        </>
      )}
    </Loaded>
  );
}
