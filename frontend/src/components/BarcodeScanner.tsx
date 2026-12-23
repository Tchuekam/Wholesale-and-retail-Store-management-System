import React, { useCallback, useEffect, useRef, useState } from 'react';
import { X, Camera, CameraOff, Check, Loader2, ScanLine, Zap, ZapOff } from 'lucide-react';
import { Card, EmptyState } from './ui/Surface';
import { useT, type TranslationKey } from '../lib/i18n';

/**
 * Camera barcode scanning via the platform's own BarcodeDetector.
 *
 * Chrome on Android — the overwhelmingly common phone in this market — ships a
 * hardware-accelerated detector, so this costs nothing in bundle size and beats
 * a WASM decoder on battery and speed. Where it is missing (iOS Safari, Firefox)
 * the sheet says so plainly and the seller falls back to a USB/Bluetooth scanner
 * or typing, both of which already work.
 */

const FORMATS = ['ean_13', 'ean_8', 'upc_a', 'upc_e', 'code_128', 'code_39', 'itf'];

/** Detector support has to be probed, not assumed — it is Chromium-only today. */
export function scannerSupported(): boolean {
  return typeof window !== 'undefined' && 'BarcodeDetector' in window;
}

type Phase = 'starting' | 'scanning' | 'denied' | 'unavailable' | 'error';

