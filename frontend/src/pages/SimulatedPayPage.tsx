import { useSearchParams } from 'react-router-dom';
import { Money, Notice } from '../shared/components/ui';
import { safeReturn } from '../features/auth/return';
import { PROVIDER } from '../shared/utils/provider';

/**
 * Cobro SIMULADO del entorno local (`PAYMENTS_PROVIDER=fake`). Reemplaza al sitio del
 * medio de cobro para poder recorrer el flujo sin credenciales. No registra ningún pago.
 */
export function SimulatedPayPage() {
  const [params] = useSearchParams();
  const amount = Number(params.get('monto') ?? 0);
  // Solo se vuelve a una pantalla de esta misma app.
  let back = '/socio';
  try {
    const url = new URL(params.get('volver') ?? '', window.location.origin);
    if (url.origin === window.location.origin) back = safeReturn(url.pathname + url.search) ?? back;
  } catch { /* se queda con la pantalla del socio */ }
  const ending = (status: string) => `${back}${back.includes('?') ? '&' : '?'}status=${status}`;
  return (
    <main className="narrow">
      <h1>Pago simulado</h1>
      <Notice kind="info">Esto es un simulador del entorno de pruebas: no es {PROVIDER} y no se cobra nada.</Notice>
      {Number.isFinite(amount) && amount > 0 && <p>Habrías pagado <Money cents={amount} strong />.</p>}
      <p className="muted">En producción, acá estaría el sitio de {PROVIDER}. El pago no se acredita en el club.</p>
      <p><a className="button" href={back}>Volver a mis cuotas</a></p>
      <p>Para probar los otros finales: <a href={ending('rejected')}>volver con el pago rechazado</a> o <a href={ending('pending')}>volver con el pago pendiente</a>.</p>
    </main>
  );
}
