import React from 'react';

/**
 * Content-shaped placeholders. A skeleton that matches the layout it replaces
 * makes a slow connection feel like loading; a centred spinner makes it feel
 * like nothing is happening.
 */
export function Skeleton({ className = '' }: { className?: string }) {
  return <div className={`skeleton rounded-lg ${className}`} />;
}

export function SkeletonText({ lines = 2, className = '' }: { lines?: number; className?: string }) {
  return (
    <div className={`space-y-1.5 ${className}`}>
      {Array.from({ length: lines }, (_, i) => (
        <Skeleton key={i} className={`h-3 ${i === lines - 1 ? 'w-2/3' : 'w-full'}`} />
      ))}
    </div>
  );
}

/** Grid of stat cards, as used at the top of Dashboard, Reports and Inventory. */
export function SkeletonStats({ count = 4 }: { count?: number }) {
  return (
    <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5 sm:gap-4">
      {Array.from({ length: count }, (_, i) => (
        <div key={i} className="card p-3.5 sm:p-5">
          <Skeleton className="w-9 h-9 sm:w-11 sm:h-11 rounded-xl mb-2.5" />
          <Skeleton className="h-2.5 w-16 mb-2" />
          <Skeleton className="h-6 w-24" />
        </div>
      ))}
    </div>
  );
}

/** Stack of list rows inside a single card. */
export function SkeletonList({ rows = 5, className = '' }: { rows?: number; className?: string }) {
  return (
    <div className={`card divide-y divide-black/5 ${className}`}>
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="px-3.5 py-3.5 flex items-center gap-3">
          <div className="flex-1 min-w-0 space-y-1.5">
            <Skeleton className="h-3.5 w-1/2" />
            <Skeleton className="h-2.5 w-1/3" />
          </div>
          <Skeleton className="h-4 w-16" />
        </div>
      ))}
    </div>
  );
}

/** Separate cards, as used by the Products and Staff lists on phones. */
export function SkeletonCards({ rows = 5 }: { rows?: number }) {
  return (
    <div className="space-y-2">
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="card p-3.5">
          <div className="flex items-start justify-between gap-3">
            <div className="flex-1 space-y-1.5">
              <Skeleton className="h-3.5 w-2/5" />
              <Skeleton className="h-2.5 w-3/5" />
            </div>
            <Skeleton className="h-4 w-20" />
          </div>
          <div className="flex items-center justify-between mt-3 pt-3 border-t border-black/5">
            <Skeleton className="h-3 w-20" />
            <div className="flex gap-1.5">
              <Skeleton className="w-11 h-11 rounded-xl" />
              <Skeleton className="w-11 h-11 rounded-xl" />
            </div>
          </div>
        </div>
      ))}
    </div>
  );
}

/** Product tiles for the POS grid. */
export function SkeletonTiles({ count = 8 }: { count?: number }) {
  return (
    <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-2.5">
      {Array.from({ length: count }, (_, i) => (
        <div key={i} className="card p-3 min-h-[104px] flex flex-col">
          <Skeleton className="h-3.5 w-full" />
          <Skeleton className="h-3.5 w-2/3 mt-1.5" />
          <div className="mt-auto pt-2 space-y-1.5">
            <Skeleton className="h-4 w-20" />
            <Skeleton className="h-2.5 w-16" />
          </div>
        </div>
      ))}
    </div>
  );
}
