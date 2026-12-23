import React, { useRef, useState } from 'react';
import { X, Upload, Download, FileSpreadsheet, Loader2, CheckCircle2, AlertCircle } from 'lucide-react';
import { api, shouldFallBackOffline } from '../lib/api';
import { getOfflineProducts, saveOfflineProduct } from '../lib/offlineData';
import { downloadCsv } from '../lib/offlinePredictions';
import { useToast } from './ui/Toast';
import { useT } from '../lib/i18n';
import type { ProductRow } from '../pages/admin/Products';

interface ParsedCsvRow {
  name: string;
  category: string;
  price: number;
  cost: number;
  stock_quantity: number;
  unit: string;
  barcode: string;
  sku: string;
  low_stock_threshold: number;
  supplier: string;
}

const HEADER_ALIASES: Record<string, keyof ParsedCsvRow> = {
  name: 'name',
  nom: 'name',
  product: 'name',
  produit: 'name',
  category: 'category',
  categorie: 'category',
  catégorie: 'category',
  price: 'price',
  prix: 'price',
  selling_price: 'price',
  cost: 'cost',
  cout: 'cost',
  coût: 'cost',
  cost_price: 'cost',
  prix_achat: 'cost',
  stock: 'stock_quantity',
  stock_quantity: 'stock_quantity',
  qty: 'stock_quantity',
  quantite: 'stock_quantity',
  quantité: 'stock_quantity',
  unit: 'unit',
  unite: 'unit',
  unité: 'unit',
  barcode: 'barcode',
  code_barre: 'barcode',
  ean: 'barcode',
  sku: 'sku',
  reference: 'sku',
  référence: 'sku',
  low_stock_threshold: 'low_stock_threshold',
  threshold: 'low_stock_threshold',
  seuil: 'low_stock_threshold',
  supplier: 'supplier',
  fournisseur: 'supplier',
};

function parseCsvLine(line: string, sep: string): string[] {
  const out: string[] = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === sep && !inQuotes) {
      out.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  out.push(cur.trim());
  return out;
}

export function parseProductCsv(text: string): ParsedCsvRow[] {
  const clean = text.replace(/^\uFEFF/, '').trim();
  if (!clean) return [];
  const lines = clean.split(/\r?\n/).filter((l) => l.trim().length > 0);
  if (lines.length < 2) return [];

  const headerLine = lines[0];
  const sep = (headerLine.match(/;/g)?.length || 0) > (headerLine.match(/,/g)?.length || 0) ? ';' : ',';
  const rawHeaders = parseCsvLine(headerLine, sep).map((h) => h.toLowerCase().replace(/\s+/g, '_').replace(/[^\wàéèêëîïôùûç]/gi, ''));
  const colMap = rawHeaders.map((h) => HEADER_ALIASES[h] || null);

  const rows: ParsedCsvRow[] = [];
  for (let i = 1; i < lines.length && rows.length < 500; i++) {
    const cols = parseCsvLine(lines[i], sep);
    const obj: ParsedCsvRow = {
      name: '',
      category: '',
      price: 0,
      cost: 0,
      stock_quantity: 0,
      unit: 'pcs',
      barcode: '',
      sku: '',
      low_stock_threshold: 5,
      supplier: '',
    };
    colMap.forEach((field, idx) => {
      if (!field) return;
      const val = (cols[idx] ?? '').trim();
      if (field === 'price' || field === 'cost' || field === 'stock_quantity' || field === 'low_stock_threshold') {
        const num = Number(val.replace(/\s+/g, '').replace(',', '.'));
        if (Number.isFinite(num) && num >= 0) obj[field] = num;
      } else {
        obj[field] = val;
      }
    });
    if (obj.name) rows.push(obj);
  }
  return rows;
}