export function BarcodeScanner({
  onDetected,
  onClose,
}: {
  /** Return true to keep the camera open for another scan. */
  onDetected: (code: string) => boolean | void;
  onClose: () => void;
}) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const rafRef = useRef<number | null>(null);
  const lastHit = useRef<{ code: string; at: number }>({ code: '', at: 0 });

  const [phase, setPhase] = useState<Phase>('starting');
  const t = useT();
  const [problem, setProblem] = useState<TranslationKey>('scan.startFailed');
  const [torchOn, setTorchOn] = useState(false);
  const [torchAvailable, setTorchAvailable] = useState(false);
  const [lastCode, setLastCode] = useState<string | null>(null);

  const onDetectedRef = useRef(onDetected);
  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onDetectedRef.current = onDetected;
  }, [onDetected]);
  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  const stop = useCallback(() => {
    if (rafRef.current) cancelAnimationFrame(rafRef.current);
    rafRef.current = null;
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
  }, []);

  useEffect(() => {
    let cancelled = false;

    async function start() {
      if (!scannerSupported()) {
        setPhase('unavailable');
        return;
      }
      if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== 'function') {
        setPhase('unavailable');
        return;
      }
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: 'environment', width: { ideal: 1280 }, height: { ideal: 720 } },
        });
        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        streamRef.current = stream;

        const video = videoRef.current;
        if (!video) return;
        video.srcObject = stream;
        await video.play();

        const track = stream.getVideoTracks()[0];
        // Torch is a huge win in a dim shop, but is not universally exposed.
        setTorchAvailable(Boolean((track.getCapabilities?.() as any)?.torch));

        let detector: any;
        try {
          // @ts-expect-error — BarcodeDetector is not in the DOM lib yet.
          detector = new window.BarcodeDetector({ formats: FORMATS });
        } catch {
          stop();
          setPhase('unavailable');
          return;
        }
        setPhase('scanning');

        const tick = async () => {
          if (cancelled || !videoRef.current) return;
          try {
            const found = await detector.detect(videoRef.current);
            const code = found?.[0]?.rawValue?.trim();
            if (code) {
              const now = Date.now();
              // The camera reads the same label many times a second; only act on
              // a code once, unless the seller deliberately re-scans it later.
              const isRepeat = code === lastHit.current.code && now - lastHit.current.at < 2000;
              if (!isRepeat) {
                lastHit.current = { code, at: now };
                setLastCode(code);
                navigator.vibrate?.(40);
                const keepOpen = onDetectedRef.current(code);
                if (!keepOpen) {
                  stop();
                  onCloseRef.current();
                  return;
                }
              }
            }
          } catch {
            // A single failed frame is normal; keep scanning.
          }
          if (!cancelled) {
            rafRef.current = requestAnimationFrame(tick);
          }
        };
        rafRef.current = requestAnimationFrame(tick);
      } catch (err: any) {
        stop();
        if (cancelled) return;
        if (err?.name === 'NotAllowedError' || err?.name === 'SecurityError') {
          setPhase('denied');
        } else {
          // The browser's own message is English and technical; say what the
          // cashier can do about it instead.
          console.warn('Camera start failed', err);
          setPhase('error');
          setProblem(
            err?.name === 'NotFoundError' || err?.name === 'OverconstrainedError'
              ? 'scan.noCamera'
              : err?.name === 'NotReadableError'
                ? 'scan.cameraBusy'
                : 'scan.startFailed'
          );
        }
      }
    }

    start();
    return () => {
      cancelled = true;
      stop();
    };
  }, [stop]);

  async function toggleTorch() {
    const track = streamRef.current?.getVideoTracks()[0];
    if (!track) return;
    try {
      await track.applyConstraints({ advanced: [{ torch: !torchOn } as any] });
      setTorchOn((v) => !v);
    } catch {
      setTorchAvailable(false);
    }
  }

  function handleClose() {
    stop();
    onClose();
  }

  return (
    <div className="fixed inset-0 z-[80] bg-ink-900 overflow-hidden animate-fade-in">
      {/* The sweep is the only motion unique to this overlay, so it stays with it
          instead of entering the shared token sheet. */}
      <style>{`
        @keyframes scanner-sweep {
          from { transform: translate3d(0, 0, 0); }
          to   { transform: translate3d(0, calc(100% - 2px), 0); }
        }
      `}</style>

      {/* Mounted in every phase — start-up attaches the stream to this element
          before any phase has settled. */}
      <video ref={videoRef} playsInline muted className="absolute inset-0 w-full h-full object-cover" />

      {phase === 'scanning' && (
        <>
          <div className="absolute inset-0 z-10 flex items-center justify-center px-8">
            {/* One huge spread shadow paints the entire dimmed surround, so the
                clear window and its mask can never drift apart. */}
            <div
              className="relative w-full max-w-[19rem] aspect-[5/3] rounded-3xl animate-pop-in"
              style={{ boxShadow: '0 0 0 100vmax rgba(9, 13, 28, 0.64)' }}
            >
              <div className="absolute inset-0 rounded-3xl ring-1 ring-inset ring-white/25" />

              {/* Corners carry a shadow because white brackets vanish against
                  white packaging. */}
              <div
                aria-hidden="true"
                className="absolute inset-0 text-white"
                style={{ filter: 'drop-shadow(0 1px 4px rgba(9, 13, 28, 0.5))' }}
              >
                <span className="absolute top-0 left-0 w-9 h-9 border-t-[3px] border-l-[3px] border-current rounded-tl-3xl" />
                <span className="absolute top-0 right-0 w-9 h-9 border-t-[3px] border-r-[3px] border-current rounded-tr-3xl" />
                <span className="absolute bottom-0 left-0 w-9 h-9 border-b-[3px] border-l-[3px] border-current rounded-bl-3xl" />
                <span className="absolute bottom-0 right-0 w-9 h-9 border-b-[3px] border-r-[3px] border-current rounded-br-3xl" />
              </div>

              <div aria-hidden="true" className="absolute inset-x-6 inset-y-0 overflow-hidden">
                <div
                  className="h-full"
                  style={{ animation: 'scanner-sweep 2.4s cubic-bezier(0.45, 0, 0.55, 1) infinite alternate' }}
                >
                  <div
                    className="h-0.5 rounded-full bg-gradient-to-r from-transparent via-white to-transparent"
                    style={{ boxShadow: '0 0 12px 1px rgba(147, 176, 255, 0.8)' }}
                  />
                </div>
              </div>
            </div>
          </div>

          <div className="absolute inset-x-0 bottom-0 z-20 pb-safe">
            <div className="px-6 pb-5 flex flex-col items-center gap-3">
              <p className="text-white/75 text-sm font-medium text-center">{t('scan.aim')}</p>
              {lastCode && (
                <div
                  key={lastCode}
                  className="glass rounded-2xl pl-2 pr-4 py-2 inline-flex items-center gap-2.5 max-w-full animate-pop-in"
                >
                  <span className="w-7 h-7 rounded-xl bg-royal-50 text-royal-600 flex items-center justify-center shrink-0">
                    <Check size={16} />
                  </span>
                  <span className="min-w-0 text-left">
                    <span className="block text-[10px] font-bold uppercase tracking-wide text-ink-500 leading-none">
                      {t('scan.lastReadLabel')}
                    </span>
                    <span className="block font-mono text-sm font-semibold text-ink-900 tabular truncate mt-1">
                      {lastCode}
                    </span>
                  </span>
                </div>
              )}
            </div>
          </div>
        </>
      )}

      {phase === 'starting' && (
        <div className="absolute inset-0 z-10 flex items-center justify-center px-8">
          <Card className="px-5 py-4 flex items-center gap-3 animate-pop-in">
            <Loader2 size={20} className="animate-spin text-royal-600 shrink-0" />
            <span className="text-sm font-semibold text-ink-900">{t('scan.starting')}</span>
          </Card>
        </div>
      )}

      {/* Scrolls rather than centres when a landscape phone is shorter than the
          card — the close action must always stay reachable. */}
      {(phase === 'denied' || phase === 'unavailable' || phase === 'error') && (
        <div className="absolute inset-0 z-10 overflow-y-auto overscroll-contain">
          <div className="min-h-full flex items-center justify-center px-6 pt-24 pb-10">
            <Card className="w-full max-w-sm animate-pop-in">
              <EmptyState
                icon={phase === 'denied' ? CameraOff : Camera}
                title={t(phase === 'denied' ? 'scan.deniedTitle' : phase === 'unavailable' ? 'scan.unavailableTitle' : 'scan.errorTitle')}
                body={t(phase === 'denied' ? 'scan.deniedBody' : phase === 'unavailable' ? 'scan.unavailableBody' : problem)}
                action={
                  <button type="button" onClick={handleClose} className="btn-primary px-8">
                    {t('common.close')}
                  </button>
                }
              />
            </Card>
          </div>
        </div>
      )}

      <div className="absolute inset-x-0 top-0 z-30 pt-safe px-3">
        <div className="glass rounded-2xl mt-3 flex items-center gap-3 pl-4 pr-2 py-2">
          <ScanLine
            size={20}
            className={phase === 'scanning' ? 'text-royal-600 shrink-0' : 'text-ink-300 shrink-0'}
          />
          <span className="font-display font-bold text-sm text-ink-900 truncate">{t('scan.title')}</span>
          <div className="ml-auto flex items-center gap-1.5 shrink-0">
            {torchAvailable && (
              <button
                onClick={toggleTorch}
                className={
                  torchOn
                    ? 'btn-icon bg-royal-600 border-royal-600 text-white hover:bg-royal-700 hover:border-royal-700'
                    : 'btn-icon'
                }
                aria-pressed={torchOn}
                aria-label={t(torchOn ? 'scan.torchOff' : 'scan.torchOn')}
              >
                {torchOn ? <Zap size={20} /> : <ZapOff size={20} />}
              </button>
            )}
            <button type="button" onClick={handleClose} className="btn-icon" aria-label={t('scan.close')}>
              <X size={20} />
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
