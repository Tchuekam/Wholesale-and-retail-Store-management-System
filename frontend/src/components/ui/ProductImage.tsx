import React, { useState } from 'react';

/**
 * A product thumbnail that always renders something.
 *
 * Most small shops never photograph their catalogue, so the fallback is the
 * common case, not the error case: a stable colour derived from the product name
 * plus its initials. Two products never look alike, and the grid stops being a
 * wall of identical grey boxes.
 */

// Muted, low-chroma tints — these sit behind text and must never compete with
// the price or the low-stock badge.
const TINTS = [
  { bg: '#E7EFE9', fg: '#2D6A4F' },
  { bg: '#F3EAD9', fg: '#8A6520' },
  { bg: '#E6EDF3', fg: '#31556F' },
  { bg: '#F0E7EE', fg: '#6E3F60' },
  { bg: '#EAEFE3', fg: '#4A6031' },
  { bg: '#F3E7E5', fg: '#8A4A40' },
  { bg: '#E5EEEE', fg: '#2F5F5E' },
  { bg: '#EEEAF3', fg: '#544A76' },
];

function hash(text: string): number {
  let h = 0;
  for (let i = 0; i < text.length; i++) h = (h * 31 + text.charCodeAt(i)) | 0;
  return Math.abs(h);
}

/** First letters of the first two words — "Rice 25kg" becomes "R2". */
function initials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return '?';
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
  return (words[0][0] + words[1][0]).toUpperCase();
}

export function ProductImage({
  name,
  src,
  className = '',
  rounded = 'rounded-xl',
}: {
  name: string;
  src?: string | null;
  className?: string;
  rounded?: string;
}) {
  const [failed, setFailed] = useState(false);
  const tint = TINTS[hash(name) % TINTS.length];

  if (src && !failed) {
    return (
      <img
        src={src}
        alt=""
        loading="lazy"
        onError={() => setFailed(true)}
        className={`object-cover bg-black/5 ${rounded} ${className}`}
      />
    );
  }

  return (
    <div
      aria-hidden="true"
      className={`flex items-center justify-center font-display font-bold ${rounded} ${className}`}
      style={{ background: tint.bg, color: tint.fg }}
    >
      {initials(name)}
    </div>
  );
}
