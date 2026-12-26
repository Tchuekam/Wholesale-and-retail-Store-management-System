import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Download, Upload, AlertTriangle, RefreshCw, Loader2, FileJson, CalendarClock } from 'lucide-react';
import { api, ApiError } from '../../lib/api';
import { formatDateTime, formatNumber, localIsoDate } from '../../lib/format';
import { useToast } from '../../components/ui/Toast';
import { useConfirm } from '../../components/ui/ConfirmDialog';
import { PageHeader } from '../../components/ui/Surface';
import { useT, type Translate } from '../../lib/i18n';

/** A full export or restore of a busy store takes far longer than the 15 s default. */
const BACKUP_TIMEOUT_MS = 5 * 60 * 1000;

interface BackupStatus {
  store_id: number;
  product_count: number;
  sales_count: number;
  last_sale_at: string | null;
  stock_movements_count: number;
  staff_count: number;
  system_time: string;
}

interface AutoBackupFile {
  name: string;
  date: string;
  size: number;
  created_at: string;
}

interface AutoBackupStatus {
  enabled: boolean;
  dir: string | null;
  mirror_dir: string | null;
  keep: number;
  last_backup_at: string | null;
  last_error: string | null;
  files: AutoBackupFile[];
}

interface RestoreResult {
  ok: boolean;
  restored: { products_count?: number; sales_count?: number; dues_count?: number };
}

/** Why a restore failed, in words the owner can act on. */
function restoreErrorMessage(err: unknown, t: Translate): string {
  if (err instanceof ApiError) {
    if (err.offline || err.status === 0) return t('backup.restoreNoAnswer');
    if (err.status === 413) return t('backup.tooLarge');
    if (err.status === 400) return t('backup.rejected');
  }
  return t('backup.restoreFailed');
}

/** "Supérette du Marché" becomes "Superette-du-Marche", not "Sup_rette_du_March_". */
function fileSafeName(name: unknown): string {
  return String(name ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/gi, '-')
    .replace(/^-+|-+$/g, '');
}

function fileSize(bytes: number): string {
  return bytes >= 1024 * 1024 ? `${formatNumber(bytes / (1024 * 1024), 1)} MB` : `${formatNumber(Math.ceil(bytes / 1024), 0)} KB`;
}

