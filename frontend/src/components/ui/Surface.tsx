import React from 'react';

/**
 * The shared surface vocabulary. Every screen composes from these so the whole
 * product reads as one system, and so the glass/blur cost stays deliberate.
 *
 * Rule of thumb used throughout:
 *   repeated content  -> <Card>        (solid, cheap, no backdrop-filter)
 *   persistent chrome -> <GlassBar>    (frosted, a handful per screen)
 *   hero / summary    -> <RoyalPanel>  (brand gradient)
 */

type Div = React.HTMLAttributes<HTMLDivElement>;

/** Full-height page background: the flat canvas colour set on body in index.css. */
export function CanvasField({ className = '', children, ...rest }: Div) {
  return (
    <div className={`min-h-dvh ${className}`} {...rest}>
      {children}
    </div>
  );
}

/** Solid card — the default. Safe to render hundreds of. */
export function Card({ className = '', hover = false, children, ...rest }: Div & { hover?: boolean }) {
  return (
    <div className={`card ${hover ? 'card-hover' : ''} ${className}`} {...rest}>
      {children}
    </div>
  );
}

/** Frosted bar for headers, toolbars and bottom navigation. */
export function GlassBar({ className = '', children, ...rest }: Div) {
  return (
    <div className={`glass ${className}`} {...rest}>
      {children}
    </div>
  );
}

/** Frosted rounded panel, for a small number of feature surfaces. */
export function GlassPanel({ className = '', children, ...rest }: Div) {
  return (
    <div className={`glass-panel ${className}`} {...rest}>
      {children}
    </div>
  );
}

/** Royal gradient block for the one figure a screen leads with. */
export function RoyalPanel({ className = '', children, ...rest }: Div) {
  return (
    <div className={`glass-royal rounded-3xl relative overflow-hidden ${className}`} {...rest}>
      {/* Specular highlight — what sells the "liquid" read. */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute -top-1/2 -right-1/4 w-2/3 h-full rounded-full opacity-30"
        style={{ background: 'radial-gradient(circle, rgba(255,255,255,0.9) 0%, transparent 70%)' }}
      />
      <div className="relative">{children}</div>
    </div>
  );
}

/** Page heading with optional actions, used by every screen for consistency. */
export function PageHeader({
  title,
  subtitle,
  actions,
  className = '',
}: {
  title: string;
  subtitle?: string;
  actions?: React.ReactNode;
  className?: string;
}) {
  return (
    <div className={`flex flex-wrap items-start justify-between gap-3 ${className}`}>
      {/* A 14rem basis makes the actions drop below the title on a phone instead of truncating it. */}
      <div className="min-w-0 flex-[1_1_14rem]">
        <h1 className="page-title truncate">{title}</h1>
        {subtitle && <p className="page-subtitle">{subtitle}</p>}
      </div>
      {/* max-w-full lets the buttons wrap onto a second row on a narrow screen
          instead of running past its edge. */}
      {actions && <div className="flex items-center gap-2 shrink-0 flex-wrap max-w-full">{actions}</div>}
    </div>
  );
}

/**
 * Consistent empty state. Never a bare "no data".
 *
 * The icon is typed loosely on purpose: lucide-react icons are forwardRef
 * components whose `size` accepts string | number, which does not satisfy a
 * narrower ComponentType signature.
 */
export function EmptyState({
  icon: Icon,
  title,
  body,
  action,
}: {
  icon: React.ComponentType<any>;
  title: string;
  body?: string;
  action?: React.ReactNode;
}) {
  return (
    <div className="flex flex-col items-center text-center gap-2 py-12 px-6">
      <div className="w-14 h-14 rounded-2xl bg-stone-100 text-stone-400 flex items-center justify-center mb-1">
        <Icon size={28} />
      </div>
      <div className="font-semibold text-sm text-ink-900">{title}</div>
      {body && <p className="text-sm text-ink-400 max-w-xs">{body}</p>}
      {action && <div className="mt-3">{action}</div>}
    </div>
  );
}

/** Section wrapper with a title row — the workhorse of the admin screens. */
export function Section({
  title,
  icon,
  action,
  children,
  bodyClassName = '',
}: {
  title: string;
  icon?: React.ReactNode;
  action?: React.ReactNode;
  children: React.ReactNode;
  bodyClassName?: string;
}) {
  return (
    <Card className="overflow-hidden">
      <div className="flex items-center gap-2 px-4 sm:px-5 py-3.5 border-b border-black/5">
        {icon}
        <h2 className="section-title min-w-0 truncate">{title}</h2>
        {action && <div className="ml-auto shrink-0">{action}</div>}
      </div>
      <div className={bodyClassName}>{children}</div>
    </Card>
  );
}
