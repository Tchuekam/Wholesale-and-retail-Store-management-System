import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Printer,
  Plus,
  Trash2,
  Receipt,
  Calculator,
  Loader2,
  Download,
  CheckCircle2,
  AlertTriangle,
} from 'lucide-react';
import { api, shouldFallBackOffline } from '../lib/api';
import { db } from '../db/dexie';
import { recordOfflineExpense, deleteOfflineExpense, cacheOnlineExpenses } from '../lib/offlineData';
import { formatMoney, formatDateTime, localIsoDate, paymentLabel } from '../lib/format';
import { useAuth } from '../lib/auth';
import { useToast } from './ui/Toast';
import { useT } from '../lib/i18n';
import { downloadCsv } from '../lib/offlinePredictions';
import { printElement } from '../lib/print';

interface ExpenseRow {
  id: number | string;
  local_id?: string;
  category: string;
  amount: number | string;
  description: string | null;
  seller_name?: string;
  created_at: string;
}

interface DashboardZData {
  today_revenue: number;
  today_sales_count: number;
  today_discount: number;
  today_gross_profit?: number;
  today_net_profit?: number;
  today_expenses?: number;
  today_units_sold: number;
  payment_methods_today: { payment_method: string; sales_count: string; revenue: string }[];
  by_seller_today: { seller_name: string; sales_count: string; revenue: string }[];
}

const EXPENSE_CATEGORIES = [
  'Fuel / Generator',
  'Electricity / Water',
  'Transport / Delivery',
  'Packaging / Bags',
  'Rent / Maintenance',
  'Staff / Allowance',
  'General',
];