export function ProductCsvModal({
  products,
  onClose,
  onImported,
}: {
  products: ProductRow[];
  onClose: () => void;
  onImported: () => void;
}) {
  const t = useT();
  const toast = useToast();
  const inputRef = useRef<HTMLInputElement>(null);

  const [rows, setRows] = useState<ParsedCsvRow[]>([]);
  const [fileName, setFileName] = useState<string | null>(null);
  const [onDuplicate, setOnDuplicate] = useState<'skip' | 'update'>('skip');
  const [importing, setImporting] = useState(false);

  function handleDownloadTemplate() {
    downloadCsv(
      'magida-products-template.csv',
      ['name', 'category', 'price', 'cost', 'stock_quantity', 'unit', 'barcode', 'sku', 'low_stock_threshold', 'supplier'],
      [
        ['Coca-Cola 50cl', 'Beverages', 500, 350, 48, 'bottle', '5449000000996', 'BEV-001', 12, 'Brasseries'],
        ['Riz Parfumé 5kg', 'Groceries', 4500, 3700, 20, 'bag', '', 'GRO-002', 5, 'Importateur Central'],
      ]
    );
  }

  function handleExportCatalog() {
    downloadCsv(
      `magida-catalog-${new Date().toISOString().slice(0, 10)}.csv`,
      ['name', 'category', 'price', 'cost', 'stock_quantity', 'unit', 'barcode', 'sku', 'low_stock_threshold', 'supplier'],
      products.map((p) => [
        p.name,
        p.category_name || '',
        p.price,
        p.cost,
        p.stock_quantity,
        p.unit,
        p.barcode || '',
        p.sku || '',
        p.low_stock_threshold,
        p.supplier || '',
      ])
    );
    toast.success(t('csv.exported', { count: products.length }));
  }

  function handleFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setFileName(file.name);
    const reader = new FileReader();
    reader.onload = () => {
      const parsed = parseProductCsv(String(reader.result || ''));
      setRows(parsed);
      if (parsed.length === 0) {
        toast.error(t('csv.emptyFile'));
      }
    };
    reader.readAsText(file);
    e.target.value = '';
  }

  async function handleImport() {
    if (rows.length === 0) return;
    setImporting(true);
    try {
      try {
        const res = await api.post<{ created: number; updated: number; skipped: number }>(
          '/products/bulk-import',
          { rows, on_duplicate: onDuplicate },
          { timeout: 20000 }
        );
        toast.success(t('csv.importSuccess', { created: res.created, updated: res.updated, skipped: res.skipped }));
      } catch (err) {
        if (!shouldFallBackOffline(err)) throw err;
        const existingLocal = await getOfflineProducts({ includeInactive: true });
        const bySku = new Map<string, (typeof existingLocal)[number]>();
        const byBarcode = new Map<string, (typeof existingLocal)[number]>();
        const byName = new Map<string, (typeof existingLocal)[number]>();
        for (const p of existingLocal) {
          if (p.sku) bySku.set(p.sku.trim().toLowerCase(), p);
          if (p.barcode) byBarcode.set(p.barcode.trim().toLowerCase(), p);
          byName.set(p.name.trim().toLowerCase(), p);
        }

        let created = 0;
        let updated = 0;
        let skipped = 0;
        for (const r of rows) {
          const match =
            (r.sku && bySku.get(r.sku.trim().toLowerCase())) ||
            (r.barcode && byBarcode.get(r.barcode.trim().toLowerCase())) ||
            byName.get(r.name.trim().toLowerCase()) ||
            null;

          if (match) {
            if (onDuplicate === 'skip') {
              skipped++;
              continue;
            }
            const upd = await saveOfflineProduct({
              id: match.id,
              local_id: match.local_id,
              name: r.name,
              category_name: r.category || match.category_name || null,
              price: r.price,
              min_price: r.price,
              cost: r.cost,
              unit: r.unit || match.unit || 'pcs',
              barcode: r.barcode || match.barcode || null,
              sku: r.sku || match.sku || null,
              low_stock_threshold: r.low_stock_threshold || match.low_stock_threshold || 5,
              supplier: r.supplier || match.supplier || null,
              active: true,
            });
            byName.set(upd.name.trim().toLowerCase(), upd);
            updated++;
            continue;
          }

          const saved = await saveOfflineProduct({
            name: r.name,
            category_name: r.category || null,
            price: r.price,
            min_price: r.price,
            cost: r.cost,
            stock_quantity: r.stock_quantity,
            unit: r.unit || 'pcs',
            barcode: r.barcode || null,
            sku: r.sku || null,
            low_stock_threshold: r.low_stock_threshold || 5,
            supplier: r.supplier || null,
          });
          if (saved.sku) bySku.set(saved.sku.trim().toLowerCase(), saved);
          if (saved.barcode) byBarcode.set(saved.barcode.trim().toLowerCase(), saved);
          byName.set(saved.name.trim().toLowerCase(), saved);
          created++;
        }
        toast.success(t('csv.importSuccess', { created, updated, skipped }));
      }
      onImported();
      onClose();
    } catch (err: any) {
      toast.error(err?.message || 'CSV import failed');
    } finally {
      setImporting(false);
    }
  }

  return (
    <div className="sheet-backdrop" onClick={onClose}>
      <div className="sheet !max-w-lg p-5 sm:p-6 space-y-4" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-2xl bg-stone-900 dark:bg-stone-100 text-white dark:text-stone-900 flex items-center justify-center">
              <FileSpreadsheet size={16} />
            </div>
            <div>
              <h2 className="font-display font-bold text-base">{t('csv.title')}</h2>
              <p className="text-xs text-stone-400">{t('csv.subtitle')}</p>
            </div>
          </div>
          <button type="button" onClick={onClose} className="btn-icon !w-8 !h-8" aria-label={t('common.close')}>
            <X size={15} />
          </button>
        </div>

        {/* Quick Export & Template Downloads */}
        <div className="grid grid-cols-2 gap-2">
          <button type="button" onClick={handleDownloadTemplate} className="btn-secondary text-xs">
            <Download size={14} /> {t('csv.downloadTemplate')}
          </button>
          <button type="button" onClick={handleExportCatalog} className="btn-secondary text-xs">
            <Download size={14} /> {t('csv.exportCatalog', { count: products.length })}
          </button>
        </div>

        {/* File Drop / Pick Area */}
        <div
          onClick={() => inputRef.current?.click()}
          className="inset-well border-dashed border-2 border-stone-300 dark:border-stone-700 py-6 px-4 text-center cursor-pointer hover:border-stone-500 transition space-y-1.5"
        >
          <Upload size={22} className="mx-auto text-stone-400" />
          <div className="text-xs font-semibold">
            {fileName ? fileName : t('csv.pickFile')}
          </div>
          <p className="text-[11px] text-stone-400">{t('csv.formatHint')}</p>
          <input ref={inputRef} type="file" accept=".csv,text/csv" onChange={handleFileChange} className="hidden" />
        </div>

        {/* Duplicate Policy + Live Preview */}
        {rows.length > 0 && (
          <div className="space-y-3">
            <div className="flex items-center justify-between gap-2 text-xs">
              <span className="badge-success">
                <CheckCircle2 size={12} /> {t('csv.rowsReady', { count: rows.length })}
              </span>
              <div className="flex items-center gap-1.5">
                <span className="text-stone-400">{t('csv.duplicates')}:</span>
                <button
                  type="button"
                  onClick={() => setOnDuplicate('skip')}
                  className={onDuplicate === 'skip' ? 'chip-on !min-h-[28px] !px-2.5 !text-[11px]' : 'chip-off !min-h-[28px] !px-2.5 !text-[11px]'}
                >
                  {t('csv.dupSkip')}
                </button>
                <button
                  type="button"
                  onClick={() => setOnDuplicate('update')}
                  className={onDuplicate === 'update' ? 'chip-on !min-h-[28px] !px-2.5 !text-[11px]' : 'chip-off !min-h-[28px] !px-2.5 !text-[11px]'}
                >
                  {t('csv.dupUpdate')}
                </button>
              </div>
            </div>

            <div className="max-h-44 overflow-auto rounded-2xl border border-stone-200/70 dark:border-stone-800">
              <table className="w-full text-xs">
                <thead className="bg-stone-50 dark:bg-stone-900 sticky top-0">
                  <tr className="text-left text-stone-400 border-b border-stone-200/60 dark:border-stone-800">
                    <th className="py-2 px-3 font-semibold">Name</th>
                    <th className="py-2 px-2 font-semibold">Category</th>
                    <th className="py-2 px-2 font-semibold text-right">Price</th>
                    <th className="py-2 px-3 font-semibold text-right">Stock</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-stone-200/40 dark:divide-stone-800">
                  {rows.slice(0, 15).map((r, i) => (
                    <tr key={i}>
                      <td className="py-1.5 px-3 font-medium truncate max-w-[150px]">{r.name}</td>
                      <td className="py-1.5 px-2 text-stone-500 truncate max-w-[100px]">{r.category || '—'}</td>
                      <td className="py-1.5 px-2 text-right tabular-nums">{r.price}</td>
                      <td className="py-1.5 px-3 text-right tabular-nums">{r.stock_quantity}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {rows.length > 15 && (
              <div className="text-[11px] text-stone-400 flex items-center gap-1">
                <AlertCircle size={12} /> +{rows.length - 15} more rows included in import
              </div>
            )}

            <button type="button" disabled={importing} onClick={handleImport} className="btn-primary w-full">
              {importing ? <Loader2 size={15} className="animate-spin" /> : <Upload size={15} />}
              <span>{t('csv.importNow', { count: rows.length })}</span>
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
