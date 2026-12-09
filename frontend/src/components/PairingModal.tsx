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
  const [session, setSession] = useState<PairingSessionData | null>(null);
  const [loading, setLoading] = useState(false);
  const [regenerating, setRegenerating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [claimedDevice, setClaimedDevice] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [downloadStatus, setDownloadStatus] = useState<string | null>(null);
  const [remainingSeconds, setRemainingSeconds] = useState<number>(0);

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
    setError(null);

    try {
      let data: PairingSessionData | null = null;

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
      setSession(data);
      const rem = Math.max(0, Math.floor((new Date(data.expires_at).getTime() - Date.now()) / 1000));
      setRemainingSeconds(rem);
    } catch (err: any) {
      if (!mountedRef.current) return;
      setError(err?.message || 'Could not generate pairing session');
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
      setError(null);
      setDownloadStatus(null);
      fetchSession(false);
    }
  }, [isOpen, fetchSession]);

  // Live 1-second expiry countdown
  useEffect(() => {
    if (!session || claimedDevice || !isOpen) return;
    const updateRemaining = () => {
      const rem = Math.max(0, Math.floor((new Date(session.expires_at).getTime() - Date.now()) / 1000));
      setRemainingSeconds(rem);
    };
    updateRemaining();
    const timer = setInterval(updateRemaining, 1000);
    return () => clearInterval(timer);
  }, [session, claimedDevice, isOpen]);

  // Poll for device claim
  useEffect(() => {
    if (!session || claimedDevice || !isOpen) return;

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
          setClaimedDevice(status.claimed_by || 'Device');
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
    setDownloadStatus(ok ? 'PNG saved' : 'PNG export failed');
    setTimeout(() => setDownloadStatus(null), 2000);
  };

  const handleDownloadSvg = () => {
    if (!svgRef.current || !session) return;
    const ok = downloadQrSvg(svgRef.current, `magida-pairing-${session.pairing_code}.svg`);
    setDownloadStatus(ok ? 'SVG saved' : 'SVG export failed');
    setTimeout(() => setDownloadStatus(null), 2000);
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/65 backdrop-blur-sm flex items-center justify-center p-4 animate-fade-in">
      <div className="bg-surface-card dark:bg-ink-950 border border-ink-200/80 dark:border-ink-800 rounded-3xl w-full max-w-md max-h-[92vh] overflow-y-auto shadow-2xl p-6 relative">
        <button
          type="button"
          onClick={onClose}
          aria-label="Close"
          className="absolute top-4 right-4 p-2 text-ink-400 hover:text-ink-600 rounded-full hover:bg-ink-100 dark:hover:bg-ink-900 transition-colors"
        >
          <X size={20} />
        </button>

        {claimedDevice ? (
          <div className="py-10 flex flex-col items-center text-center animate-scale-in">
            <div className="w-18 h-18 rounded-full bg-success/15 text-success flex items-center justify-center mb-4">
              <CheckCircle2 size={44} />
            </div>
            <h3 className="text-2xl font-bold text-ink-900 dark:text-ink-50">Device Connected!</h3>
            <p className="text-sm text-ink-500 mt-1.5">New till is now registered and ready to sell.</p>
          </div>
        ) : (
          <div className="flex flex-col items-center text-center">
            <div className="w-12 h-12 rounded-2xl bg-royal-100 dark:bg-royal-950/60 text-royal-600 dark:text-royal-400 flex items-center justify-center mb-3">
              <Smartphone size={24} strokeWidth={2.2} />
            </div>

            <h3 className="text-xl font-bold text-ink-900 dark:text-ink-50">Connect a New Device</h3>
            <p className="text-xs text-ink-500 max-w-xs mt-1">
              Open Magida on the cashier phone or tablet and scan this code to connect instantly.
            </p>

            {loading ? (
              <div className="h-64 flex flex-col items-center justify-center">
                <Loader2 size={36} className="animate-spin text-royal-600 mb-3" />
                <span className="text-xs text-ink-400">Generating secure connection code...</span>
              </div>
            ) : error ? (
              <div className="h-64 flex flex-col items-center justify-center p-4">
                <p className="text-xs text-danger mb-4">{error}</p>
                <button
                  type="button"
                  onClick={() => fetchSession(false)}
                  className="btn-secondary text-xs px-4 py-2 rounded-xl flex items-center gap-1.5"
                >
                  <RefreshCw size={14} /> Try Again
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
                    title="Magida device pairing QR code"
                  />
                </div>

                {/* Export & Regenerate Controls */}
                <div className="mt-3 flex flex-wrap items-center justify-center gap-2">
                  <button
                    type="button"
                    onClick={handleDownloadPng}
                    className="btn-secondary text-[11px] !py-1.5 !px-3 rounded-xl flex items-center gap-1"
                  >
                    <Download size={12} /> PNG
                  </button>
                  <button
                    type="button"
                    onClick={handleDownloadSvg}
                    className="btn-secondary text-[11px] !py-1.5 !px-3 rounded-xl flex items-center gap-1"
                  >
                    <Download size={12} /> SVG
                  </button>
                  <button
                    type="button"
                    disabled={regenerating}
                    onClick={() => fetchSession(true)}
                    className="btn-secondary text-[11px] !py-1.5 !px-3 rounded-xl flex items-center gap-1"
                    title="Revoke this QR code and generate a new one"
                  >
                    <RefreshCw size={12} className={regenerating ? 'animate-spin' : ''} />
                    <span>{regenerating ? 'Refreshing...' : 'New Code'}</span>
                  </button>
                </div>

                {downloadStatus && (
                  <span className="text-[11px] font-semibold text-emerald-600 mt-1.5">{downloadStatus}</span>
                )}

                {/* 6-Digit Backup Code */}
                <div className="mt-4 flex flex-col items-center">
                  <span className="text-[11px] font-semibold text-ink-400 uppercase tracking-wider mb-1">
                    Or Enter Pairing Code
                  </span>
                  <button
                    type="button"
                    onClick={copyCode}
                    className="flex items-center gap-2 px-4 py-2 rounded-xl bg-ink-100 dark:bg-ink-900 border border-ink-200 dark:border-ink-800 cursor-pointer hover:border-royal-400 transition-colors"
                  >
                    <span className="text-2xl font-mono font-bold tracking-widest text-ink-900 dark:text-ink-50">
                      {session.pairing_code}
                    </span>
                    {copied ? <Check size={16} className="text-success" /> : <Copy size={16} className="text-ink-400" />}
                  </button>
                  {primaryHubUrl && (
                    <span className="text-[10px] font-mono text-ink-400 mt-1.5">
                      Hub: {primaryHubUrl.replace(/^https?:\/\//, '')}
                    </span>
                  )}
                </div>

                <div className="flex items-center gap-2 mt-3 text-xs text-ink-500 font-medium animate-pulse">
                  <div className="w-2 h-2 rounded-full bg-emerald-500" />
                  Waiting for device to connect...
                </div>
              </div>
            ) : null}

            <div className="w-full pt-2 border-t border-ink-100 dark:border-ink-800/80 mt-2 flex items-center justify-between text-[11px] text-ink-400">
              <span className="flex items-center gap-1">
                <ShieldCheck size={13} className="text-success" /> Encrypted & Single-Use
              </span>
              <span className="flex items-center gap-1 font-mono">
                <Clock size={12} />
                {session ? `Expires in ${formatCountdown(remainingSeconds)}` : 'Valid for 10 minutes'}
              </span>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
