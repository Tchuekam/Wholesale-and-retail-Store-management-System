/**
 * Centralized optional cloud telemetry & remote-config settings.
 *
 * Self-hosted / air-gapped shops can set `VITE_DISABLE_CLOUD_TELEMETRY=true`
 * or supply their own Supabase/PostHog endpoints via Vite env variables.
 * Every external fetch uses a strict timeout so flaky WAN links never stall POS.
 */

const env = (import.meta as any).env || {};

export const CLOUD_TELEMETRY_DISABLED = String(env.VITE_DISABLE_CLOUD_TELEMETRY || '').toLowerCase() === 'true';

export const SUPABASE_URL: string =
  env.VITE_SUPABASE_URL || 'https://fzoiiusuqvjhwivstbyb.supabase.co';

export const SUPABASE_ANON_KEY: string =
  env.VITE_SUPABASE_ANON_KEY ||
  'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImZ6b2lpdXN1cXZqaHdpdnN0YnliIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NDUxOTA0OTgsImV4cCI6MjA2MDc2NjQ5OH0.Xg6qzJPFfgENTBfnMi1K9wJOTHvCKcP88KMq5rfH6sQ';

export const POSTHOG_API_KEY: string =
  env.VITE_POSTHOG_API_KEY || 'phc_oknm4hV8NtVZRMxEZJNfBEEzzbyce9kcr9Ku87YszRBu';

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
