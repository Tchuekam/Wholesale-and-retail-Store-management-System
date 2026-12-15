/**
 * Centralized optional cloud telemetry & remote-config settings.
 *
 * Self-hosted / air-gapped shops can set `VITE_DISABLE_CLOUD_TELEMETRY=true`
 * or supply their own Supabase/PostHog endpoints via Vite env variables.
 * Every external fetch uses a strict timeout so flaky WAN links never stall POS.
 */

const env = (import.meta as any).env || {};

// Cloud telemetry / remote-config is opt-in via Vite env vars so standalone and
// Railway deployments never spam unresolved third-party DNS requests in browsers.
const explicitDisable = String(env.VITE_DISABLE_CLOUD_TELEMETRY || '').toLowerCase() === 'true';
const hasCustomCloud = Boolean(env.VITE_SUPABASE_URL || env.VITE_POSTHOG_API_KEY);
export const CLOUD_TELEMETRY_DISABLED = explicitDisable || !hasCustomCloud;

export const SUPABASE_URL: string = env.VITE_SUPABASE_URL || '';

export const SUPABASE_ANON_KEY: string = env.VITE_SUPABASE_ANON_KEY || '';

export const POSTHOG_API_KEY: string = env.VITE_POSTHOG_API_KEY || '';

export const POSTHOG_HOST: string = env.VITE_POSTHOG_HOST || 'https://us.i.posthog.com';

export async function fetchCloud(url: string, init: RequestInit = {}, timeoutMs = 5000): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}
