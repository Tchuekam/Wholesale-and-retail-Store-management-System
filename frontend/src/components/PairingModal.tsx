import React, { useEffect, useState } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import { X, Loader2, CheckCircle2, ShieldCheck, Smartphone, RefreshCw, Copy, Check } from 'lucide-react';
import { api } from '../lib/api';

export function PairingModal({
  isOpen,
  onClose,
  onDevicePaired,
}: {
  isOpen: boolean;
  onClose: () => void;
  onDevicePaired?: () => void;
}) {
  const [session, setSession] = useState<{
    session_id: string;
    pairing_code: string;
    token: string;
    expires_at: string;
    store_id: number;
    hub_urls: string[];
  } | null>(null);

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [claimedDevice, setClaimedDevice] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const fetchSession = async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await api.post<any>('/devices/pairing/start');
      setSession(data);
    } catch (err: any) {
      setError(err?.message || 'Could not generate pairing session');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (isOpen) {
      setClaimedDevice(null);
      fetchSession();
    }
  }, [isOpen]);

  // Poll for device claim
  useEffect(() => {
    if (!session || claimedDevice || !isOpen) return;

    const interval = setInterval(async () => {
      try {
        const status = await api.get<{ claimed: boolean; claimed_by: string | null; expired: boolean }>(
          `/devices/pairing/status/${session.session_id}`
        );
        if (status.claimed) {
          setClaimedDevice(status.claimed_by || 'Device');
          onDevicePaired?.();
          setTimeout(() => {
            onClose();
          }, 1800);
        } else if (status.expired) {
          fetchSession();
        }
      } catch {}
    }, 2000);

    return () => clearInterval(interval);
  }, [session, claimedDevice, isOpen, onDevicePaired, onClose]);

  if (!isOpen) return null;

  const primaryHubUrl = session?.hub_urls?.[0] || (typeof window !== 'undefined' ? window.location.origin : '');

  const qrPayload = session
    ? JSON.stringify({
        hub_urls: session.hub_urls && session.hub_urls.length > 0 ? session.hub_urls : [primaryHubUrl],
        hub_url: primaryHubUrl,
        token: session.token,
        pairing_code: session.pairing_code,
        store_id: session.store_id,
      })
    : '';

  const copyCode = () => {
    if (session?.pairing_code) {
      navigator.clipboard?.writeText(session.pairing_code);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/65 backdrop-blur-sm flex items-center justify-center p-4 animate-fade-in">
      <div className="bg-surface-card dark:bg-ink-950 border border-ink-200/80 dark:border-ink-800 rounded-3xl w-full max-w-md overflow-hidden shadow-2xl p-6 relative">
        <button
          onClick={onClose}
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
                <button onClick={fetchSession} className="btn-secondary text-xs px-4 py-2 rounded-xl flex items-center gap-1.5">
                  <RefreshCw size={14} /> Try Again
                </button>
              </div>
            ) : session ? (
              <div className="w-full flex flex-col items-center my-4">
                {/* QR Display */}
                <div className="p-3 bg-white rounded-2xl shadow-md border border-ink-200">
                  <QRCodeSVG value={qrPayload} size={200} level="M" includeMargin={false} />
                </div>

                {/* 6-Digit Backup Code */}
                <div className="mt-4 flex flex-col items-center">
                  <span className="text-[11px] font-semibold text-ink-400 uppercase tracking-wider mb-1">
                    Or Enter Pairing Code
                  </span>
                  <div
                    onClick={copyCode}
                    className="flex items-center gap-2 px-4 py-2 rounded-xl bg-ink-100 dark:bg-ink-900 border border-ink-200 dark:border-ink-800 cursor-pointer hover:border-royal-400 transition-colors"
                  >
                    <span className="text-2xl font-mono font-bold tracking-widest text-ink-900 dark:text-ink-50">
                      {session.pairing_code}
                    </span>
                    {copied ? <Check size={16} className="text-success" /> : <Copy size={16} className="text-ink-400" />}
                  </div>
                  {primaryHubUrl && (
                    <span className="text-[10px] font-mono text-ink-400 mt-1.5">
                      Hub IP: {primaryHubUrl.replace(/^https?:\/\//, '')}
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
              <span>Valid for 10 minutes</span>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