export default function BackupRestore() {
  const t = useT();
  const toast = useToast();
  const confirm = useConfirm();

  const [status, setStatus] = useState<BackupStatus | null>(null);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [exporting, setExporting] = useState(false);
  const [importing, setImporting] = useState(false);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  const fetchStatus = useCallback(async () => {
    setLoading(true);
    setStatusError(null);
    try {
      setStatus(await api.get<BackupStatus>('/backup/status'));
    } catch (err: any) {
      setStatus(null);
      setStatusError(err?.message || t('backup.statusFailed'));
    } finally {
      setLoading(false);
    }
  }, [t]);

  useEffect(() => {
    fetchStatus();
  }, [fetchStatus]);

  const handleDownloadBackup = async () => {
    if (exporting) return;
    setExporting(true);
    try {
      const data = await api.get<any>('/backup/export', { timeout: BACKUP_TIMEOUT_MS });
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `magida-backup-${fileSafeName(data.store_name) || 'store'}-${localIsoDate()}.json`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      toast.success(t('backup.exported'));
    } catch (err: any) {
      toast.error(err?.message || t('backup.exportFailed'));
    } finally {
      setExporting(false);
    }
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) setSelectedFile(file);
    // Choosing the same file again after a failed restore still fires a change.
    e.target.value = '';
  };

  const handleRestoreBackup = async () => {
    if (!selectedFile || importing) return;

    let snapshot: any;
    try {
      snapshot = JSON.parse(await selectedFile.text());
    } catch {
      toast.error(t('backup.notABackup'));
      return;
    }
    if (!snapshot || typeof snapshot !== 'object' || !snapshot.magida_backup_version || !snapshot.data) {
      toast.error(t('backup.notABackup'));
      return;
    }

    const ok = await confirm({
      title: t('backup.confirmTitle'),
      message: t('backup.confirmBody'),
      confirmLabel: t('backup.restoreButton'),
    });
    if (!ok) return;

    setImporting(true);
    try {
      // The restore runs in one transaction on the server; abandoning it at 15 s
      // would report a failure for a restore that then completes.
      const res = await api.post<RestoreResult>('/backup/import', { snapshot }, { timeout: BACKUP_TIMEOUT_MS });
      if (res?.ok) {
        toast.success(
          t('backup.restored', {
            products: formatNumber(res.restored.products_count ?? 0, 0),
            sales: formatNumber(res.restored.sales_count ?? 0, 0),
            dues: formatNumber(res.restored.dues_count ?? 0, 0),
          })
        );
        setSelectedFile(null);
        fetchStatus();
      } else {
        toast.error(t('backup.restoreFailed'));
      }
    } catch (err) {
      toast.error(restoreErrorMessage(err, t));
    } finally {
      setImporting(false);
    }
  };

  return (
    <div className="space-y-5 max-w-4xl">
      <PageHeader title={t('backup.title')} subtitle={t('backup.subtitle')} />

      {statusError ? (
        <div className="card p-4 flex flex-wrap items-center justify-between gap-3" role="alert">
          <div className="flex items-center gap-2 text-sm font-semibold text-danger min-w-0">
            <AlertTriangle size={16} className="shrink-0" aria-hidden="true" />
            <span>{statusError}</span>
          </div>
          <button type="button" onClick={fetchStatus} className="btn-secondary">
            <RefreshCw size={14} aria-hidden="true" /> {t('common.retry')}
          </button>
        </div>
      ) : (
        <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5 sm:gap-3">
          <StatusTile label={t('backup.products')} value={loading || !status ? null : formatNumber(status.product_count, 0)} />
          <StatusTile label={t('backup.sales')} value={loading || !status ? null : formatNumber(status.sales_count, 0)} />
          <StatusTile
            className="col-span-2 sm:col-span-1"
            label={t('backup.lastSale')}
            value={loading || !status ? null : status.last_sale_at ? formatDateTime(status.last_sale_at) : t('backup.noSales')}
          />
        </div>
      )}

      <AutoBackupCard />

      <section className="card p-5 sm:p-6 space-y-4" aria-labelledby="backup-export-title">
        <div className="flex items-start gap-3">
          <div className="w-10 h-10 rounded-xl bg-stone-100 text-ink-900 flex items-center justify-center shrink-0">
            <Download size={18} aria-hidden="true" />
          </div>
          <div className="min-w-0">
            <h2 id="backup-export-title" className="section-title">
              {t('backup.exportTitle')}
            </h2>
            <p className="text-sm text-stone-500 mt-0.5">{t('backup.exportBody')}</p>
          </div>
        </div>
        <button type="button" onClick={handleDownloadBackup} disabled={exporting} className="btn-primary">
          {exporting ? <Loader2 size={16} className="animate-spin" aria-hidden="true" /> : <Download size={16} aria-hidden="true" />}
          {exporting ? t('backup.exporting') : t('backup.exportButton')}
        </button>
      </section>

      <section className="card p-5 sm:p-6 space-y-4" aria-labelledby="backup-restore-title">
        <div className="flex items-start gap-3">
          <div className="w-10 h-10 rounded-xl bg-stone-100 text-ink-900 flex items-center justify-center shrink-0">
            <Upload size={18} aria-hidden="true" />
          </div>
          <div className="min-w-0">
            <h2 id="backup-restore-title" className="section-title">
              {t('backup.restoreTitle')}
            </h2>
            <p className="text-sm text-stone-500 mt-0.5">{t('backup.restoreBody')}</p>
          </div>
        </div>

        <input
          ref={fileInput}
          type="file"
          accept=".json,application/json"
          onChange={handleFileChange}
          className="hidden"
          tabIndex={-1}
          aria-hidden="true"
        />

        {selectedFile ? (
          <div className="inset-well flex flex-wrap items-center gap-3">
            <FileJson size={20} className="text-stone-400 shrink-0" aria-hidden="true" />
            <div className="min-w-0 flex-1">
              <div className="text-sm font-semibold text-ink-900 truncate">{selectedFile.name}</div>
              <div className="text-xs text-stone-400 tabular-nums">{fileSize(selectedFile.size)}</div>
            </div>
            <div className="flex flex-wrap gap-2">
              <button type="button" onClick={() => fileInput.current?.click()} disabled={importing} className="btn-ghost">
                {t('backup.changeFile')}
              </button>
              <button type="button" disabled={importing} onClick={handleRestoreBackup} className="btn-primary">
                {importing ? <Loader2 size={16} className="animate-spin" aria-hidden="true" /> : <Upload size={16} aria-hidden="true" />}
                {importing ? t('backup.restoring') : t('backup.restoreButton')}
              </button>
            </div>
          </div>
        ) : (
          <button
            type="button"
            onClick={() => fileInput.current?.click()}
            className="w-full flex flex-col items-center justify-center gap-2 rounded-2xl border border-dashed border-stone-300 p-6 text-center hover:bg-stone-50 transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-stone-900/20"
          >
            <FileJson size={26} className="text-stone-400" aria-hidden="true" />
            <span className="text-sm font-semibold text-ink-900">{t('backup.chooseFile')}</span>
          </button>
        )}
      </section>
    </div>
  );
}

