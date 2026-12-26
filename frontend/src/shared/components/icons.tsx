import type { ReactNode } from 'react';

/* Íconos propios, dibujados en 24×24. Siempre acompañan a un texto, por eso son decorativos. */
const icon = (paths: ReactNode) => function Icon({ size = 22 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"
      strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{paths}</svg>
  );
};

export const CheckIcon = /* @__PURE__ */ icon(<path d="m5 12.5 4.5 4.5L19 7" />);
export const AlertIcon = /* @__PURE__ */ icon(<><circle cx="12" cy="12" r="9" /><path d="M12 7.5v5.5M12 16.4v.1" /></>);
export const InfoIcon = /* @__PURE__ */ icon(<><circle cx="12" cy="12" r="9" /><path d="M12 11v5.5M12 7.6v.1" /></>);
export const HomeIcon = /* @__PURE__ */ icon(<path d="M4 11 12 4l8 7v9h-5.5v-6h-5v6H4z" />);
export const PeopleIcon = /* @__PURE__ */ icon(<><circle cx="9" cy="8" r="3.5" /><path d="M2.5 20c.3-4 3-6 6.5-6s6.2 2 6.5 6M15.5 4.8a3.5 3.5 0 0 1 0 6.4M18 14.5c2.1.8 3.3 2.7 3.5 5.5" /></>);
export const TicketIcon = /* @__PURE__ */ icon(<><path d="M3 6h18v4a2 2 0 0 0 0 4v4H3v-4a2 2 0 0 0 0-4z" /><path d="M9 6v2M9 11v2M9 16v2" /></>);
export const ChatIcon = /* @__PURE__ */ icon(<path d="M4 20l1.3-4A8.2 8.2 0 1 1 8.5 19z" />);
export const TransferIcon = /* @__PURE__ */ icon(<path d="M4 8h15M15 4l4 4-4 4M20 16H5M9 12l-4 4 4 4" />);
export const TagIcon = /* @__PURE__ */ icon(<><path d="M4 4h8l8.5 8.5-8 8L4 12z" /><path d="M8.5 8.5v.1" /></>);
export const ClubIcon = /* @__PURE__ */ icon(<path d="M5 4h14v8c0 4.5-3 7-7 8.5C8 19 5 16.5 5 12zM5 9h14" />);
export const MoreIcon = /* @__PURE__ */ icon(<path d="M4 7h16M4 12h16M4 17h16" />);
export const ExitIcon = /* @__PURE__ */ icon(<path d="M14 4H5v16h9M10 12h10M16.5 8.5 20 12l-3.5 3.5" />);
export const CloseIcon = /* @__PURE__ */ icon(<path d="M6 6l12 12M18 6 6 18" />);
export const ChevronIcon = /* @__PURE__ */ icon(<path d="m9 5 7 7-7 7" />);
export const BackIcon = /* @__PURE__ */ icon(<path d="m15 5-7 7 7 7" />);
export const FileIcon = /* @__PURE__ */ icon(<path d="M6 3h8l5 5v13H6zM14 3v5h5M9.5 13h6M9.5 17h6" />);
