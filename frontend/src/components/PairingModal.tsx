import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import {
  X,
  Loader2,
  CheckCircle2,
  ShieldCheck,
  Smartphone,
  RefreshCw,
  Copy,
  Check,
  Download,
  Clock,
} from 'lucide-react';
import { api } from '../lib/api';
import {
  buildPairingQrPayload,
  downloadQrPng,
  downloadQrSvg,
  QR_BACKGROUND,
  QR_FOREGROUND,
  type PairingSessionData,
} from '../lib/qr';
import { useT } from '../lib/i18n';

/** "http://192.168.1.50:4000/api" → "192.168.1.50:4000" for people to read. */
function displayAddress(address: string): string {
  return address.replace(/^https?:\/\//i, '').replace(/\/api\/?$/i, '');
}

function formatCountdown(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const mins = Math.floor(s / 60);
  const secs = s % 60;
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

export function PairingModal({
  isOpen,
  onClose,
  onDevicePaired,
}: {
  isOpen: boolean;
  onClose: () => void;
  onDevicePaired?: () => void;
}) {
  const t = useT();
  const [session, setSession] = useState<PairingSessionData | null>(null);
  const [loading, setLoading] = useState(false);
  const [regenerating, setRegenerating] = useState(false);
  const [error, setError] = useState(false);
  const [claimedDevice, setClaimedDevice] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [downloadStatus, setDownloadStatus] = useState<{ ok: boolean; text: string } | null>(null);
  const [remainingSeconds, setRemainingSeconds] = useState<number>(0);
  // Expiry on this device's clock. The hub sends remaining_seconds so a wrong
  // clock on the admin's phone or PC cannot make a valid code look expired.
  const [expiresAtLocal, setExpiresAtLocal] = useState<number>(0);

  const svgRef = useRef<SVGSVGElement | null>(null);
  const inFlightRef = useRef(false);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const fetchSession = useCallback(async (forceNew = false) => {
    if (inFlightRef.current) return;
    inFlightRef.current = true;
    if (forceNew) setRegenerating(true);
    else setLoading(true);
    setError(false);

    try {
      let data: (PairingSessionData & { remaining_seconds?: number }) | null = null;

      // On initial open, first check for an existing active unclaimed QR session so
      // refreshing or reopening the modal keeps the exact same valid QR code.
      if (!forceNew) {
        try {
          const activeRes = await api.get<{ active: boolean; session: PairingSessionData | null }>(
            '/devices/pairing/active'
          );
          if (activeRes?.active && activeRes.session) {
            data = activeRes.session;
          }
        } catch {
          // Older hub without /pairing/active — fall through to /pairing/start
        }
      }

      if (!data) {
        data = await api.post<PairingSessionData>('/devices/pairing/start', { force_new: forceNew });
      }

      if (!mountedRef.current) return;
      const rem =
        typeof data.remaining_seconds === 'number' && Number.isFinite(data.remaining_seconds)
          ? Math.max(0, Math.floor(data.remaining_seconds))
          : Math.max(0, Math.floor((new Date(data.expires_at).getTime() - Date.now()) / 1000));
      setSession(data);
      setExpiresAtLocal(Date.now() + rem * 1000);
      setRemainingSeconds(rem);
    } catch (err) {
      if (!mountedRef.current) return;
      console.warn('Could not create a pairing session:', err);
      setError(true);
    } finally {
      inFlightRef.current = false;
      if (mountedRef.current) {
        setLoading(false);
        setRegenerating(false);
      }
    }
  }, []);

  useEffect(() => {
    if (isOpen) {
      setClaimedDevice(null);
      setError(false);
      setDownloadStatus(null);
      fetchSession(false);
    }
  }, [isOpen, fetchSession]);

  // Live 1-second expiry countdown
  useEffect(() => {
    if (!session || claimedDevice !== null || !isOpen) return;
    const updateRemaining = () => {
      setRemainingSeconds(Math.max(0, Math.floor((expiresAtLocal - Date.now()) / 1000)));
    };
    updateRemaining();
    const timer = setInterval(updateRemaining, 1000);
    return () => clearInterval(timer);
  }, [session, claimedDevice, isOpen, expiresAtLocal]);

  // Poll for device claim
  useEffect(() => {
    if (!session || claimedDevice !== null || !isOpen) return;

    let cancelled = false;
    const interval = setInterval(async () => {
      if (cancelled || inFlightRef.current) return;
      try {
        const status = await api.get<{
          claimed: boolean;
          claimed_by: string | null;
          expired: boolean;
          revoked?: boolean;
        }>(`/devices/pairing/status/${session.session_id}`);
        if (cancelled) return;
        if (status.claimed) {
          setClaimedDevice(status.claimed_by || '');
          onDevicePaired?.();
          setTimeout(() => {
            if (!cancelled) onClose();
          }, 1800);
        } else if (status.expired || status.revoked) {
          fetchSession(true);
        }
      } catch {
        // Ignore transient network errors while polling
      }
    }, 2000);

    return () => {
      cancelled = true;
      clearInterval(interval);
    };
  }, [session, claimedDevice, isOpen, onDevicePaired, onClose, fetchSession]);

  const primaryHubUrl =
    session?.hub_urls?.[0] || (typeof window !== 'undefined' ? window.location.origin : '');

  // Keep hub_urls in payload structure (verified by battle suite and multi-IP racing)
  const qrPayload = useMemo(() => {
    if (!session) return '';
    if (session.qr_payload) return session.qr_payload;
    return buildPairingQrPayload(
      {
        ...session,
        hub_urls: session.hub_urls && session.hub_urls.length > 0 ? session.hub_urls : [primaryHubUrl],
      },
      primaryHubUrl
    );
  }, [session, primaryHubUrl]);

  if (!isOpen) return null;

  const copyCode = async () => {
    if (!session?.pairing_code) return;
    try {
      await navigator.clipboard?.writeText(session.pairing_code);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Clipboard blocked on non-HTTPS LAN origins
    }
  };

  const handleDownloadPng = async () => {
    if (!svgRef.current || !session) return;
    const ok = await downloadQrPng(svgRef.current, `magida-pairing-${session.pairing_code}.png`);
    setDownloadStatus({ ok, text: ok ? t('qr.pngSaved') : t('qr.exportFailed') });
    setTimeout(() => setDownloadStatus(null), 2000);
  };

  const handleDownloadSvg = () => {
    if (!svgRef.current || !session) return;
    const ok = downloadQrSvg(svgRef.current, `magida-pairing-${session.pairing_code}.svg`);
    setDownloadStatus({ ok, text: ok ? t('qr.svgSaved') : t('qr.exportFailed') });
    setTimeout(() => setDownloadStatus(null), 2000);
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/65 backdrop-blur-sm flex items-center justify-center p-4 animate-fade-in">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="pairing-title"
        className="bg-white dark:bg-ink-950 border border-ink-200/80 dark:border-ink-800 rounded-3xl w-full max-w-md max-h-[92dvh] overflow-y-auto shadow-float p-6 relative"
      >
        <button
          type="button"
          onClick={onClose}
          aria-label={t('common.close')}
          className="absolute top-4 right-4 p-2 text-ink-400 hover:text-ink-600 rounded-full hover:bg-ink-100 dark:hover:bg-ink-900 transition-colors"
        >
          <X size={20} />
        </button>

        {claimedDevice !== null ? (
          <div className="py-10 flex flex-col items-center text-center animate-pop-in" role="status">
            <div className="w-16 h-16 rounded-full bg-success/15 text-success flex items-center justify-center mb-4">
              <CheckCircle2 size={40} />
            </div>
            <h3 className="text-2xl font-bold text-ink-900 dark:text-ink-50">{t('pairing.connected')}</h3>
            <p className="text-sm text-ink-500 mt-1.5">
              {t('pairing.deviceConnectedBody', { device: claimedDevice || t('pairing.unnamedDevice') })}
            </p>
          </div>
        ) : (
          <div className="flex flex-col items-center text-center">
            <div className="w-12 h-12 rounded-2xl bg-royal-100 dark:bg-royal-900/40 text-royal-600 dark:text-royal-400 flex items-center justify-center mb-3">
              <Smartphone size={24} strokeWidth={2.2} />
            </div>

            <h3 id="pairing-title" className="text-xl font-bold text-ink-900 dark:text-ink-50">
              {t('pairing.newDeviceTitle')}
            </h3>
            <p className="text-xs text-ink-500 max-w-xs mt-1">
              {t('pairing.newDeviceHint', { action: t('auth.connectToHub') })}
            </p>

            {loading ? (
              <div className="h-64 flex flex-col items-center justify-center">
                <Loader2 size={36} className="animate-spin text-royal-600 mb-3" />
                <span className="text-xs text-ink-500">{t('pairing.generating')}</span>
              </div>
            ) : error ? (
              <div className="h-64 flex flex-col items-center justify-center p-4">
                <p className="text-xs text-danger mb-4" role="alert">{t('pairing.generateFailed')}</p>
                <button type="button" onClick={() => fetchSession(false)} className="btn-secondary">
                  <RefreshCw size={14} /> {t('common.retry')}
                </button>
              </div>
            ) : session && qrPayload ? (
              <div className="w-full flex flex-col items-center my-4">
                {/* High-contrast QR Display with ISO standard quiet zone */}
                <div className="p-2 bg-white rounded-2xl shadow-md border border-ink-200 inline-flex items-center justify-center">
                  <QRCodeSVG
                    ref={svgRef}
                    value={qrPayload}
                    size={224}
                    level="M"
                    includeMargin={true}
                    marginSize={4}
                    bgColor={QR_BACKGROUND}
                    fgColor={QR_FOREGROUND}
                    title={t('pairing.qrTitle')}
                  />
                </div>

                {/* Export & Regenerate Controls */}
                <div className="mt-3 flex flex-wrap items-center justify-center gap-2">
                  <button
                    type="button"
                    onClick={handleDownloadPng}
                    aria-label={t('qr.downloadAs', { format: 'PNG' })}
                    className="btn-secondary text-[11px] !min-h-[34px] !py-1.5 !px-3"
                  >
                    <Download size={12} /> PNG
                  </button>
                  <button
                    type="button"
                    onClick={handleDownloadSvg}
                    aria-label={t('qr.downloadAs', { format: 'SVG' })}
                    className="btn-secondary text-[11px] !min-h-[34px] !py-1.5 !px-3"
                  >
                    <Download size={12} /> SVG
                  </button>
                  <button
                    type="button"
                    disabled={regenerating}
                    onClick={() => fetchSession(true)}
                    className="btn-secondary text-[11px] !min-h-[34px] !py-1.5 !px-3"
                    title={t('pairing.newCodeHint')}
                  >
                    <RefreshCw size={12} className={regenerating ? 'animate-spin' : ''} />
                    <span>{regenerating ? t('pairing.refreshing') : t('pairing.newCode')}</span>
                  </button>
                </div>

                {downloadStatus && (
                  <span
                    role="status"
                    className={`text-[11px] font-semibold mt-1.5 ${downloadStatus.ok ? 'text-success' : 'text-danger'}`}
                  >
                    {downloadStatus.text}
                  </span>
                )}

                {/* 6-Digit Backup Code */}
                <div className="mt-4 flex flex-col items-center">
                  <span className="text-[11px] font-semibold text-ink-500 mb-1">{t('pairing.orTypeCode')}</span>
                  <button
                    type="button"
                    onClick={copyCode}
                    aria-label={`${t('pairing.copyCode')}: ${session.pairing_code}`}
                    className="flex items-center gap-2 px-4 py-2 rounded-xl bg-ink-100 dark:bg-ink-900 border border-ink-200 dark:border-ink-800 cursor-pointer hover:border-royal-400 transition-colors"
                  >
                    <span className="text-2xl font-mono font-bold tracking-widest text-ink-900 dark:text-ink-50">
                      {session.pairing_code}
                    </span>
                    {copied ? <Check size={16} className="text-success" /> : <Copy size={16} className="text-ink-400" />}
                  </button>
                  {primaryHubUrl && (
                    <span className="text-[11px] tabular-nums text-ink-500 mt-1.5">
                      {t('pairing.hubAddress', { address: displayAddress(primaryHubUrl) })}
                    </span>
                  )}
                </div>

                <div className="flex items-center gap-2 mt-3 text-xs text-ink-500 font-medium" role="status">
                  <Loader2 size={13} className="animate-spin text-ink-400" />
                  {t('pairing.waiting')}
                </div>
              </div>
            ) : null}

            <div className="w-full pt-2 border-t border-ink-100 dark:border-ink-800/80 mt-2 flex items-center justify-between gap-3 text-[11px] text-ink-500">
              <span className="flex items-center gap-1">
                <ShieldCheck size={13} className="text-success shrink-0" /> {t('pairing.singleUse')}
              </span>
              <span className="flex items-center gap-1 tabular-nums">
                <Clock size={12} className="shrink-0" />
                {!session
                  ? t('pairing.validFor')
                  : remainingSeconds > 0
                    ? t('pairing.expiresIn', { time: formatCountdown(remainingSeconds) })
                    : t('pairing.expired')}
              </span>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
