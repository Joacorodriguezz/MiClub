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
export const HomeIcon = /* @__PURE__ */ icon(<path d="m4 11 8-7 8 7v9h-5v-6H9v6H4z" />);
export const DebtsIcon = /* @__PURE__ */ icon(<path d="M4 4h16v16H4zM4 12h16M12 4v16" />);
export const PeopleIcon = /* @__PURE__ */ icon(<><circle cx="9" cy="7.5" r="3.5" /><path d="M3 20c0-6 12-6 12 0M16 4.5a3.5 3.5 0 0 1 0 6.5M18 14.5c2 .8 3 2.5 3 5.5" /></>);
export const ClubIcon = /* @__PURE__ */ icon(<path d="m12 3 8 3v6c0 5-4 8-8 9-4-1-8-4-8-9V6z" />);
export const ReceiptIcon = /* @__PURE__ */ icon(<path d="M5 3h14v18l-3-2-2 2-2-2-2 2-2-2-3 2zM9 8h6M9 12h6" />);
export const CardIcon = /* @__PURE__ */ icon(<><path d="M3 5h18v14H3zM7 15c0-3 5-3 5 0M15 10h3M15 14h3" /><circle cx="9.5" cy="10" r=".6" /></>);
export const SearchIcon = /* @__PURE__ */ icon(<><circle cx="10.5" cy="10.5" r="6.5" /><path d="M15.5 15.5 21 21" /></>);
export const FilterIcon = /* @__PURE__ */ icon(<path d="M4 6h16M7 12h10M10 18h4" />);
export const ExitIcon = /* @__PURE__ */ icon(<path d="M14 4H5v16h9M10 12h10M16.5 8.5 20 12l-3.5 3.5" />);
export const FeeIcon = /* @__PURE__ */ icon(<path d="M4 6h16v14H4zM4 11h16M8 3v4M16 3v4" />);
export const TransferIcon = /* @__PURE__ */ icon(<path d="M4 8h15M15 4l4 4-4 4M20 16H5M9 12l-4 4 4 4" />);
export const TagIcon = /* @__PURE__ */ icon(<path d="M4 4h8l8.5 8.5-8 8L4 12zM8.5 8.5v.1" />);
export const FileIcon = /* @__PURE__ */ icon(<path d="M6 3h8l5 5v13H6zM14 3v5h5M9.5 13h6M9.5 17h6" />);
export const SettingsIcon = /* @__PURE__ */ icon(<path d="M4 7h9M17 7h3M4 17h3M11 17h9M15 4.5v5M9 14.5v5" />);
export const BallIcon = /* @__PURE__ */ icon(<><circle cx="12" cy="12" r="9" /><path d="M12 3c-4 5-4 13 0 18M3 12h18M12 3c4 5 4 13 0 18" /></>);
export const DiscountIcon = /* @__PURE__ */ icon(<><path d="M19 5 5 19" /><circle cx="7.5" cy="7.5" r="2.7" /><circle cx="16.5" cy="16.5" r="2.7" /></>);
export const ClockIcon = /* @__PURE__ */ icon(<><circle cx="12" cy="12" r="9" /><path d="M12 7v5.5l3.5 2" /></>);
