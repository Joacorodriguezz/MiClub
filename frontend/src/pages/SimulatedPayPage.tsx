import { useSearchParams } from 'react-router-dom';
import { Money, Notice } from '../shared/components/ui';
import { safeReturn } from '../features/auth/return';

/**
 * Cobro SIMULADO del entorno local (`PAYMENTS_PROVIDER=fake`). Reemplaza al sitio de
 * Mercado Pago para poder recorrer el flujo sin credenciales. No registra ningún pago.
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
  return (
    <main className="narrow">
      <h1>Pago simulado</h1>
      <Notice kind="info">Esto es un simulador del entorno de pruebas: no es Mercado Pago y no se cobra nada.</Notice>
      {Number.isFinite(amount) && amount > 0 && <p>Habrías pagado <Money cents={amount} strong />.</p>}
      <p className="muted">En producción, acá estaría el sitio de Mercado Pago. El pago no se acredita en el club.</p>
      <p><a className="button" href={back}>Volver a mis cuotas</a></p>
    </main>
  );
}
