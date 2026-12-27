import type { ReactNode } from 'react';

/* Íconos propios, dibujados en 24×24. Siempre acompañan a un texto, por eso son decorativos. */
const icon = (paths: ReactNode) => function Icon({ size = 22 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2"
      strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{paths}</svg>
  );
};

export const CheckIcon = /* @__PURE__ */ icon(<path d="m4 12 5.5 6L20 6" />);
export const AlertIcon = /* @__PURE__ */ icon(<><circle cx="12" cy="12" r="9" /><path d="M12 7.5v5.5M12 16.4v.1" /></>);
export const InfoIcon = /* @__PURE__ */ icon(<><circle cx="12" cy="12" r="9" /><path d="M12 11v5.5M12 7.6v.1" /></>);
export const CloseIcon = /* @__PURE__ */ icon(<path d="M6 6l12 12M18 6 6 18" />);
export const ChevronIcon = /* @__PURE__ */ icon(<path d="m9 5 7 7-7 7" />);
export const BackIcon = /* @__PURE__ */ icon(<path d="m15 5-7 7 7 7" />);
export const FileIcon = /* @__PURE__ */ icon(<path d="M6 3h8l5 5v13H6zM14 3v5h5M9.5 13h6M9.5 17h6" />);