function StatusTile({ label, value, className = '' }: { label: string; value: string | null; className?: string }) {
  return (
    <div className={`card p-4 min-w-0 ${className}`}>
      <div className="meta-label truncate">{label}</div>
      {value === null ? (
        <div className="skeleton h-7 w-20 mt-1.5" aria-hidden="true" />
      ) : (
        <div className="stat-value mt-1 break-words">{value}</div>
      )}
    </div>
  );
}

/** The hub's own daily backups: when the last one ran, and the files it keeps. */
function AutoBackupCard() {
  const t = useT();
  const toast = useToast();
  const [auto, setAuto] = useState<AutoBackupStatus | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [running, setRunning] = useState(false);
  const [downloading, setDownloading] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setAuto(await api.get<AutoBackupStatus>('/backup/auto'));
      setLoadFailed(false);
    } catch {
      setLoadFailed(true);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const backUpNow = async () => {
    if (running) return;
    setRunning(true);
    try {
      setAuto(await api.post<AutoBackupStatus>('/backup/auto/run', {}, { timeout: BACKUP_TIMEOUT_MS }));
      toast.success(t('backup.autoDone'));
    } catch (err: any) {
      toast.error(err?.message || t('backup.autoFailed'));
    } finally {
      setRunning(false);
    }
  };

  const download = async (file: AutoBackupFile) => {
    if (downloading) return;
    setDownloading(file.name);
    try {
      const data = await api.get<any>(`/backup/auto/${encodeURIComponent(file.name)}`, { timeout: BACKUP_TIMEOUT_MS });
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = file.name.replace(/\.gz$/, '');
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (err: any) {
      toast.error(err?.message || t('backup.exportFailed'));
    } finally {
      setDownloading(null);
    }
  };

  // An older hub has no /backup/auto; say nothing rather than show an error.
  if (loadFailed || !auto) return null;

  return (
    <section className="card p-5 sm:p-6 space-y-4" aria-labelledby="backup-auto-title" data-testid="auto-backup-card">
      <div className="flex items-start gap-3">
        <div className="w-10 h-10 rounded-xl bg-stone-100 text-ink-900 flex items-center justify-center shrink-0">
          <CalendarClock size={18} aria-hidden="true" />
        </div>
        <div className="min-w-0">
          <h2 id="backup-auto-title" className="section-title">
            {t('backup.autoTitle')}
          </h2>
          <p className="text-sm text-stone-500 mt-0.5">
            {auto.enabled ? t('backup.autoBody', { count: auto.keep }) : t('backup.autoOff')}
          </p>
        </div>
      </div>

      {auto.enabled && (
        <>
          <dl className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-sm">
            <div>
              <dt className="text-stone-500">{t('backup.autoLast')}</dt>
              <dd className="font-semibold text-ink-900">
                {auto.last_backup_at ? formatDateTime(auto.last_backup_at) : t('backup.autoNone')}
              </dd>
            </div>
            <div className="min-w-0">
              <dt className="text-stone-500">{t('backup.autoFolder')}</dt>
              <dd className="font-mono text-xs text-ink-900 break-all">{auto.dir}</dd>
              {auto.mirror_dir && <dd className="font-mono text-xs text-ink-900 break-all">{auto.mirror_dir}</dd>}
            </div>
          </dl>

          {!auto.mirror_dir && (
            <p className="text-xs text-amber-700 bg-amber-50 rounded-xl px-3 py-2">{t('backup.autoNoMirror')}</p>
          )}
          {auto.last_error && (
            <p className="text-xs text-rose-700 bg-rose-50 rounded-xl px-3 py-2" role="alert">
              {auto.last_error}
            </p>
          )}

          {auto.files.length > 0 && (
            <ul className="divide-y divide-stone-100 rounded-xl border border-stone-100">
              {auto.files.map((f) => (
                <li key={f.name} className="flex items-center justify-between gap-3 px-3 py-2 text-sm">
                  <span className="min-w-0">
                    <span className="font-semibold text-ink-900">{f.date}</span>
                    <span className="text-stone-500"> · {fileSize(f.size)}</span>
                  </span>
                  <button
                    type="button"
                    onClick={() => download(f)}
                    disabled={downloading !== null}
                    className="btn-secondary"
                    aria-label={t('backup.autoDownload', { date: f.date })}
                  >
                    {downloading === f.name ? (
                      <Loader2 size={14} className="animate-spin" aria-hidden="true" />
                    ) : (
                      <Download size={14} aria-hidden="true" />
                    )}
                    <span className="hidden sm:inline">{t('backup.exportButton')}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}

          <button type="button" onClick={backUpNow} disabled={running} className="btn-secondary">
            {running ? <Loader2 size={16} className="animate-spin" aria-hidden="true" /> : <RefreshCw size={16} aria-hidden="true" />}
            {running ? t('backup.exporting') : t('backup.autoRun')}
          </button>
        </>
      )}
    </section>
  );
}
