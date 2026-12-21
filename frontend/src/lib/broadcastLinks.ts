export type BroadcastTarget = { kind: 'external' | 'internal'; href: string };

/**
 * Where a broadcast button may lead: a web page (http/https, opened in a new tab)
 * or a screen of this app ("/admin/settings"). Broadcasts also arrive from the
 * cloud fallback, so anything else (javascript:, data:, "//host") is ignored
 * here even though the hub refuses it too.
 */
export function broadcastTarget(raw: string | null | undefined): BroadcastTarget | null {
  const value = (raw || '').trim();
  if (!value) return null;
  if (value.startsWith('/') && !value.startsWith('//') && !value.includes('\\')) {
    return { kind: 'internal', href: value };
  }
  try {
    const url = new URL(value);
    if (url.protocol === 'https:' || url.protocol === 'http:') return { kind: 'external', href: url.href };
  } catch {
    /* not an absolute URL */
  }
  return null;
}

/** The hub stores "Announcement" when a broadcast has no badge of its own. */
export function isDefaultBroadcastBadge(badge: string | null | undefined): boolean {
  const value = (badge || '').trim();
  return value === '' || value === 'Announcement';
}
