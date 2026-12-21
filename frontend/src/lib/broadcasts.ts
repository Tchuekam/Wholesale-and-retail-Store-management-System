import { db, type CachedBroadcast } from '../db/dexie';
import { trackEvent } from './telemetry';
import { CLOUD_TELEMETRY_DISABLED, SUPABASE_URL, SUPABASE_ANON_KEY, fetchCloud } from './cloudConfig';
import { getApiBase } from './serverUrl';
import { getIdentityContext } from './identity';

export { broadcastTarget, isDefaultBroadcastBadge, type BroadcastTarget } from './broadcastLinks';

/**
 * Apply broadcasts delivered natively by the Hub backend (via heartbeat or /telemetry/config).
 */
export async function applyRemoteBroadcasts(campaigns: any[]): Promise<void> {
  if (!Array.isArray(campaigns)) return;
  try {
    const now = new Date().toISOString();
    const activeIds = new Set<string>();

    for (const camp of campaigns) {
      const id = String(camp.id);
      activeIds.add(id);
      const existing = await db.cachedBroadcasts.get(id);
      await db.cachedBroadcasts.put({
        id,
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

    // Remove numeric backend broadcasts that were deactivated or deleted
    const cached = await db.cachedBroadcasts.toArray();
    const staleIds = cached
      .filter((item) => /^\d+$/.test(item.id) && !activeIds.has(item.id))
      .map((item) => item.id);
    if (staleIds.length > 0) {
      await db.cachedBroadcasts.bulkDelete(staleIds);
    }
  } catch {
    // Offline / Dexie fallback
  }
}

/**
 * Fetch and sync active promotional ad campaigns from Magida Hub (or optional Supabase) into local Dexie cache.
 */
export async function syncBroadcastCampaigns(): Promise<CachedBroadcast[]> {
  let syncedNative = false;
  try {
    const ctx = getIdentityContext();
    const params = new URLSearchParams({ platform: ctx.platform });
    if (ctx.store_id) params.set('store_id', ctx.store_id);
    if (ctx.install_id) params.set('install_id', ctx.install_id);

    const res = await fetchCloud(`${getApiBase()}/telemetry/config?${params.toString()}`, {
      method: 'GET',
      cache: 'no-store',
    });
    if (res.ok) {
      const data = await res.json();
      if (Array.isArray(data?.broadcasts)) {
        await applyRemoteBroadcasts(data.broadcasts);
        syncedNative = true;
      }
    }
  } catch {
    // Offline fallback
  }

  if (!syncedNative && !CLOUD_TELEMETRY_DISABLED && navigator.onLine) {
    try {
      const now = new Date().toISOString();
      const res = await fetchCloud(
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
        await applyRemoteBroadcasts(campaigns);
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
    if (/^\d+$/.test(broadcast.id)) {
      fetchCloud(`${getApiBase()}/telemetry/broadcasts/${broadcast.id}/event`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ type: 'impression' }),
      }).catch(() => {});
    }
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
    if (/^\d+$/.test(broadcast.id)) {
      fetchCloud(`${getApiBase()}/telemetry/broadcasts/${broadcast.id}/event`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ type: 'click' }),
      }).catch(() => {});
    }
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
