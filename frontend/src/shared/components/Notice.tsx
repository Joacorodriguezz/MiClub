import type { ReactNode } from 'react';

type NoticeProps = {
  /** error: algo falló y hay que hacer algo. info: aclaración que no bloquea. */
  tone?: 'error' | 'info';
  id?: string;
  children: ReactNode;
};

/** Aviso en bloque. Los errores se anuncian (role="alert") y dicen qué hacer, en español. */
export function Notice({ tone = 'error', id, children }: NoticeProps) {
  return (
    <p id={id} className={`notice notice--${tone}`} role={tone === 'error' ? 'alert' : 'status'}>
      {children}
    </p>
  );
}
