import React, { useEffect, useState } from 'react';
import {
  HardDrive,
  Download,
  Upload,
  CheckCircle2,
  AlertTriangle,
  RefreshCw,
  Loader2,
  ShieldCheck,
  FileCheck,
} from 'lucide-react';
import { api } from '../../lib/api';
import { localIsoDate } from '../../lib/format';
import { useToast } from '../../components/ui/Toast';
import { useConfirm } from '../../components/ui/ConfirmDialog';

interface BackupStatus {
  store_id: number;
  product_count: number;
  sales_count: number;
  last_sale_at: string | null;
  stock_movements_count: number;
  staff_count: number;
  system_time: string;
}

export default function BackupRestore() {
  const toast = useToast();
  const confirm = useConfirm();

  const [status, setStatus] = useState<BackupStatus | null>(null);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [importing, setImporting] = useState(false);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);

  const fetchStatus = async () => {
    setLoading(true);
    setStatusError(null);
    try {
      const data = await api.get<BackupStatus>('/backup/status');
      setStatus(data);
    } catch (err: any) {
      const msg = err?.message || 'Could not load backup status';
      setStatus(null);
      setStatusError(msg);
      toast.error(msg);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchStatus();
  }, []);

  const handleDownloadBackup = async () => {
    try {
      const data = await api.get<any>('/backup/export');
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `magida-backup-${data.store_name?.replace(/[^a-z0-9]/gi, '_') || 'store'}-${localIsoDate()}.json`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      toast.success('Full store snapshot saved safely.');
    } catch (err: any) {
      toast.error(err?.message || 'Could not download backup');
    }
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files && e.target.files[0]) {
      setSelectedFile(e.target.files[0]);
    }
  };

  const handleRestoreBackup = async () => {
    if (!selectedFile) return;

    const ok = await confirm({
      title: 'Restore Store Backup?',
      message:
        'This will import products, categories, stock, and sales from the backup file. Existing records with the same local ID will be updated.',
      confirmLabel: 'Restore Data',
    });
    if (!ok) return;

    setImporting(true);
    try {
      const text = await selectedFile.text();
      const snapshot = JSON.parse(text);

      const res = await api.post<{ ok: boolean; restored: any }>('/backup/import', { snapshot });
      if (res.ok) {
        toast.success(`Restored ${res.restored.products_count} products and ${res.restored.sales_count} sales.`);
        setSelectedFile(null);
        fetchStatus();
      }
    } catch (err: any) {
      toast.error(err?.message || 'Invalid backup file');
    } finally {
      setImporting(false);
    }
  };

  return (
    <div className="space-y-6 animate-fade-in max-w-4xl">
      <div>
        <h1 className="text-2xl font-bold text-ink-900 dark:text-ink-50">Data Protection & Backups</h1>
        <p className="text-xs text-ink-500 mt-1">
          Keep your store sales, inventory, and records protected with simple 1-click snapshots.
        </p>
      </div>

      {/* Overview Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <div className="card p-5 rounded-2xl">
          <span className="text-xs font-semibold text-ink-400">Total Products</span>
          <div className="text-2xl font-bold text-ink-900 dark:text-ink-50 mt-1">
            {loading ? '-' : status?.product_count || 0}
          </div>
        </div>

        <div className="card p-5 rounded-2xl">
          <span className="text-xs font-semibold text-ink-400">Total Sales Recorded</span>
          <div className="text-2xl font-bold text-ink-900 dark:text-ink-50 mt-1">
            {loading ? '-' : status?.sales_count || 0}
          </div>
        </div>

        <div className="card p-5 rounded-2xl">
          <span className="text-xs font-semibold text-ink-400">Protection Status</span>
          {loading ? (
            <div className="flex items-center gap-1.5 text-ink-400 font-bold text-base mt-1">
              <Loader2 size={16} className="animate-spin" />
              <span>Checking Hub…</span>
            </div>
          ) : statusError ? (
            <div className="flex items-center justify-between gap-2 mt-1">
              <div className="flex items-center gap-1.5 text-amber-600 dark:text-amber-400 font-bold text-sm">
                <AlertTriangle size={16} />
                <span>Hub Unreachable</span>
              </div>
              <button
                type="button"
                onClick={fetchStatus}
                className="text-xs font-semibold text-royal-600 hover:underline flex items-center gap-1"
              >
                <RefreshCw size={12} /> Retry
              </button>
            </div>
          ) : (
            <div className="flex items-center gap-1.5 text-emerald-600 dark:text-emerald-400 font-bold text-base mt-1">
              <ShieldCheck size={18} />
              <span>Ready for Export</span>
            </div>
          )}
        </div>
      </div>

      {/* Export Section */}
      <div className="card p-6 rounded-3xl space-y-4">
        <div className="flex items-center gap-3">
          <div className="w-12 h-12 rounded-2xl bg-royal-100 dark:bg-royal-950/60 text-royal-600 dark:text-royal-400 flex items-center justify-center shrink-0">
            <Download size={24} />
          </div>
          <div>
            <h2 className="text-base font-bold text-ink-900 dark:text-ink-50">1-Click Full Backup</h2>
            <p className="text-xs text-ink-500">
              Download a complete JSON snapshot containing all products, categories, stock history, and sales.
            </p>
          </div>
        </div>

        <div className="pt-2">
          <button
            type="button"
            onClick={handleDownloadBackup}
            className="btn-primary py-3 px-5 rounded-xl text-sm font-semibold flex items-center gap-2 shadow-royal-glow"
          >
            <Download size={16} /> Download Backup Snapshot
          </button>
        </div>
      </div>

      {/* Import / Restore Section */}
      <div className="card p-6 rounded-3xl space-y-4">
        <div className="flex items-center gap-3">
          <div className="w-12 h-12 rounded-2xl bg-indigo-100 dark:bg-indigo-950/60 text-indigo-600 dark:text-indigo-400 flex items-center justify-center shrink-0">
            <Upload size={24} />
          </div>
          <div>
            <h2 className="text-base font-bold text-ink-900 dark:text-ink-50">Restore from Backup</h2>
            <p className="text-xs text-ink-500">
              Upload a previously downloaded Magida backup file to restore or merge store records.
            </p>
          </div>
        </div>

        <div className="border-2 border-dashed border-ink-200 dark:border-ink-800 rounded-2xl p-6 flex flex-col items-center justify-center text-center">
          <input
            type="file"
            id="backupFileInput"
            accept=".json"
            onChange={handleFileChange}
            className="hidden"
          />
          <label
            htmlFor="backupFileInput"
            className="cursor-pointer flex flex-col items-center"
          >
            <FileCheck size={32} className="text-ink-400 mb-2" />
            <span className="text-xs font-semibold text-royal-600 dark:text-royal-400">
              {selectedFile ? selectedFile.name : 'Select Magida Backup File (.json)'}
            </span>
            <span className="text-[11px] text-ink-400 mt-1">Tap to browse files</span>
          </label>
        </div>

        {selectedFile && (
          <div className="flex justify-end pt-2">
            <button
              type="button"
              disabled={importing}
              onClick={handleRestoreBackup}
              className="btn-primary py-3 px-5 rounded-xl text-sm font-semibold flex items-center gap-2"
            >
              {importing ? <Loader2 size={16} className="animate-spin" /> : <Upload size={16} />}
              Restore Store Data
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
