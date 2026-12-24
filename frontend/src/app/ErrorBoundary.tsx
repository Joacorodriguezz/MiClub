import { Component, type ReactNode } from 'react';

/** Si una pantalla falla al dibujarse, muestra un mensaje en vez de dejarla en blanco. */
export class ErrorBoundary extends Component<
  { children: ReactNode; onError: (error: unknown) => void },
  { failed: boolean }
> {
  override state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  override componentDidCatch(error: unknown) {
    this.props.onError(error);
  }

  override render() {
    if (!this.state.failed) return this.props.children;
    return (
      <main className="narrow">
        <div className="notice bad" role="alert">No se pudo mostrar la pantalla. Lo que ya habías guardado no se perdió.</div>
        <button type="button" onClick={() => window.location.reload()}>Volver a cargar</button>
      </main>
    );
  }
}
