import { Link } from 'react-router-dom';
import { useMemberQuery } from '../features/auth/MemberContext';
import { useTwoFactor } from '../features/auth/useTwoFactor';
import { TWO_FACTOR_GUIDE } from '../features/help/guides';
import { OfflineWays } from '../features/payments/OfflineWays';
import { Back, useTitle } from '../shared/components/layout';
import { Loaded, Section } from '../shared/components/ui';
import type { PaymentOptions } from '../shared/types/api';
import { GuideBody } from './HelpPage';

/** Cómo pagar, para el socio. Con el medio de cobro y los datos para transferir de su club. */
export function MemberHelpPage() {
  useTitle('Cómo pagar');
  const query = useMemberQuery<PaymentOptions>('/me/payment-options');
  const { offered } = useTwoFactor();
  return (
    <div className="page">
      <Back to="/socio" label="Inicio" />
      <h1>Cómo pagar</h1>
      <Loaded query={query}>
        {({ paymentMethod, transfer }) => {
          const online = paymentMethod?.ready ? paymentMethod.name : null;
          return (
            <>
              {online && (
                <>
                  <GuideBody guide={{
                    steps: [
                      <>En <b>Inicio</b> ves cuánto debés. Tocá <b>Pagar</b>.</>,
                      <>Vienen elegidas todas las cuotas. Sacá las que no quieras pagar ahora.</>,
                      <>Tocá <b>Pagar con {online}</b> y completá el pago ahí.</>,
                      <>Cuando volvés, la app te dice si se acreditó y te muestra el recibo.</>,
                    ],
                    notes: [
                      { title: 'Si queda pendiente', text: 'No pagues de nuevo. Cuando se acredite, tu deuda baja sola.' },
                      { title: 'Si lo rechazan', text: 'No se cobró nada. Podés probar otra vez, con la misma tarjeta o con otra.' },
                    ],
                  }} />
                  <p><Link className="button" to="/socio/pagar">Ver qué debo</Link></p>
                </>
              )}
              <Section title={online ? 'Por fuera de la app' : 'En el club o por transferencia'}><OfflineWays transfer={transfer} /></Section>
              <Section title="Tus recibos"><p>Cada pago registrado tiene el suyo en <Link className="tap" to="/socio/recibos">Recibos</Link>, también los que hiciste en efectivo.</p></Section>
            </>
          );
        }}
      </Loaded>
      {offered && (
        <Section title={TWO_FACTOR_GUIDE.title}>
          <p>{TWO_FACTOR_GUIDE.detail}. Es opcional.</p>
          <details><summary>Cómo se activa</summary><GuideBody guide={TWO_FACTOR_GUIDE} /></details>
          <p><Link className="tap" to="/socio/ingreso">Ir a Ingreso en dos pasos</Link></p>
        </Section>
      )}
    </div>
  );
}
