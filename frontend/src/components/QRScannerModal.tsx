import React, { useCallback, useEffect, useRef, useState } from 'react';
import jsQR from 'jsqr';
import {
  X,
  QrCode,
  KeyRound,
  Loader2,
  AlertCircle,
  CheckCircle2,
  Camera,
  CameraOff,
  Server,
  Wifi,
  RefreshCw,
} from 'lucide-react';
import { completePairing, PairedStoreInfo } from '../lib/devicePairing';
import { getSavedServerUrl, normalizeServerUrl, setServerUrl } from '../lib/serverUrl';
import { discoverLocalHubs, DiscoveredHub } from '../lib/discovery';

export function QRScannerModal({
  isOpen,
  onClose,
  onSuccess,
}: {
  isOpen: boolean;
  onClose: () => void;
  onSuccess: (store: PairedStoreInfo) => void;
}) {
  const [tab, setTab] = useState<'qr' | 'code'>('qr');
  const [code, setCode] = useState('');
  const [hubAddress, setHubAddress] = useState(() => getSavedServerUrl() || '');
  const [showHubInput, setShowHubInput] = useState(false);
  const [discoveredHub, setDiscoveredHub] = useState<DiscoveredHub | null>(null);
  const [isScanningHubs, setIsScanningHubs] = useState(false);

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [successStore, setSuccessStore] = useState<PairedStoreInfo | null>(null);

  // Camera scanner refs
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const rafRef = useRef<number | null>(null);
  const [cameraActive, setCameraActive] = useState(false);

  const scanForHubs = useCallback(async () => {
    setIsScanningHubs(true);
    try {
      const hubs = await discoverLocalHubs();
      if (hubs.length > 0) {
        setDiscoveredHub(hubs[0]);
        if (!hubAddress) {
          setHubAddress(hubs[0].url);
        }
      }
    } catch {}
    setIsScanningHubs(false);
  }, [hubAddress]);

  useEffect(() => {
    if (isOpen) {
      scanForHubs();
    }
  }, [isOpen, scanForHubs]);

  const stopCamera = useCallback(() => {
    if (rafRef.current) cancelAnimationFrame(rafRef.current);
    rafRef.current = null;
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    setCameraActive(false);
  }, []);

  const handlePairingSuccess = (store: PairedStoreInfo) => {
    stopCamera();
    setSuccessStore(store);
    setTimeout(() => {
      onSuccess(store);
      onClose();
    }, 1200);
  };

  const handleProcessPayload = async (rawPayload: string, explicitHubUrl?: string) => {
    setError(null);
    setLoading(true);
    try {
      let payload: any = {};
      try {
        const parsed = JSON.parse(rawPayload);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          payload = parsed;
        } else {
          payload = { pairing_code: String(rawPayload || '').trim() };
        }
      } catch {
        payload = { pairing_code: String(rawPayload || '').trim() };
      }

      const targetHub =
        explicitHubUrl ||
        payload.hub_url ||
        payload.url ||
        hubAddress ||
        discoveredHub?.url;

      const targetHubs = Array.isArray(payload.hub_urls) ? payload.hub_urls : [];

      const res = await completePairing({
        hub_url: targetHub,
        hub_urls: targetHubs.length > 0 ? targetHubs : undefined,
        token: payload.token,
        pairing_code: payload.pairing_code || payload.code,
      });

      if (res.ok && res.store) {
        handlePairingSuccess(res.store);
      } else {
        setError(res.error || 'Pairing was rejected. Please check the code or scan again.');
      }
    } catch (err: any) {
      setError(err?.message || 'Connection failed');
    } finally {
      setLoading(false);
    }
  };

  // Start camera when QR tab is open
  useEffect(() => {
    if (!isOpen || tab !== 'qr' || successStore) {
      stopCamera();
      return;
    }

    let isCancelled = false;

    async function startCamera() {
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

        const hasBarcodeDetector = typeof window !== 'undefined' && 'BarcodeDetector' in window;
        const detector = hasBarcodeDetector
          ? new (window as any).BarcodeDetector({ formats: ['qr_code', 'code_128'] })
          : null;

        let lastScanTime = 0;

        const tick = async (now: number) => {
          if (isCancelled || !videoRef.current || videoRef.current.readyState < 2) {
            rafRef.current = requestAnimationFrame(tick);
            return;
          }

          // Throttle decoding to every 120ms to keep UI responsive
          if (now - lastScanTime > 120) {
            lastScanTime = now;
            const video = videoRef.current;

            // 1. Try native BarcodeDetector if available
            if (detector) {
              try {
                const found = await detector.detect(video);
                const val = found?.[0]?.rawValue?.trim();
                if (val && !isCancelled) {
                  navigator.vibrate?.(50);
                  await handleProcessPayload(val);
                  return;
                }
              } catch {}
            }

            // 2. Guaranteed jsQR fallback engine
            if (ctx && video.videoWidth > 0 && video.videoHeight > 0) {
              const width = Math.min(640, video.videoWidth);
              const height = Math.round((width / video.videoWidth) * video.videoHeight);
              canvas.width = width;
              canvas.height = height;
              ctx.drawImage(video, 0, 0, width, height);

              const imageData = ctx.getImageData(0, 0, width, height);
              const code = jsQR(imageData.data, imageData.width, imageData.height, {
                inversionAttempts: 'attemptBoth',
              });

              if (code && code.data && code.data.trim() && !isCancelled) {
                navigator.vibrate?.(50);
                await handleProcessPayload(code.data.trim());
                return;
              }
            }
          }

          rafRef.current = requestAnimationFrame(tick);
        };

        rafRef.current = requestAnimationFrame(tick);
      } catch (err) {
        console.warn('Camera access error:', err);
        setCameraActive(false);
      }
    }

    startCamera();
    return () => {
      isCancelled = true;
      stopCamera();
    };
  }, [isOpen, tab, successStore]);

  const handleManualCodeSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!code.trim()) return;
    await handleProcessPayload(code.trim().replace(/\s+/g, ''), hubAddress.trim() || undefined);
  };

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 bg-black/65 backdrop-blur-sm flex items-center justify-center p-4 animate-fade-in">
      <div className="bg-surface-card dark:bg-ink-950 border border-ink-200/80 dark:border-ink-800 rounded-3xl w-full max-w-sm overflow-hidden shadow-2xl p-6 relative">
        <button
          type="button"
          onClick={() => {
            stopCamera();
            onClose();
          }}
          className="absolute top-4 right-4 p-2 text-ink-400 hover:text-ink-600 rounded-full hover:bg-ink-100 dark:hover:bg-ink-900 transition-colors"
        >
          <X size={20} />
        </button>

        {successStore ? (
          <div className="py-8 flex flex-col items-center text-center animate-scale-in">
            <div className="w-16 h-16 rounded-full bg-success/15 text-success flex items-center justify-center mb-4">
              <CheckCircle2 size={36} />
            </div>
            <h3 className="text-xl font-bold text-ink-900 dark:text-ink-50">Device Connected!</h3>
            <p className="text-sm text-ink-500 mt-1">Paired with {successStore.name}</p>
          </div>
        ) : (
          <>
            <div className="text-center mb-4">
              <h3 className="text-lg font-bold text-ink-900 dark:text-ink-50">Connect to Store Hub</h3>
              <p className="text-xs text-ink-500 mt-1">
                Scan the QR code or enter the 6-digit code shown on the store computer.
              </p>
            </div>

            {/* Local Hub Discovery Status Pill */}
            {discoveredHub ? (
              <div className="mb-4 px-3 py-1.5 rounded-full bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 text-[11px] font-semibold text-emerald-700 dark:text-emerald-300 flex items-center justify-center gap-1.5">
                <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse" />
                <span>Found Hub: {discoveredHub.store_name} ({discoveredHub.url.replace(/^https?:\/\//, '')})</span>
              </div>
            ) : isScanningHubs ? (
              <div className="mb-4 px-3 py-1.5 rounded-full bg-ink-100 dark:bg-ink-900 text-[11px] font-medium text-ink-500 flex items-center justify-center gap-1.5">
                <Loader2 size={12} className="animate-spin" />
                <span>Searching local Wi-Fi for Store Hub...</span>
              </div>
            ) : null}

            {/* Tabs */}
            <div className="flex rounded-xl bg-ink-100 dark:bg-ink-900 p-1 mb-4">
              <button
                type="button"
                onClick={() => setTab('qr')}
                className={`flex-1 flex items-center justify-center gap-1.5 py-2 text-xs font-semibold rounded-lg transition-all ${
                  tab === 'qr'
                    ? 'bg-surface-card dark:bg-ink-800 text-royal-600 dark:text-royal-400 shadow-sm'
                    : 'text-ink-500 hover:text-ink-800'
                }`}
              >
                <QrCode size={15} />
                Scan QR
              </button>
              <button
                type="button"
                onClick={() => {
                  stopCamera();
                  setTab('code');
                }}
                className={`flex-1 flex items-center justify-center gap-1.5 py-2 text-xs font-semibold rounded-lg transition-all ${
                  tab === 'code'
                    ? 'bg-surface-card dark:bg-ink-800 text-royal-600 dark:text-royal-400 shadow-sm'
                    : 'text-ink-500 hover:text-ink-800'
                }`}
              >
                <KeyRound size={15} />
                6-Digit Code
              </button>
            </div>

            {error && (
              <div className="mb-4 p-3 rounded-2xl bg-rose-50 dark:bg-rose-950/50 border border-rose-200/60 dark:border-rose-800 text-rose-600 text-xs font-medium flex items-start gap-2 animate-shake">
                <AlertCircle size={16} className="shrink-0 mt-0.5" />
                <span className="leading-relaxed">{error}</span>
              </div>
            )}

            {tab === 'qr' ? (
              <div className="flex flex-col items-center">
                <div className="w-full aspect-square max-w-[240px] rounded-2xl bg-black overflow-hidden relative border-2 border-royal-500 flex items-center justify-center shadow-inner">
                  <video ref={videoRef} playsInline muted className="w-full h-full object-cover" />
                  <div className="absolute inset-0 border-2 border-dashed border-white/60 m-6 rounded-xl pointer-events-none animate-pulse" />
                  {!cameraActive && (
                    <div className="absolute inset-0 flex flex-col items-center justify-center bg-ink-900 text-ink-400 p-4 text-center">
                      <CameraOff size={28} className="mb-2" />
                      <p className="text-xs">Camera preview unavailable. Please use the 6-Digit Code tab.</p>
                    </div>
                  )}
                  {loading && (
                    <div className="absolute inset-0 bg-black/70 flex flex-col items-center justify-center text-white">
                      <Loader2 size={32} className="animate-spin text-royal-400 mb-2" />
                      <span className="text-xs font-medium">Connecting...</span>
                    </div>
                  )}
                </div>
                <p className="text-[11px] text-ink-400 text-center mt-3">
                  Point camera at the QR code in <strong>Admin → Connection Center</strong> on the store computer
                </p>
              </div>
            ) : (
              <form onSubmit={handleManualCodeSubmit} className="space-y-3.5">
                <div>
                  <label className="block text-xs font-semibold text-ink-600 dark:text-ink-300 mb-1.5 text-center">
                    Pairing Code
                  </label>
                  <input
                    type="text"
                    inputMode="numeric"
                    autoFocus
                    placeholder="e.g. 199312"
                    maxLength={10}
                    value={code}
                    onChange={(e) => setCode(e.target.value)}
                    className="w-full text-center tracking-widest text-2xl font-mono font-bold py-3 px-4 rounded-xl border border-ink-300 dark:border-ink-700 bg-surface dark:bg-ink-900 text-ink-900 dark:text-ink-50 focus:border-royal-500 focus:ring-2 focus:ring-royal-500/20 outline-none"
                  />
                </div>

                {/* Hub IP input (toggleable or auto-filled) */}
                <div className="pt-1">
                  <button
                    type="button"
                    onClick={() => setShowHubInput(!showHubInput)}
                    className="text-[11px] font-medium text-stone-500 hover:text-stone-800 dark:hover:text-stone-200 flex items-center justify-center gap-1 mx-auto"
                  >
                    <Server size={11} /> {showHubInput ? 'Hide Hub IP Address' : 'Specify Store Hub IP Address'}
                  </button>

                  {showHubInput && (
                    <div className="mt-2 space-y-1.5 animate-fade-in">
                      <div className="flex items-center justify-between text-[11px] text-ink-500">
                        <span>Store Computer IP:</span>
                        <button
                          type="button"
                          onClick={scanForHubs}
                          className="text-royal-600 font-semibold flex items-center gap-1 text-[11px]"
                        >
                          <RefreshCw size={10} className={isScanningHubs ? 'animate-spin' : ''} /> Rescan Wi-Fi
                        </button>
                      </div>
                      <input
                        type="text"
                        value={hubAddress}
                        onChange={(e) => setHubAddress(e.target.value)}
                        placeholder="e.g. 192.168.1.50:4000"
                        className="input text-xs py-2 font-mono text-center"
                      />
                    </div>
                  )}
                </div>

                <button
                  type="submit"
                  disabled={loading || !code.trim()}
                  className="btn-primary w-full py-3 rounded-xl text-sm font-semibold flex items-center justify-center gap-2"
                >
                  {loading && <Loader2 size={16} className="animate-spin" />}
                  Connect Device
                </button>
              </form>
            )}
          </>
        )}
      </div>
    </div>
  );
}