export function ZReportExpenses({ onExpensesChanged }: { onExpensesChanged?: () => void }) {
  const t = useT();
  const toast = useToast();
  const { user, store } = useAuth();
  const reportRef = useRef<HTMLDivElement>(null);
  const [todayData, setTodayData] = useState<DashboardZData | null>(null);
  const [expenses, setExpenses] = useState<ExpenseRow[]>([]);
  const [loading, setLoading] = useState(true);

  // Add expense form
  const [category, setCategory] = useState(EXPENSE_CATEGORIES[0]);
  const [amount, setAmount] = useState('');
  const [description, setDescription] = useState('');
  const [saving, setSaving] = useState(false);

  // Cash drawer reconciliation
  const [openingFloat, setOpeningFloat] = useState('0');
  const [countedCash, setCountedCash] = useState('');

  const todayIso = localIsoDate();

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [dash, exp] = await Promise.all([
        api.get<DashboardZData>('/reports/dashboard', { timeout: 5000 }),
        api.get<{ expenses: ExpenseRow[]; total_amount: number }>(`/expenses?from=${todayIso}&to=${todayIso}&limit=100`, {
          timeout: 5000,
        }),
      ]);
      const serverExp = Array.isArray(exp?.expenses) ? exp.expenses : [];
      await cacheOnlineExpenses(serverExp).catch(() => {});
      const [localNegExp, unsyncedSales] = await Promise.all([
        db.expenses.filter((e) => e.id < 0).toArray().catch(() => []),
        db.salesQueue.where('status').anyOf(['pending', 'error']).toArray().catch(() => []),
      ]);
      const localNegToday = localNegExp.filter((e) => localIsoDate(new Date(e.created_at)) === todayIso);
      const unsyncedToday = unsyncedSales.filter((s) => localIsoDate(new Date(s.created_at)) === todayIso);

      // Merge today's unsynced local till sales into the server Z-Report snapshot
      // so cash-in-drawer reconciliation never undercounts queued transactions.
      let mergedDash = dash;
      if (unsyncedToday.length > 0 && dash) {
        const payMap = new Map<string, { sales_count: number; revenue: number }>();
        for (const row of dash.payment_methods_today || []) {
          payMap.set(row.payment_method, {
            sales_count: Number(row.sales_count) || 0,
            revenue: Number(row.revenue) || 0,
          });
        }
        let extraRev = 0;
        let extraDisc = 0;
        let extraUnits = 0;
        for (const s of unsyncedToday) {
          const amt = Number(s.total) || 0;
          extraRev += amt;
          extraDisc += Number(s.discount) || 0;
          extraUnits += (s.items || []).reduce((acc, it) => acc + (Number(it.quantity) || 0), 0);
          const pm = s.payment_method || 'cash';
          const cur = payMap.get(pm) || { sales_count: 0, revenue: 0 };
          cur.sales_count += 1;
          cur.revenue += amt;
          payMap.set(pm, cur);
        }
        mergedDash = {
          ...dash,
          today_revenue: (Number(dash.today_revenue) || 0) + extraRev,
          today_sales_count: (Number(dash.today_sales_count) || 0) + unsyncedToday.length,
          today_discount: (Number(dash.today_discount) || 0) + extraDisc,
          today_units_sold: (Number(dash.today_units_sold) || 0) + extraUnits,
          payment_methods_today: [...payMap.entries()].map(([pm, v]) => ({
            payment_method: pm,
            sales_count: String(v.sales_count),
            revenue: String(v.revenue),
          })),
        };
      }

      setTodayData(mergedDash);
      setExpenses([...localNegToday, ...serverExp]);
    } catch {
      // Offline fallback from Dexie
      const [localExp, localSales] = await Promise.all([
        db.expenses.toArray(),
        db.salesQueue.toArray(),
      ]);
      const todayExp = localExp.filter((e) => localIsoDate(new Date(e.created_at)) === todayIso);
      const todaySales = localSales.filter((s) => localIsoDate(new Date(s.created_at)) === todayIso);
      const payMap = new Map<string, { sales_count: number; revenue: number }>();
      let rev = 0;
      let disc = 0;
      let units = 0;
      for (const s of todaySales) {
        rev += Number(s.total) || 0;
        disc += Number(s.discount) || 0;
        units += (s.items || []).reduce((acc, it) => acc + (Number(it.quantity) || 0), 0);
        const pm = s.payment_method || 'cash';
        const cur = payMap.get(pm) || { sales_count: 0, revenue: 0 };
        cur.sales_count += 1;
        cur.revenue += Number(s.total) || 0;
        payMap.set(pm, cur);
      }
      setExpenses(todayExp);
      setTodayData({
        today_revenue: rev,
        today_sales_count: todaySales.length,
        today_discount: disc,
        today_expenses: todayExp.reduce((s, e) => s + (Number(e.amount) || 0), 0),
        today_units_sold: units,
        payment_methods_today: [...payMap.entries()].map(([pm, v]) => ({
          payment_method: pm,
          sales_count: String(v.sales_count),
          revenue: String(v.revenue),
        })),
        by_seller_today: [],
      });
    } finally {
      setLoading(false);
    }
  }, [todayIso]);

  useEffect(() => {
    load();
  }, [load]);

  const totalExpensesToday = useMemo(
    () => expenses.reduce((sum, e) => sum + (Number(e.amount) || 0), 0),
    [expenses]
  );

  const cashSalesToday = useMemo(() => {
    const row = todayData?.payment_methods_today?.find((p) => p.payment_method === 'cash');
    return Number(row?.revenue || 0);
  }, [todayData]);

  const expectedCashInDrawer = (Number(openingFloat) || 0) + cashSalesToday - totalExpensesToday;
  const hasCountedCash = countedCash.trim() !== '' && Number.isFinite(Number(countedCash));
  const cashVariance = hasCountedCash ? Number(countedCash) - expectedCashInDrawer : 0;

  async function handleAddExpense(e: React.FormEvent) {
    e.preventDefault();
    const numAmt = Number(amount);
    if (!Number.isFinite(numAmt) || numAmt <= 0) {
      toast.error(t('zreport.invalidAmount'));
      return;
    }
    setSaving(true);
    const localId = crypto.randomUUID ? crypto.randomUUID() : `exp-${Date.now()}`;
    const payload = {
      local_id: localId,
      category,
      amount: numAmt,
      description: description.trim() || null,
      created_at: new Date().toISOString(),
    };
    try {
      try {
        const created = await api.post<any>('/expenses', payload, { timeout: 5000 });
        if (created?.id) {
          await db.expenses
            .put({
              id: Number(created.id),
              local_id: created.local_id || localId,
              category: created.category || category,
              amount: Number(created.amount ?? numAmt),
              description: created.description ?? payload.description,
              seller_id: Number(created.seller_id ?? user?.id ?? 0),
              created_at: created.created_at || payload.created_at,
            })
            .catch(() => {});
        }
      } catch (err) {
        if (!shouldFallBackOffline(err)) throw err;
        await recordOfflineExpense({
          local_id: localId,
          category,
          amount: numAmt,
          description: description.trim() || null,
          seller_id: user?.id || 0,
          created_at: payload.created_at,
        });
      }
      setAmount('');
      setDescription('');
      toast.success(t('zreport.expenseSaved'));
      await load();
      onExpensesChanged?.();
    } catch (err: any) {
      toast.error(err?.message || t('zreport.saveFailed'));
    } finally {
      setSaving(false);
    }
  }

  async function handleDeleteExpense(exp: ExpenseRow) {
    try {
      if (typeof exp.id === 'number' && exp.id > 0) {
        try {
          await api.del(`/expenses/${exp.id}`, { timeout: 5000 });
          await db.expenses.delete(exp.id).catch(() => {});
        } catch (err) {
          if (!shouldFallBackOffline(err)) throw err;
          await deleteOfflineExpense(exp);
        }
      } else {
        await deleteOfflineExpense(exp);
      }
      toast.success(t('zreport.expenseDeleted'));
      await load();
      onExpensesChanged?.();
    } catch (err: any) {
      toast.error(err?.message || t('zreport.removeFailed'));
    }
  }

  function handleExportZReport() {
    if (!todayData) return;
    downloadCsv(
      `magida-z-report-${todayIso}.csv`,
      // Export only (nothing reads this file back), so it follows the till's language.
      [t('zreport.csvMetric'), t('zreport.csvValue')],
      [
        [t('zreport.csvStore'), store?.name || 'MAGIDA'],
        [t('receipt.date'), todayIso],
        [t('mySales.transactions'), todayData.today_sales_count],
        [t('zreport.csvUnitsSold'), todayData.today_units_sold],
        [t('zreport.totalSales'), todayData.today_revenue],
        [t('zreport.csvDiscounts'), todayData.today_discount],
        [t('zreport.cashSales'), cashSalesToday],
        [t('zreport.openingFloat'), Number(openingFloat) || 0],
        [t('zreport.expensesToday'), totalExpensesToday],
        [t('zreport.expectedDrawer'), expectedCashInDrawer],
        [t('zreport.countedCash'), hasCountedCash ? Number(countedCash) : ''],
        [t('zreport.variance'), hasCountedCash ? cashVariance : ''],
      ]
    );
  }

  return (
    <div className="space-y-4 animate-fade-in">
      {/* Daily Z-Report & Cash Reconciliation */}
      <div ref={reportRef} className="card p-4 sm:p-5 space-y-4">
        <div className="flex items-start justify-between gap-3 flex-wrap">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-2xl bg-stone-900 dark:bg-stone-100 text-white dark:text-stone-900 flex items-center justify-center">
              <Calculator size={16} />
            </div>
            <div>
              <h2 className="font-display font-bold text-sm sm:text-base">{t('zreport.title')}</h2>
              <p className="text-xs text-stone-400">
                {store?.name || 'MAGIDA'} · {todayIso}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2 print:hidden">
            <button onClick={handleExportZReport} className="btn-secondary !py-2 !min-h-[36px] !px-3 text-xs">
              <Download size={14} /> {t('zreport.exportCsv')}
            </button>
            <button onClick={() => printElement(reportRef.current)} className="btn-primary !py-2 !min-h-[36px] !px-3.5 text-xs">
              <Printer size={14} /> {t('zreport.print')}
            </button>
          </div>
        </div>

        {loading ? (
          <div className="py-8 flex justify-center text-stone-400">
            <Loader2 size={20} className="animate-spin" />
          </div>
        ) : (
          <>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
              <div className="inset-well">
                <div className="text-[11px] text-stone-400">{t('zreport.totalSales')}</div>
                <div className="font-display font-bold text-base sm:text-lg tabular-nums mt-0.5">
                  {formatMoney(todayData?.today_revenue || 0)}
                </div>
                <div className="text-[10px] text-stone-400">{t('zreport.salesCount', { count: todayData?.today_sales_count || 0 })}</div>
              </div>
              <div className="inset-well">
                <div className="text-[11px] text-stone-400">{t('zreport.cashSales')}</div>
                <div className="font-display font-bold text-base sm:text-lg tabular-nums mt-0.5">
                  {formatMoney(cashSalesToday)}
                </div>
              </div>
              <div className="inset-well">
                <div className="text-[11px] text-stone-400">{t('zreport.expensesToday')}</div>
                <div className="font-display font-bold text-base sm:text-lg tabular-nums mt-0.5 text-rose-600 dark:text-rose-400">
                  -{formatMoney(totalExpensesToday)}
                </div>
              </div>
              <div className="inset-well">
                <div className="text-[11px] text-stone-400">{t('zreport.expectedDrawer')}</div>
                <div className="font-display font-bold text-base sm:text-lg tabular-nums mt-0.5 text-emerald-700 dark:text-emerald-400">
                  {formatMoney(expectedCashInDrawer)}
                </div>
              </div>
            </div>

            {/* Payment method breakdown for Z-Report */}
            {(todayData?.payment_methods_today?.length || 0) > 0 && (
              <div className="flex flex-wrap gap-2">
                {todayData!.payment_methods_today.map((pm) => (
                  <div
                    key={pm.payment_method}
                    className="px-3 py-1.5 rounded-xl bg-stone-100/80 dark:bg-stone-800/70 text-xs flex items-center gap-2"
                  >
                    <span className="font-semibold">{paymentLabel(pm.payment_method, t)}</span>
                    <span className="text-stone-400">({pm.sales_count})</span>
                    <span className="font-bold tabular-nums">{formatMoney(Number(pm.revenue))}</span>
                  </div>
                ))}
              </div>
            )}

            {/* Cash Drawer Counter */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-2 border-t border-stone-200/60 dark:border-stone-800">
              <div>
                <label className="label">{t('zreport.openingFloat')}</label>
                <input
                  type="number"
                  min={0}
                  className="input"
                  value={openingFloat}
                  onChange={(e) => setOpeningFloat(e.target.value)}
                />
              </div>
              <div>
                <label className="label">{t('zreport.countedCash')}</label>
                <input
                  type="number"
                  min={0}
                  className="input"
                  placeholder={String(Math.max(0, Math.round(expectedCashInDrawer)))}
                  value={countedCash}
                  onChange={(e) => setCountedCash(e.target.value)}
                />
              </div>
              <div className="flex flex-col justify-end">
                <div className="inset-well !py-2.5 flex items-center justify-between">
                  <span className="text-xs text-stone-500">{t('zreport.variance')}</span>
                  {hasCountedCash ? (
                    <span
                      className={`font-display font-bold text-sm tabular-nums flex items-center gap-1 ${
                        Math.abs(cashVariance) < 1
                          ? 'text-emerald-600'
                          : cashVariance > 0
                            ? 'text-sky-600'
                            : 'text-rose-600'
                      }`}
                    >
                      {Math.abs(cashVariance) < 1 ? <CheckCircle2 size={14} /> : <AlertTriangle size={14} />}
                      {cashVariance >= 0 ? '+' : ''}
                      {formatMoney(cashVariance)}
                    </span>
                  ) : (
                    <span className="text-xs text-stone-400">—</span>
                  )}
                </div>
              </div>
            </div>
          </>
        )}
      </div>

      {/* Shop Expenses Logger (feeds directly into Net Profit & Business Predictions!) */}
      <div className="grid grid-cols-1 lg:grid-cols-5 gap-4">
        <form onSubmit={handleAddExpense} className="card p-4 sm:p-5 space-y-3 lg:col-span-2 print:hidden">
          <div className="flex items-center gap-2">
            <Receipt size={16} className="text-stone-500" />
            <h3 className="font-display font-bold text-sm">{t('zreport.logExpenseTitle')}</h3>
          </div>
          <p className="text-xs text-stone-400">{t('zreport.logExpenseHint')}</p>

          <div>
            <label className="label">{t('zreport.category')}</label>
            <select className="input" value={category} onChange={(e) => setCategory(e.target.value)}>
              {EXPENSE_CATEGORIES.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="label">{t('zreport.amount')}</label>
            <input
              type="number"
              min={1}
              step="any"
              required
              className="input"
              placeholder="5000"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
            />
          </div>
          <div>
            <label className="label">{t('zreport.note')}</label>
            <input
              type="text"
              className="input"
              placeholder={t('zreport.notePlaceholder')}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
            />
          </div>

          <button type="submit" disabled={saving} className="btn-primary w-full">
            {saving ? <Loader2 size={14} className="animate-spin" /> : <Plus size={14} />}
            <span>{t('zreport.addExpense')}</span>
          </button>
        </form>

        <div className="card p-4 sm:p-5 space-y-3 lg:col-span-3">
          <div className="flex items-center justify-between">
            <h3 className="font-display font-bold text-sm">{t('zreport.expensesListTitle')}</h3>
            <span className="badge-neutral tabular-nums">{formatMoney(totalExpensesToday)}</span>
          </div>

          {expenses.length === 0 ? (
            <div className="inset-well py-10 text-center text-xs text-stone-400">{t('zreport.noExpenses')}</div>
          ) : (
            <div className="divide-y divide-stone-200/60 dark:divide-stone-800">
              {expenses.map((exp) => (
                <div key={String(exp.id || exp.local_id)} className="py-2.5 flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className="font-semibold text-xs sm:text-sm truncate">{exp.category}</div>
                    <div className="text-[11px] text-stone-400 truncate">
                      {exp.description || formatDateTime(exp.created_at)}
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <span className="font-bold text-xs sm:text-sm tabular-nums text-rose-600 dark:text-rose-400">
                      -{formatMoney(Number(exp.amount))}
                    </span>
                    <button
                      type="button"
                      onClick={() => handleDeleteExpense(exp)}
                      className="p-1.5 rounded-full hover:bg-rose-50 dark:hover:bg-rose-950/50 text-stone-400 hover:text-rose-600 transition print:hidden"
                      aria-label={t('common.remove')}
                    >
                      <Trash2 size={13} />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
