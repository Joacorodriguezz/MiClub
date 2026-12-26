import { useEffect, useMemo, useState, type FormEvent } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { AccountStatement } from '../features/finance/AccountStatement';
import { createSupabase, readSupabaseConfig } from '../features/auth/supabase';
import { roleLabel } from '../features/organizations/roles';
import {
  getOrganizations,
  getSession,
  isOrganizationList,
  readApiUrl,
  type OrganizationSummary,
} from '../shared/api/client';

type Stage =
  | { kind: 'checking' }
  | { kind: 'form' }
  | { kind: 'choosing'; userId: string; organizations: OrganizationSummary[] }
  | { kind: 'in'; userId: string; club: OrganizationSummary };

const CONNECTION_ERROR = 'No pudimos conectarnos con MiClub. Revisá tu conexión y volvé a intentar.';
const MESSAGE_ID = 'ingreso-error';

export function LoginPage() {
  const apiUrl = useMemo(() => readApiUrl(), []);
  const supabaseConfig = useMemo(() => readSupabaseConfig(), []);
  const supabase = useMemo(
    () => (supabaseConfig ? createSupabase(supabaseConfig) : null),
    [supabaseConfig],
  );
  const configured = apiUrl !== null && supabase !== null;
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [stage, setStage] = useState<Stage>({ kind: 'checking' });
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);

  // Sesión restaurada: si Supabase ya tiene una, se pasa directo al panel (o a la elección de club).
  useEffect(() => {
    if (!supabase || !configured) {
      setStage({ kind: 'form' });
      if (!configured) {
        console.warn('MiClub: faltan VITE_API_URL, VITE_SUPABASE_URL o VITE_SUPABASE_ANON_KEY.');
      }
      return;
    }
    let cancelled = false;
    void (async () => {
      const { data } = await supabase.auth.getSession();
      if (cancelled) return;
      const session = data.session;
      if (!session) {
        setStage({ kind: 'form' });
        return;
      }
      const error = await openClubs(supabase, session.user.id, session.access_token, setStage);
      if (!cancelled && error) {
        setStage({ kind: 'form' });
        setMessage(error);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [supabase, configured]);

  // Si la sesión se cierra en otra pestaña o expira, se vuelve al formulario.
  useEffect(() => {
    if (!supabase) return;
    const { data } = supabase.auth.onAuthStateChange((event) => {
      if (event === 'SIGNED_OUT') {
        setStage({ kind: 'form' });
      }
    });
    return () => data.subscription.unsubscribe();
  }, [supabase]);

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    if (!supabase || busy) {
      return;
    }
    setBusy(true);
    setMessage('');
    try {
      const { data, error } = await supabase.auth.signInWithPassword({ email: email.trim(), password });
      if (error) {
        setMessage(error.status === 400 ? 'El email o la contraseña no son correctos.' : CONNECTION_ERROR);
        return;
      }
      if (!data.session?.access_token) {
        setMessage('No pudimos iniciar tu sesión. Volvé a intentar.');
        return;
      }
      // Solo tras un login exitoso: si falla, el usuario corrige sin reescribir la contraseña.
      setPassword('');
      const failure = await openClubs(supabase, data.session.user.id, data.session.access_token, setStage);
      if (failure) {
        setStage({ kind: 'form' });
        setMessage(failure);
      }
    } finally {
      setBusy(false);
    }
  }

  async function chooseClub(club: OrganizationSummary, userId: string) {
    if (!supabase || busy) return;
    setBusy(true);
    setMessage('');
    const failure = await enterClub(supabase, userId, club, setStage);
    if (failure) setMessage(failure);
    setBusy(false);
  }

  async function signOut() {
    await supabase?.auth.signOut();
    setPassword('');
    setMessage('');
    setStage({ kind: 'form' });
  }

  const showAlert = message !== '' && stage.kind !== 'checking';

  return (
    <main className="page">
      <h1>MiClub</h1>

      {stage.kind === 'checking' ? <p role="status">Verificando tu sesión…</p> : null}

      {!configured && stage.kind !== 'checking' ? (
        <p className="banner" role="alert">
          MiClub no está configurado en este equipo todavía. Avisá al equipo técnico.
        </p>
      ) : null}

      {showAlert ? (
        <p id={MESSAGE_ID} className="banner" role="alert">
          {message}
        </p>
      ) : null}

      {configured && stage.kind === 'form' ? (
        <>
          <p className="lead">Entrada de administradores. El socio no inicia sesión.</p>
          <form className="form" onSubmit={(event) => void onSubmit(event)}>
            <label>
              Email
              <input
                type="email"
                autoComplete="username"
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                aria-invalid={showAlert ? true : undefined}
                aria-describedby={showAlert ? MESSAGE_ID : undefined}
                required
              />
            </label>
            <label>
              Contraseña
              <input
                type="password"
                autoComplete="current-password"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                aria-invalid={showAlert ? true : undefined}
                aria-describedby={showAlert ? MESSAGE_ID : undefined}
                required
              />
            </label>
            <button type="submit" disabled={busy}>
              {busy ? 'Entrando…' : 'Entrar'}
            </button>
          </form>
        </>
      ) : null}

      {configured && stage.kind === 'choosing' && supabase ? (
        <section className="checks" aria-labelledby="elegir-club">
          <h2 id="elegir-club">Elegí el club</h2>
          <ul className="club-list">
            {stage.organizations.map((club) => (
              <li key={club.id}>
                <button
                  type="button"
                  className="club-option"
                  disabled={busy}
                  onClick={() => void chooseClub(club, stage.userId)}
                >
                  {club.name}
                  <span className="club-role">{roleLabel(club.role)}</span>
                </button>
              </li>
            ))}
          </ul>
          <button type="button" className="secondary" onClick={() => void signOut()}>
            Salir
          </button>
        </section>
      ) : null}

      {configured && stage.kind === 'in' && supabase ? (
        <>
          <header className="session-bar">
            <div>
              <p className="lead">Club</p>
              <h2 className="club-name">{stage.club.name}</h2>
              <p className="club-role">{roleLabel(stage.club.role)}</p>
            </div>
            <button type="button" className="secondary" onClick={() => void signOut()}>
              Salir
            </button>
          </header>
          <AccountStatement
            key={stage.club.id + stage.userId}
            club={stage.club.id}
            userId={stage.userId}
            auth={supabase}
          />
        </>
      ) : null}
    </main>
  );
}

/** Lista los clubes del usuario y entra directo si hay uno solo. Devuelve el mensaje de error o null. */
async function openClubs(
  supabase: SupabaseClient,
  userId: string,
  accessToken: string,
  setStage: (stage: Stage) => void,
): Promise<string | null> {
  let result;
  try {
    result = await getOrganizations(accessToken);
  } catch {
    return CONNECTION_ERROR;
  }
  if (result.httpStatus !== 200 || !isOrganizationList(result.body)) {
    return messageForStatus(result.httpStatus);
  }
  const organizations = result.body.organizations;
  if (organizations.length === 0) {
    return 'Tu usuario no tiene ningún club asignado. Consultá con MiClub.';
  }
  if (organizations.length === 1 && organizations[0]) {
    return enterClub(supabase, userId, organizations[0], setStage);
  }
  setStage({ kind: 'choosing', userId, organizations });
  return null;
}

/** Confirma la membresía con `GET /session` y pasa al panel. Devuelve el mensaje de error o null. */
async function enterClub(
  supabase: SupabaseClient,
  userId: string,
  club: OrganizationSummary,
  setStage: (stage: Stage) => void,
): Promise<string | null> {
  const { data } = await supabase.auth.getSession();
  const token = data.session?.access_token;
  if (!token) {
    return 'Tu sesión venció. Volvé a ingresar.';
  }
  try {
    const result = await getSession(token, club.id);
    if (result.httpStatus === 200 && isSessionBody(result.body)) {
      setStage({ kind: 'in', userId, club });
      return null;
    }
    return messageForStatus(result.httpStatus);
  } catch {
    return CONNECTION_ERROR;
  }
}

function messageForStatus(status: number): string {
  if (status === 401) return 'Tu sesión venció. Volvé a ingresar.';
  if (status === 403) return 'Tu usuario no tiene acceso a este club.';
  if (status === 503) return 'MiClub no está disponible en este momento. Volvé a intentar en unos minutos.';
  return 'No pudimos completar el ingreso. Volvé a intentar.';
}

function isSessionBody(body: unknown): body is { organizationId: string; role: string } {
  return (
    typeof body === 'object' &&
    body !== null &&
    'organizationId' in body &&
    typeof body.organizationId === 'string' &&
    'role' in body &&
    typeof body.role === 'string'
  );
}
