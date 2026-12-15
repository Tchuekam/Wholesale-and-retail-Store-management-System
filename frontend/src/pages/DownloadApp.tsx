import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  ArrowRight,
  Check,
  CheckCircle2,
  Copy,
  Download,
  MonitorSmartphone,
  QrCode,
  Share,
  Share2,
  ShieldCheck,
  Smartphone,
  Store,
  WifiOff,
} from 'lucide-react';
import { QRCodeSVG } from 'qrcode.react';
import { CanvasField } from '../components/ui/Surface';
import { LanguageToggle } from '../components/LanguageCard';
import { useT } from '../lib/i18n';
import { useAuth } from '../lib/auth';
import { homeFor } from '../components/ProtectedRoute';
import {
  fetchApkReleaseInfo,
  getPwaInstallState,
  APP_APK_PATH,
  promptPwaInstall,
  subscribePwaInstall,
  type ApkReleaseInfo,
  type PwaInstallState,
} from '../lib/pwaInstall';

export default function DownloadApp() {
  const t = useT();
  const navigate = useNavigate();
  const { user, entryScreen } = useAuth();
  const [state, setState] = useState<PwaInstallState>(() => getPwaInstallState());
  const [apkInfo, setApkInfo] = useState<ApkReleaseInfo>({
    versionName: typeof __APP_VERSION__ === 'string' ? __APP_VERSION__ : '1.5.0',
    minAndroid: '5.1',
    url: APP_APK_PATH,
  });
  const [installing, setInstalling] = useState(false);
  const [copiedLink, setCopiedLink] = useState(false);
  const shareUrl =
    typeof window !== 'undefined' ? `${window.location.origin}/download` : 'https://magida-production.up.railway.app/download';

  async function handleCopyShareLink() {
    try {
      await navigator.clipboard.writeText(shareUrl);
      setCopiedLink(true);
      setTimeout(() => setCopiedLink(false), 2500);
    } catch {
      // clipboard blocked
    }
  }

  async function handleShareApp() {
    if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
      try {
        await navigator.share({
          title: 'MAGIDA POS',
          text: t('download.shareMessage'),
          url: shareUrl,
        });
        return;
      } catch {
        // user dismissed
      }
    }
    handleCopyShareLink();
  }

  useEffect(() => subscribePwaInstall(setState), []);
  useEffect(() => {
    let active = true;
    fetchApkReleaseInfo().then((info) => {
      if (active) setApkInfo(info);
    });
    return () => {
      active = false;
    };
  }, []);

  async function handleInstallWebApp() {
    setInstalling(true);
    try {
      await promptPwaInstall();
    } finally {
      setInstalling(false);
    }
  }

  function handleContinueInBrowser() {
    navigate(user ? homeFor(user.role) : entryScreen, { replace: true });
  }

  return (
    <CanvasField className="overflow-y-auto overscroll-contain">
      <div className="min-h-dvh flex flex-col items-center justify-center px-4 py-8 pt-safe pb-safe">
        <div className="w-full max-w-md flex justify-end mb-3">
          <LanguageToggle />
        </div>

        <div className="w-full max-w-md card p-6 sm:p-8 space-y-6 animate-fade-in">
          <div className="flex flex-col items-center text-center">
            <div className="w-16 h-16 rounded-3xl bg-stone-900 dark:bg-stone-100 text-white dark:text-stone-900 shadow-sm flex items-center justify-center mb-4">
              <Store size={30} strokeWidth={2.2} />
            </div>
            <h1 className="font-display font-black text-2xl sm:text-3xl tracking-tight text-ink-900 dark:text-ink-50">
              {t('download.title')}
            </h1>
            <p className="text-xs text-stone-500 dark:text-stone-400 mt-2 leading-relaxed">
              {t('download.subtitle')}
            </p>
          </div>

          {/* 1. Full-Screen Standalone Web App (PWA) Installation */}
          {state.installed || state.justInstalled ? (
            <div className="p-4 rounded-2xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800/50 flex items-center gap-3">
              <CheckCircle2 size={22} className="text-emerald-600 shrink-0" />
              <div>
                <div className="text-xs font-bold text-emerald-900 dark:text-emerald-200">
                  {t('download.installedBadge')}
                </div>
                <p className="text-[11px] text-emerald-800/80 dark:text-emerald-300/80 mt-0.5">
                  {t('download.installedDesc')}
                </p>
              </div>
            </div>
          ) : (
            <div className="p-4 rounded-2xl bg-stone-50 dark:bg-stone-900/60 border border-stone-200/70 dark:border-stone-800 space-y-3">
              <div className="flex items-center gap-2.5">
                <MonitorSmartphone size={18} className="text-emerald-600 shrink-0" />
                <span className="text-xs font-bold text-ink-900 dark:text-ink-50">
                  {t('download.installWebApp')}
                </span>
              </div>

              {state.canPrompt ? (
                <>
                  <p className="text-[11px] text-stone-500 dark:text-stone-400 leading-relaxed">
                    {t('download.installReadyHint')}
                  </p>
                  <button
                    type="button"
                    disabled={installing}
                    onClick={handleInstallWebApp}
                    className="pill-action w-full !py-3 text-sm"
                    data-testid="pwa-install-btn"
                  >
                    <Download size={16} />
                    <span>{t('download.installWebApp')}</span>
                  </button>
                </>
              ) : state.platform === 'ios' ? (
                <div className="space-y-2 text-[11px] text-stone-600 dark:text-stone-300">
                  <div className="font-semibold text-ink-900 dark:text-ink-50 flex items-center gap-1.5">
                    <Share size={13} className="text-royal-600" />
                    <span>{t('download.iosTitle')}</span>
                  </div>
                  <ol className="list-decimal list-inside space-y-1 leading-relaxed">
                    <li>{t('download.iosStep1')}</li>
                    <li>{t('download.iosStep2')}</li>
                  </ol>
                </div>
              ) : (
                <p className="text-[11px] text-stone-500 dark:text-stone-400 leading-relaxed">
                  {t('download.browserMenuHint')}
                </p>
              )}
            </div>
          )}

          {/* 2. Direct Android APK Download hosted via the same origin */}
          <div className="p-4 rounded-2xl bg-stone-50 dark:bg-stone-900/60 border border-stone-200/70 dark:border-stone-800 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Smartphone size={18} className="text-royal-600 shrink-0" />
                <span className="text-xs font-bold text-ink-900 dark:text-ink-50">
                  {t('download.androidApkTitle')}
                </span>
              </div>
              <span className="text-[10px] font-mono font-bold px-2 py-0.5 rounded-full bg-stone-200/80 dark:bg-stone-800 text-stone-700 dark:text-stone-300">
                v{apkInfo.versionName}{apkInfo.size ? ` · ${apkInfo.size}` : ''}
              </span>
            </div>

            <p className="text-[11px] text-stone-500 dark:text-stone-400 leading-relaxed">
              {t('download.androidApkDesc', { min: apkInfo.minAndroid || '5.1' })}
            </p>

            <a
              href={apkInfo.url}
              download="MAGIDA-latest.apk"
              className="btn-secondary w-full !py-3 text-xs font-bold flex items-center justify-center gap-2"
              data-testid="android-apk-download"
            >
              <Download size={15} />
              <span>{t('download.downloadApk')}</span>
            </a>
          </div>

          {/* 3. Public Distribution Share & Scannable Install QR */}
          <div className="p-4 rounded-2xl bg-stone-50 dark:bg-stone-900/60 border border-stone-200/70 dark:border-stone-800 space-y-3">
            <div className="flex items-center gap-2">
              <QrCode size={17} className="text-stone-600 dark:text-stone-300 shrink-0" />
              <span className="text-xs font-bold text-ink-900 dark:text-ink-50">{t('download.shareTitle')}</span>
            </div>
            <div className="flex items-center gap-4">
              <div className="p-2.5 rounded-2xl bg-white border border-stone-200/80 shrink-0 shadow-xs">
                <QRCodeSVG value={shareUrl} size={88} level="M" />
              </div>
              <div className="min-w-0 flex-1 space-y-2">
                <p className="text-[11px] text-stone-500 dark:text-stone-400 leading-relaxed">
                  {t('download.shareDesc')}
                </p>
                <div className="flex items-center gap-1.5 flex-wrap">
                  <button
                    type="button"
                    onClick={handleShareApp}
                    className="btn-primary !py-1.5 !min-h-[34px] !px-3 text-[11px]"
                  >
                    <Share2 size={13} /> {t('download.shareBtn')}
                  </button>
                  <button
                    type="button"
                    onClick={handleCopyShareLink}
                    className="btn-secondary !py-1.5 !min-h-[34px] !px-3 text-[11px]"
                  >
                    {copiedLink ? <Check size={13} className="text-emerald-600" /> : <Copy size={13} />}
                    <span>{copiedLink ? t('download.copied') : t('download.copyLink')}</span>
                  </button>
                </div>
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-2 pt-1 text-[11px] text-stone-500 dark:text-stone-400">
            <div className="flex items-center gap-2">
              <WifiOff size={13} className="shrink-0 text-stone-400" />
              <span>{t('welcome.pointOffline')}</span>
            </div>
            <div className="flex items-center gap-2">
              <ShieldCheck size={13} className="shrink-0 text-stone-400" />
              <span>{t('welcome.pointPin')}</span>
            </div>
          </div>

          <button
            type="button"
            onClick={handleContinueInBrowser}
            className="w-full btn-ghost !py-2.5 text-xs font-semibold flex items-center justify-center gap-1.5"
          >
            <span>{t('download.openWebApp')}</span>
            <ArrowRight size={14} />
          </button>
        </div>
      </div>
    </CanvasField>
  );
}
