type P = { className?: string };
const base = (d: React.ReactNode, className = 'h-4 w-4') => (
  <svg viewBox="0 0 24 24" className={className} fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    {d}
  </svg>
);
export const IconFile = ({ className }: P) => base(<><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" /><path d="M14 3v5h5" /></>, className);
export const IconUpload = ({ className }: P) => base(<><path d="M12 16V4M7 9l5-5 5 5" /><path d="M20 16v3a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-3" /></>, className);
export const IconTrash = ({ className }: P) => base(<><path d="M3 6h18M8 6V4h8v2M6 6l1 14h10l1-14" /></>, className);
export const IconInfo = ({ className }: P) => base(<><circle cx="12" cy="12" r="9" /><path d="M12 11v5M12 8h.01" /></>, className);
export const IconAlert = ({ className }: P) => base(<><path d="M12 3 2 20h20z" /><path d="M12 10v4M12 17h.01" /></>, className);
export const IconPlus = ({ className }: P) => base(<path d="M12 5v14M5 12h14" />, className);
export const IconSend = ({ className }: P) => base(<><path d="M5 12h14M13 6l6 6-6 6" /></>, className);
export const IconX = ({ className }: P) => base(<path d="M6 6l12 12M18 6 6 18" />, className);
export const IconChat = ({ className }: P) => base(<path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12z" />, className);
export const IconMenu = ({ className }: P) => base(<path d="M4 6h16M4 12h16M4 18h16" />, className);
export const IconRefresh = ({ className }: P) => base(<><path d="M20 11a8 8 0 0 0-14.9-3M4 4v4h4" /><path d="M4 13a8 8 0 0 0 14.9 3M20 20v-4h-4" /></>, className);
export const IconShield = ({ className }: P) => base(<path d="M12 3 4 6v6c0 5 3.5 8 8 9 4.5-1 8-4 8-9V6z" />, className);
export const Spinner = ({ className = 'h-4 w-4' }: P) => (
  <svg viewBox="0 0 24 24" className={`${className} animate-spin`} fill="none" aria-hidden>
    <circle cx="12" cy="12" r="9" stroke="currentColor" strokeOpacity="0.25" strokeWidth="3" />
    <path d="M21 12a9 9 0 0 0-9-9" stroke="currentColor" strokeWidth="3" strokeLinecap="round" />
  </svg>
);
