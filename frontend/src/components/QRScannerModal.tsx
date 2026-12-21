import React, { useCallback, useEffect, useRef, useState } from 'react';
import jsQR from 'jsqr';
import {
  X,
  QrCode,
  KeyRound,
  Loader2,
  AlertCircle,
  CheckCircle2,
  CameraOff,
  Server,
  RefreshCw,
  Upload,
} from 'lucide-react';
import { completePairing, PairedStoreInfo, PairingResult } from '../lib/devicePairing';
import { getSavedServerUrl } from '../lib/serverUrl';
import { discoverLocalHubs, DiscoveredHub } from '../lib/discovery';
import { decodeQrImageFile, parsePairingQrPayload, PairingQrErrorCode } from '../lib/qr';
import { useT, type Translate, type TranslationKey } from '../lib/i18n';

/** "http://192.168.1.50:4000/api" → "192.168.1.50:4000" for people to read. */
function displayAddress(address?: string): string {
  return (address ?? '').replace(/^https?:\/\//i, '').replace(/\/api\/?$/i, '') || '—';
}

function qrProblemMessage(code: PairingQrErrorCode, t: Translate): string {
  switch (code) {
    case 'empty':
      return t('pairing.errEmpty');
    case 'corrupted':
      return t('pairing.errCorrupted');
    case 'not-pairing':
    case 'too-large':
      return t('pairing.errNotPairing', { place: t('nav.devices') });
    default:
      return t('pairing.errUnrecognized');
  }
}

function pairingFailureMessage(result: PairingResult, t: Translate): string {
  switch (result.code) {
    case 'hub-not-found':
      return t('pairing.errHubNotFound');
    case 'timeout':
      return t('pairing.errTimeout');
    case 'unreachable':
      return t('pairing.errUnreachable', { address: displayAddress(result.address) });
    case 'bad-response':
      return t('pairing.errBadResponse');
    case 'invalid-code':
      return t('pairing.errInvalidCode');
    case 'rate-limited':
      return t('pairing.errRateLimited');
    case 'rejected':
      return t('pairing.errRejected');
    default:
      return t('pairing.errFailed');
  }
}

export function QRScannerModal({
  isOpen,
  onClose,
  onSuccess,
}: {
  isOpen: boolean;
  onClose: () => void;
  onSuccess: (store: PairedStoreInfo) => void;
}) {
  const t = useT();
  const [tab, setTab] = useState<'qr' | 'code'>('qr');
  const [code, setCode] = useState('');
  const [hubAddress, setHubAddress] = useState(() => getSavedServerUrl() || '');
  const [showHubInput, setShowHubInput] = useState(false);
  const [discoveredHub, setDiscoveredHub] = useState<DiscoveredHub | null>(null);
  const [isScanningHubs, setIsScanningHubs] = useState(false);

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [cameraError, setCameraError] = useState<TranslationKey | null>(null);
  const [successStore, setSuccessStore] = useState<PairedStoreInfo | null>(null);

  // Camera scanner refs
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const rafRef = useRef<number | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const processingRef = useRef(false);
  const lastFailedScanRef = useRef<{ raw: string; at: number }>({ raw: '', at: 0 });
  const [cameraActive, setCameraActive] = useState(false);

  const stopCamera = useCallback(() => {
    if (rafRef.current) cancelAnimationFrame(rafRef.current);
    rafRef.current = null;
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    setCameraActive(false);
  }, []);

  const scanForHubs = useCallback(async () => {
    setIsScanningHubs(true);
    try {
      const hubs = await discoverLocalHubs();
      if (hubs.length > 0) {
        setDiscoveredHub(hubs[0]);
        setHubAddress((prev) => prev || hubs[0].url);
      }
    } catch {
      // LAN scan is best-effort
    }
    setIsScanningHubs(false);
  }, []);

  // Reset modal state cleanly every time it opens
  useEffect(() => {
    if (isOpen) {
      setSuccessStore(null);
      setError(null);
      setCameraError(null);
      setCode('');
      setLoading(false);
      processingRef.current = false;
      lastFailedScanRef.current = { raw: '', at: 0 };
      scanForHubs();
    } else {
      stopCamera();
    }
  }, [isOpen, scanForHubs, stopCamera]);

  const handlePairingSuccess = useCallback(
    (store: PairedStoreInfo) => {
      stopCamera();
      setSuccessStore(store);
      setTimeout(() => {
        onSuccess(store);
        onClose();
      }, 1200);
    },
    [stopCamera, onSuccess, onClose]
  );

  const handleProcessPayload = useCallback(
    async (rawPayload: string, explicitHubUrl?: string): Promise<boolean> => {
      if (processingRef.current) return false;

      const parsed = parsePairingQrPayload(rawPayload);
      if (!parsed.ok) {
        setError(qrProblemMessage(parsed.code, t));
        return false;
      }

      processingRef.current = true;
      setError(null);
      setLoading(true);
      try {
        const targetHub = explicitHubUrl || parsed.hub_url || hubAddress || discoveredHub?.url;
        const targetHubs = parsed.hub_urls.length > 0 ? parsed.hub_urls : undefined;

        const res = await completePairing({
          hub_url: targetHub,
          hub_urls: targetHubs,
          token: parsed.token,
          pairing_code: parsed.pairing_code,
        });

        if (res.ok && res.store) {
          handlePairingSuccess(res.store);
          return true;
        }
        if (res.error) console.warn('Pairing failed:', res.code, res.error);
        setError(pairingFailureMessage(res, t));
        return false;
      } catch (err) {
        console.warn('Pairing failed:', err);
        setError(t('pairing.errFailed'));
        return false;
      } finally {
        processingRef.current = false;
        setLoading(false);
      }
    },
    [hubAddress, discoveredHub, handlePairingSuccess, t]
  );

  // Keep a ref to the latest handler so the camera RAF loop never uses stale closures
  const processPayloadRef = useRef(handleProcessPayload);
  useEffect(() => {
    processPayloadRef.current = handleProcessPayload;
  }, [handleProcessPayload]);

  // Start camera when QR tab is open
  useEffect(() => {
    if (!isOpen || tab !== 'qr' || successStore) {
      stopCamera();
      return;
    }

    let isCancelled = false;

    async function startCamera() {
      setCameraError(null);
      if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== 'function') {
        setCameraActive(false);
        setCameraError('pairing.cameraNeedsHttps');
        return;
      }

      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: 'environment', width: { ideal: 1280 }, height: { ideal: 720 } },
        });
        if (isCancelled) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        streamRef.current = stream;
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          await videoRef.current.play();
          setCameraActive(true);
        }

        if (!canvasRef.current) {
          canvasRef.current = document.createElement('canvas');
        }
        const canvas = canvasRef.current;
        const ctx = canvas.getContext('2d', { willReadFrequently: true });

        // Safely probe native BarcodeDetector; never let an unsupported format kill jsQR
        let detector: any = null;
        if (typeof window !== 'undefined' && 'BarcodeDetector' in window) {
          try {
            detector = new (window as any).BarcodeDetector({ formats: ['qr_code'] });
          } catch {
            detector = null;
          }
        }

        let lastScanTime = 0;

        const handleCandidate = async (raw: string): Promise<boolean> => {
          const nowTs = Date.now();
          if (
            lastFailedScanRef.current.raw === raw &&
            nowTs - lastFailedScanRef.current.at < 2500
          ) {
            return false;
          }
          navigator.vibrate?.(50);
          const ok = await processPayloadRef.current(raw);
          if (!ok) {
            lastFailedScanRef.current = { raw, at: Date.now() };
          }
          return ok;
        };

        const tick = async (now: number) => {
          if (isCancelled) return;
          if (!videoRef.current || videoRef.current.readyState < 2 || processingRef.current) {
            rafRef.current = requestAnimationFrame(tick);
            return;
          }

          // Throttle decoding to every 120ms to keep UI smooth
          if (now - lastScanTime > 120) {
            lastScanTime = now;
            const video = videoRef.current;

            // 1. Try native BarcodeDetector if available
            if (detector) {
              try {
                const found = await detector.detect(video);
                const val = found?.[0]?.rawValue?.trim();
                if (val && !isCancelled) {
                  const ok = await handleCandidate(val);
                  if (ok || isCancelled) return;
                }
              } catch {
                // Fall through to jsQR
              }
            }

            // 2. Guaranteed jsQR software decoder fallback
            if (ctx && video.videoWidth > 0 && video.videoHeight > 0 && !processingRef.current) {
              const width = Math.min(800, video.videoWidth);
              const height = Math.round((width / video.videoWidth) * video.videoHeight);
              canvas.width = width;
              canvas.height = height;
              ctx.drawImage(video, 0, 0, width, height);

              const imageData = ctx.getImageData(0, 0, width, height);
              const decoded = jsQR(imageData.data, imageData.width, imageData.height, {
                inversionAttempts: 'attemptBoth',
              });

              if (decoded && decoded.data && decoded.data.trim() && !isCancelled) {
                const ok = await handleCandidate(decoded.data.trim());
                if (ok || isCancelled) return;
              }
            }
          }

          if (!isCancelled) {
            rafRef.current = requestAnimationFrame(tick);
          }
        };

        rafRef.current = requestAnimationFrame(tick);
      } catch (err: any) {
        if (isCancelled) return;
        setCameraActive(false);
        setCameraError(err?.name === 'NotAllowedError' ? 'pairing.cameraDenied' : 'pairing.cameraUnavailable');
      }
    }

    startCamera();
    return () => {
      isCancelled = true;
      stopCamera();
    };
  }, [isOpen, tab, successStore, stopCamera]);

  const handleQrImageUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (fileInputRef.current) fileInputRef.current.value = '';
    if (!file) return;

    setError(null);
    setLoading(true);
    try {
      const decoded = await decodeQrImageFile(file);
      if (!decoded) {
        setError(t('pairing.noQrInImage'));
        setLoading(false);
        return;
      }
      setLoading(false);
      await handleProcessPayload(decoded);
    } catch {
      setError(t('pairing.imageUnreadable'));
      setLoading(false);
    }
  };

  const handleManualCodeSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!code.trim()) return;
    await handleProcessPayload(code.trim().replace(/\s+/g, ''), hubAddress.trim() || undefined);
  };

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 bg-black/65 backdrop-blur-sm flex items-center justify-center p-4 animate-fade-in">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="pair-scan-title"
        className="bg-white dark:bg-ink-950 border border-ink-200/80 dark:border-ink-800 rounded-3xl w-full max-w-sm max-h-[92dvh] overflow-y-auto shadow-float p-6 relative"
      >
        <button
          type="button"
          onClick={() => {
            stopCamera();
            onClose();
          }}
          aria-label={t('common.close')}
          className="absolute top-4 right-4 p-2 text-ink-400 hover:text-ink-600 rounded-full hover:bg-ink-100 dark:hover:bg-ink-900 transition-colors"
        >
          <X size={20} />
        </button>

        {successStore ? (
          <div className="py-8 flex flex-col items-center text-center animate-pop-in" role="status">
            <div className="w-16 h-16 rounded-full bg-success/15 text-success flex items-center justify-center mb-4">
              <CheckCircle2 size={36} />
            </div>
            <h3 className="text-xl font-bold text-ink-900 dark:text-ink-50">{t('pairing.connected')}</h3>
            <p className="text-sm text-ink-500 mt-1">{t('pairing.connectedTo', { name: successStore.name })}</p>
          </div>
        ) : (
          <>
            <div className="text-center mb-4">
              <h3 id="pair-scan-title" className="text-lg font-bold text-ink-900 dark:text-ink-50 pr-8">
                {t('auth.connectToHub')}
              </h3>
              <p className="text-xs text-ink-500 mt-1">{t('pairing.connectHint')}</p>
            </div>

            {/* Local Hub Discovery Status Pill */}
            {discoveredHub ? (
              <div className="mb-4 px-3 py-1.5 rounded-full bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 text-[11px] font-semibold text-emerald-700 dark:text-emerald-300 flex items-center justify-center gap-1.5">
                <span className="w-2 h-2 rounded-full bg-emerald-500 shrink-0" />
                <span className="truncate">
                  {t('pairing.foundHub', { name: discoveredHub.store_name, address: displayAddress(discoveredHub.url) })}
                </span>
              </div>
            ) : isScanningHubs ? (
              <div className="mb-4 px-3 py-1.5 rounded-full bg-ink-100 dark:bg-ink-900 text-[11px] font-medium text-ink-500 flex items-center justify-center gap-1.5">
                <Loader2 size={12} className="animate-spin" />
                <span>{t('pairing.searchingHub')}</span>
              </div>
            ) : null}

            {/* Tabs */}
            <div className="flex rounded-xl bg-ink-100 dark:bg-ink-900 p-1 mb-4" role="tablist">
              <button
                type="button"
                role="tab"
                aria-selected={tab === 'qr'}
                onClick={() => {
                  setError(null);
                  setTab('qr');
                }}
                className={`flex-1 flex items-center justify-center gap-1.5 py-2 text-xs font-semibold rounded-lg transition-all ${
                  tab === 'qr'
                    ? 'bg-white dark:bg-ink-800 text-royal-600 dark:text-royal-400 shadow-sm'
                    : 'text-ink-500 hover:text-ink-800'
                }`}
              >
                <QrCode size={15} />
                {t('pairing.tabScan')}
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={tab === 'code'}
                onClick={() => {
                  stopCamera();
                  setError(null);
                  setTab('code');
                }}
                className={`flex-1 flex items-center justify-center gap-1.5 py-2 text-xs font-semibold rounded-lg transition-all ${
                  tab === 'code'
                    ? 'bg-white dark:bg-ink-800 text-royal-600 dark:text-royal-400 shadow-sm'
                    : 'text-ink-500 hover:text-ink-800'
                }`}
              >
                <KeyRound size={15} />
                {t('pairing.tabCode')}
              </button>
            </div>

            {error && (
              <div
                role="alert"
                className="mb-4 p-3 rounded-2xl bg-rose-50 dark:bg-rose-950/50 border border-rose-200/60 dark:border-rose-800 text-rose-700 text-xs font-medium flex items-start gap-2"
              >
                <AlertCircle size={16} className="shrink-0 mt-0.5" />
                <span className="leading-relaxed">{error}</span>
              </div>
            )}

            {tab === 'qr' ? (
              <div className="flex flex-col items-center">
                <div className="w-full aspect-square max-w-[240px] rounded-2xl bg-black overflow-hidden relative border-2 border-royal-500 flex items-center justify-center shadow-inner">
                  <video ref={videoRef} playsInline muted className="w-full h-full object-cover" />
                  <div className="absolute inset-0 border-2 border-dashed border-white/60 m-6 rounded-xl pointer-events-none" />
                  {!cameraActive && (
                    <div className="absolute inset-0 flex flex-col items-center justify-center bg-ink-900 text-ink-300 p-4 text-center">
                      <CameraOff size={28} className="mb-2" />
                      <p className="text-xs leading-relaxed">
                        {cameraError ? t(cameraError) : t('pairing.cameraStarting')}
                      </p>
                    </div>
                  )}
                  {loading && (
                    <div className="absolute inset-0 bg-black/70 flex flex-col items-center justify-center text-white">
                      <Loader2 size={32} className="animate-spin text-royal-400 mb-2" />
                      <span className="text-xs font-medium">{t('pairing.connecting')}</span>
                    </div>
                  )}
                </div>

                {/* Upload QR Image fallback (works on HTTP LAN & devices without camera) */}
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  onChange={handleQrImageUpload}
                  className="hidden"
                  aria-hidden="true"
                  tabIndex={-1}
                />
                <button
                  type="button"
                  disabled={loading}
                  onClick={() => fileInputRef.current?.click()}
                  className="mt-3 btn-secondary"
                >
                  <Upload size={14} />
                  <span>{t('pairing.uploadQr')}</span>
                </button>

                <p className="text-[11px] text-ink-500 text-center mt-2.5">
                  {t('pairing.scanWhere', { place: t('nav.devices') })}
                </p>
              </div>
            ) : (
              <form onSubmit={handleManualCodeSubmit} className="space-y-3.5">
                <div>
                  <label
                    htmlFor="pair-code"
                    className="block text-xs font-semibold text-ink-600 dark:text-ink-300 mb-1.5 text-center"
                  >
                    {t('pairing.codeLabel')}
                  </label>
                  <input
                    id="pair-code"
                    type="text"
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    autoFocus
                    placeholder={t('pairing.codePlaceholder')}
                    maxLength={10}
                    value={code}
                    onChange={(e) => setCode(e.target.value)}
                    className="w-full text-center tracking-widest text-2xl font-mono font-bold py-3 px-4 rounded-xl border border-ink-300 dark:border-ink-700 bg-white dark:bg-ink-900 text-ink-900 dark:text-ink-50 focus:border-royal-500 focus:ring-2 focus:ring-royal-500/20 outline-none"
                  />
                </div>

                {/* Hub IP input (toggleable or auto-filled) */}
                <div className="pt-1">
                  <button
                    type="button"
                    onClick={() => setShowHubInput(!showHubInput)}
                    aria-expanded={showHubInput}
                    className="text-[11px] font-medium text-stone-500 hover:text-stone-800 dark:hover:text-stone-200 flex items-center justify-center gap-1 mx-auto min-h-[32px]"
                  >
                    <Server size={11} /> {showHubInput ? t('pairing.hideHubAddress') : t('pairing.showHubAddress')}
                  </button>

                  {showHubInput && (
                    <div className="mt-2 space-y-1.5 animate-fade-in">
                      <div className="flex items-center justify-between text-[11px] text-ink-500">
                        <label htmlFor="pair-hub-address">{t('pairing.hubAddressLabel')}</label>
                        <button
                          type="button"
                          onClick={scanForHubs}
                          className="text-royal-600 font-semibold flex items-center gap-1 text-[11px]"
                        >
                          <RefreshCw size={10} className={isScanningHubs ? 'animate-spin' : ''} /> {t('pairing.rescan')}
                        </button>
                      </div>
                      <input
                        id="pair-hub-address"
                        type="text"
                        inputMode="url"
                        autoCapitalize="off"
                        autoCorrect="off"
                        spellCheck={false}
                        value={hubAddress}
                        onChange={(e) => setHubAddress(e.target.value)}
                        placeholder="192.168.1.50:4000"
                        className="input text-xs py-2 font-mono text-center"
                      />
                    </div>
                  )}
                </div>

                <button
                  type="submit"
                  disabled={loading || !code.trim()}
                  className="btn-primary w-full !py-3 text-sm"
                >
                  {loading && <Loader2 size={16} className="animate-spin" />}
                  {t('pairing.connectDevice')}
                </button>
              </form>
            )}
          </>
        )}
      </div>
    </div>
  );
}
