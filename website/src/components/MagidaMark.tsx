import React from 'react';

interface MagidaMarkProps {
  size?: number;
  className?: string;
  variant?: 'badge' | 'bare';
}

/**
 * Bespoke geometric MAGIDA brand emblem.
 * Two precision architectural pillars (MAGIDA Red #D91E2A & Sun Orange #FF7A1A)
 * converging under an intelligent signal apex prism.
 */
export function MagidaMark({ size = 34, className = '', variant = 'badge' }: MagidaMarkProps) {
  const uid = React.useId().replace(/:/g, '');
  if (variant === 'bare') {
    return (
      <svg
        width={size}
        height={size}
        viewBox="0 0 64 64"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        className={className}
        aria-hidden="true"
      >
        <defs>
          <linearGradient id={`mf-${uid}`} x1="12" y1="50" x2="52" y2="14" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#D91E2A" />
            <stop offset="52%" stopColor="#F24B1D" />
            <stop offset="100%" stopColor="#FF8A1F" />
          </linearGradient>
          <linearGradient id={`ms-${uid}`} x1="32" y1="16" x2="52" y2="48" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#FFB04D" />
            <stop offset="100%" stopColor="#FF7A1A" />
          </linearGradient>
        </defs>
        <path d="M12 50V18.5C12 16.5 14.3 15.4 15.8 16.8L32 32.5L24.5 40L20.5 36.1V50H12Z" fill="#D91E2A" />
        <path d="M52 50V18.5C52 16.5 49.7 15.4 48.2 16.8L32 32.5L39.5 40L43.5 36.1V50H52Z" fill={`url(#ms-${uid})`} />
        <path d="M32 13L39.5 20.5L32 28L24.5 20.5L32 13Z" fill={`url(#mf-${uid})`} />
      </svg>
    );
  }

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 64 64"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      aria-hidden="true"
    >
      <defs>
        <linearGradient id={`bg-${uid}`} x1="6" y1="4" x2="58" y2="60" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#1E1815" />
          <stop offset="100%" stopColor="#090807" />
        </linearGradient>
        <linearGradient id={`mf-${uid}`} x1="12" y1="50" x2="52" y2="14" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#D91E2A" />
          <stop offset="52%" stopColor="#F24B1D" />
          <stop offset="100%" stopColor="#FF8A1F" />
        </linearGradient>
        <linearGradient id={`ms-${uid}`} x1="32" y1="16" x2="52" y2="48" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#FFB04D" />
          <stop offset="100%" stopColor="#FF7A1A" />
        </linearGradient>
      </defs>
      <rect width="64" height="64" rx="16" fill={`url(#bg-${uid})`} />
      <rect x="0.75" y="0.75" width="62.5" height="62.5" rx="15.25" stroke="rgba(255,240,228,0.14)" strokeWidth="1.2" />
      <path d="M15 47V20.5C15 18.8 17 17.9 18.2 19.1L32 32.5L25.4 39L22.2 35.8V47H15Z" fill="#D91E2A" />
      <path d="M49 47V20.5C49 18.8 47 17.9 45.8 19.1L32 32.5L38.6 39L41.8 35.8V47H49Z" fill={`url(#ms-${uid})`} />
      <path d="M32 16L38.5 22.5L32 29L25.5 22.5L32 16Z" fill={`url(#mf-${uid})`} />
    </svg>
  );
}

export function MagidaLogo({
  dark = true,
  size = 32,
}: {
  dark?: boolean;
  size?: number;
}) {
  return (
    <span className="inline-flex items-center gap-2.5 select-none">
      <MagidaMark size={size} />
      <span className="flex flex-col leading-none">
        <span
          className={`font-display font-extrabold tracking-[0.06em] text-[15px] ${
            dark ? 'text-white' : 'text-ink-950'
          }`}
        >
          MAGIDA
        </span>
        <span
          className={`font-mono text-[9px] tracking-[0.2em] uppercase mt-0.5 ${
            dark ? 'text-magida-orange-glow/85' : 'text-magida-red/85'
          }`}
        >
          COMMERCE OS
        </span>
      </span>
    </span>
  );
}
