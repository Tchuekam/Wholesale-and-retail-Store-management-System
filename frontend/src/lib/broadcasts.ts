import { db, type CachedBroadcast } from '../db/dexie';
import { trackEvent } from './telemetry';

const SUPABASE_URL = 'https://fzoiiusuqvjhwivstbyb.supabase.co';
const SUPABASE_ANON_KEY =
  'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImZ6b2lpdXN1cXZqaHdpdnN0YnliIiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODQyNDgxNjUsImV4cCI6MjA5OTgyNDE2NX0.CH6Z7CxPaRxND2fivpcGu42RFmo8uxyBeeoeTuGEPCI';

/**
 * Fetch and sync active promotional ad campaigns from Supabase into local Dexie cache.
 */
export async function syncBroadcastCampaigns(): Promise<CachedBroadcast[]> {
  if (navigator.onLine) {
    try {
      const now = new Date().toISOString();
      const res = await fetch(
        `${SUPABASE_URL}/rest/v1/broadcasts?is_active=eq.true&expires_at=gte.${now}&order=created_at.desc`,
        {
          method: 'GET',
          headers: {
            apikey: SUPABASE_ANON_KEY,
            Authorization: `Bearer ${SUPABASE_ANON_KEY}`,
          },
        }
      );

      if (res.ok) {
        const campaigns: any[] = await res.json();
        for (const camp of campaigns) {
          const existing = await db.cachedBroadcasts.get(camp.id);
          await db.cachedBroadcasts.put({
            id: String(camp.id),
            title: camp.title || '',
            message: camp.message || '',
            badge: camp.badge || 'Announcement',
            image_url: camp.image_url || undefined,
            cta_label: camp.cta_label || undefined,
            cta_url: camp.cta_url || undefined,
            type: camp.type || 'banner',
            start_at: camp.start_at || now,
            expires_at: camp.expires_at || new Date(Date.now() + 30 * 86400000).toISOString(),
            dismissed: existing?.dismissed ?? false,
            impressions_count: existing?.impressions_count ?? 0,
          });
        }
      }
    } catch {
      // Offline fallback
    }
  }

  return getActiveBroadcasts();
}

/**
 * Get active non-dismissed broadcasts from local cache.
 */
export async function getActiveBroadcasts(type: 'banner' | 'modal' | 'ticker' = 'banner'): Promise<CachedBroadcast[]> {
  try {
    const now = new Date().toISOString();
    const all = await db.cachedBroadcasts
      .where('type')
      .equals(type)
      .filter((b) => !b.dismissed && b.expires_at >= now)
      .toArray();
    return all;
  } catch {
    return [];
  }
}

/**
 * Record that a broadcast was viewed.
 */
export async function recordBroadcastImpression(broadcast: CachedBroadcast) {
  try {
    await db.cachedBroadcasts.update(broadcast.id, {
      impressions_count: (broadcast.impressions_count || 0) + 1,
      last_shown_at: new Date().toISOString(),
    });
    await trackEvent('broadcast_viewed', {
      broadcast_id: broadcast.id,
      title: broadcast.title,
      type: broadcast.type,
    });
  } catch {
    // Non-blocking
  }
}

/**
 * Record that a user clicked a broadcast's CTA.
 */
export async function recordBroadcastClick(broadcast: CachedBroadcast) {
  try {
    await trackEvent('broadcast_clicked', {
      broadcast_id: broadcast.id,
      title: broadcast.title,
      cta_label: broadcast.cta_label,
      cta_url: broadcast.cta_url,
    });
  } catch {
    // Non-blocking
  }
}

/**
 * Dismiss a broadcast so it is not shown again to this device.
 */
export async function dismissBroadcast(id: string) {
  try {
    await db.cachedBroadcasts.update(id, { dismissed: true });
    await trackEvent('broadcast_dismissed', { broadcast_id: id });
  } catch {
    // Non-blocking
  }
}
