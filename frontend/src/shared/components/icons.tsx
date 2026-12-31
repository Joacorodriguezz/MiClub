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
/* Acciones de la ficha */
export const PayIcon = /* @__PURE__ */ icon(<><rect x="2.5" y="6" width="19" height="12" rx="1.5" /><circle cx="12" cy="12" r="2.6" /><path d="M6 12v.1M18 12v.1" /></>);
export const TellIcon = /* @__PURE__ */ icon(<path d="M4 5h16v11.5h-9L6.5 20.5v-4H4z" />);
export const EnrollIcon = /* @__PURE__ */ icon(<path d="M8.5 4 3 7l2 4 2-1v10h10V10l2 1 2-4-5.500-3c-.6 1.700-2 2.500-3.500 2.500S9.100 5.700 8.500 4zM12 11v5M9.500 13.500h5" />);
export const CardIcon = /* @__PURE__ */ icon(<><rect x="3" y="5" width="18" height="14" rx="1.5" /><path d="M7 15.500c.4-1.500 3.600-1.500 4 0M9 9.500v1.200M14.500 10H18M14.500 14H18" /></>);
export const EditIcon = /* @__PURE__ */ icon(<path d="m4 20 1-4.500L16 4.500l3.500 3.500-11 11zM13.500 7l3.500 3.500" />);
export const InviteIcon = /* @__PURE__ */ icon(<><rect x="6.500" y="2.500" width="11" height="19" rx="2" /><path d="M12 8.500v6M9 11.500h6" /></>);
export const BackIcon = /* @__PURE__ */ icon(<path d="m15 5-7 7 7 7" />);
