/**
 * Offline Business Predictions & CSV Export utilities.
 *
 * Mirrors backend/lib/predictions.js locally using Dexie salesQueue, expenses,
 * products, and customers so the Reports -> Predictions tab continues working
 * seamlessly even when the device is completely offline.
 */

import { db } from '../db/dexie';
import { localIsoDate } from './format';

export interface StockoutRiskItem {
  product_id: number;
  name: string;
  unit: string;
  stock: number;
  velocity: number;
  days_to_stockout: number | null;
  suggested_quantity: number;
  estimated_cost: number;
  status: string;
  price: number;
  category_name: string;
  at_risk_units: number;
  at_risk_revenue: number;
  at_risk_profit: number;
  supplier_name?: string | null;
}

export interface CategoryForecastItem {
  category_name: string;
  recent_14d_revenue: number;
  prev_14d_revenue: number;
  units_14d: number;
  growth_pct: number;
  projected_revenue: number;
  trend: 'growing' | 'stable' | 'declining';
}

export interface PredictionSignal {
  id: string;
  severity: 'critical' | 'warning' | 'opportunity' | 'positive';
  title_key: string;
  body_key: string;
  vars: Record<string, number | string>;
  route: string;
}

export interface BusinessPredictionsData {
  generated_at: string;
  today: string;
  horizon_days: number;
  offline_computed?: boolean;
  confidence: {
    score: number;
    level: 'high' | 'medium' | 'low';
    history_days: number;
    active_sales_days: number;
  };
  health_score: number;
  kpis: {
    projected_revenue: number;
    projected_revenue_low: number;
    projected_revenue_high: number;
    projected_cogs: number;
    projected_gross_profit: number;
    projected_expenses: number;
    projected_net_profit: number;
    projected_net_margin_pct: number;
    projected_orders: number;
    projected_daily_revenue: number;
    daily_expense_burn: number;
    gross_margin_pct: number;
    momentum_pct: number;
    break_even_daily_revenue: number;
    pending_po_commitment: number;
    projected_net_cashflow: number;
    restock_capital_needed: number;
    revenue_at_risk_stockout: number;
    profit_at_risk_stockout: number;
    dead_stock_value: number;
    inventory_cost_value: number;
    inventory_retail_value: number;
  };
  seasonality: {
    dow_factors: number[];
    peak_day_index: number;
    peak_day_name: string;
    slow_day_index: number;
    slow_day_name: string;
  };
  history_series: { date: string; revenue: number; gross_profit: number; expenses: number; orders: number }[];
  forecast_series: {
    date: string;
    dow: number;
    revenue: number;
    revenue_low: number;
    revenue_high: number;
    gross_profit: number;
    expenses: number;
    net_profit: number;
    orders: number;
  }[];
  stockout_risks: StockoutRiskItem[];
  category_forecasts: CategoryForecastItem[];
  customer_outlook: {
    total_customers: number;
    vip_count: number;
    loyal_count: number;
    at_risk_count: number;
    lost_count: number;
    repeat_rate_pct: number;
    recoverable_revenue: number;
  };
  payment_forecast: { payment_method: string; share_pct: number; projected_revenue: number }[];
  signals: PredictionSignal[];
  ai_outlook?: {
    headline: string | null;
    outlook: string | null;
    priorities: string[];
    provider: string;
  } | null;
}

function addDaysIso(iso: string, offset: number): string {
  const [y, m, d] = iso.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  dt.setUTCDate(dt.getUTCDate() + offset);
  return dt.toISOString().slice(0, 10);
}

function dowOf(iso: string): number {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

export async function computeOfflineBusinessPredictions(horizonDays: 7 | 30 | 90 = 30): Promise<BusinessPredictionsData> {
  const todayIso = localIsoDate();
  const [sales, expenses, products, customers] = await Promise.all([
    db.salesQueue.toArray(),
    db.expenses.toArray(),
    db.products.filter((p) => p.active !== false).toArray(),
    db.customers.toArray(),
  ]);

  const byDay = new Map<string, { revenue: number; cogs: number; orders: number; expenses: number }>();
  const units14ByProd = new Map<number, number>();
  const catRevRecent = new Map<string, number>();
  const catRevPrev = new Map<string, number>();
  const payTotals = new Map<string, number>();

  const cutoff14 = addDaysIso(todayIso, -13);
  const cutoff28 = addDaysIso(todayIso, -27);
  const cutoff90 = addDaysIso(todayIso, -89);

  for (const s of sales) {
    const day = localIsoDate(new Date(s.created_at));
    if (day < cutoff90) continue;
    const rev = Number(s.total) || 0;
    const cogs = (s.items || []).reduce((acc, it) => acc + (Number(it.cost_price) || 0) * (Number(it.quantity) || 0), 0);
    const cur = byDay.get(day) || { revenue: 0, cogs: 0, orders: 0, expenses: 0 };
    cur.revenue += rev;
    cur.cogs += cogs;
    cur.orders += 1;
    byDay.set(day, cur);

    const pm = s.payment_method || 'cash';
    payTotals.set(pm, (payTotals.get(pm) || 0) + rev);

    for (const it of s.items || []) {
      const cat = it.category_name || 'Uncategorised';
      if (day >= cutoff14) {
        if (it.product_id) units14ByProd.set(it.product_id, (units14ByProd.get(it.product_id) || 0) + (Number(it.quantity) || 0));
        catRevRecent.set(cat, (catRevRecent.get(cat) || 0) + (Number(it.subtotal) || 0));
      } else if (day >= cutoff28) {
        catRevPrev.set(cat, (catRevPrev.get(cat) || 0) + (Number(it.subtotal) || 0));
      }
    }
  }

  for (const e of expenses) {
    const day = localIsoDate(new Date(e.created_at));
    if (day < cutoff90) continue;
    const cur = byDay.get(day) || { revenue: 0, cogs: 0, orders: 0, expenses: 0 };
    cur.expenses += Number(e.amount) || 0;
    byDay.set(day, cur);
  }

  const dates = [...byDay.keys()].sort();
  const startIso = dates[0] && dates[0] <= todayIso ? dates[0] : todayIso;
  const grid: { date: string; dow: number; revenue: number; gross_profit: number; expenses: number; orders: number }[] = [];
  let cursor = startIso;
  while (cursor <= todayIso && grid.length < 90) {
    const d = byDay.get(cursor) || { revenue: 0, cogs: 0, orders: 0, expenses: 0 };
    grid.push({
      date: cursor,
      dow: dowOf(cursor),
      revenue: Math.round(d.revenue),
      gross_profit: Math.round(d.revenue - d.cogs),
      expenses: Math.round(d.expenses),
      orders: d.orders,
    });
    cursor = addDaysIso(cursor, 1);
  }

  const n = Math.max(1, grid.length);
  const activeSalesDays = grid.filter((g) => g.orders > 0 || g.revenue > 0).length;
  const totalRev = grid.reduce((s, g) => s + g.revenue, 0);
  const totalGp = grid.reduce((s, g) => s + g.gross_profit, 0);
  const totalExp = grid.reduce((s, g) => s + g.expenses, 0);
  const avgDailyRev = totalRev / n;
  const avgDailyOrders = grid.reduce((s, g) => s + g.orders, 0) / n;
  const dailyExpBurn = Math.round(totalExp / n);
  const grossMarginRatio = totalRev > 0 ? Math.max(0.05, Math.min(0.95, totalGp / totalRev)) : 0.25;

  const forecastSeries = Array.from({ length: horizonDays }, (_, i) => {
    const date = addDaysIso(todayIso, i + 1);
    const rev = Math.round(avgDailyRev);
    const gp = Math.round(rev * grossMarginRatio);
    return {
      date,
      dow: dowOf(date),
      revenue: rev,
      revenue_low: Math.round(rev * 0.78),
      revenue_high: Math.round(rev * 1.22),
      gross_profit: gp,
      expenses: dailyExpBurn,
      net_profit: gp - dailyExpBurn,
      orders: Math.round(avgDailyOrders),
    };
  });

  const projRev = forecastSeries.reduce((s, f) => s + f.revenue, 0);
  const projLow = forecastSeries.reduce((s, f) => s + f.revenue_low, 0);
  const projHigh = forecastSeries.reduce((s, f) => s + f.revenue_high, 0);
  const projGp = forecastSeries.reduce((s, f) => s + f.gross_profit, 0);
  const projExp = dailyExpBurn * horizonDays;
  const projNet = projGp - projExp;

  let invCost = 0;
  let invRetail = 0;
  const stockoutRisks: StockoutRiskItem[] = [];
  let restockCapital = 0;
  let revAtRisk = 0;
  let profitAtRisk = 0;

  for (const p of products) {
    const stock = Number(p.stock_quantity) || 0;
    const price = Number(p.price) || 0;
    const cost = Number(p.cost) || 0;
    invCost += stock * cost;
    invRetail += stock * price;
    const vel = (units14ByProd.get(p.id) || 0) / 14;
    if (vel > 0) {
      const daysLeft = stock <= 0 ? 0 : stock / vel;
      if (daysLeft < horizonDays) {
        const missDays = Math.max(0, horizonDays - daysLeft);
        const atRiskUnits = Math.round(missDays * vel * 10) / 10;
        const atRiskR = Math.round(atRiskUnits * price);
        const atRiskP = Math.round(atRiskUnits * Math.max(0, price - cost));
        const sugQty = Math.max(1, Math.ceil(vel * 17 - stock));
        const estCost = Math.round(sugQty * cost);
        restockCapital += estCost;
        revAtRisk += atRiskR;
        profitAtRisk += atRiskP;
        stockoutRisks.push({
          product_id: p.id,
          name: p.name,
          unit: p.unit || 'pcs',
          stock,
          velocity: Number(vel.toFixed(2)),
          days_to_stockout: Number(daysLeft.toFixed(1)),
          suggested_quantity: sugQty,
          estimated_cost: estCost,
          status: stock <= 0 ? 'out_of_stock' : daysLeft <= 3 ? 'critical' : 'reorder',
          price,
          category_name: p.category_name || 'Uncategorised',
          at_risk_units: atRiskUnits,
          at_risk_revenue: atRiskR,
          at_risk_profit: atRiskP,
        });
      }
    }
  }
  stockoutRisks.sort((a, b) => b.at_risk_revenue - a.at_risk_revenue);

  const allCats = new Set([...catRevRecent.keys(), ...catRevPrev.keys()]);
  const categoryForecasts: CategoryForecastItem[] = [...allCats]
    .map((cat) => {
      const r14 = catRevRecent.get(cat) || 0;
      const p14 = catRevPrev.get(cat) || 0;
      const gPct = p14 > 0 ? Math.round(((r14 - p14) / p14) * 100) : r14 > 0 ? 100 : 0;
      return {
        category_name: cat,
        recent_14d_revenue: Math.round(r14),
        prev_14d_revenue: Math.round(p14),
        units_14d: 0,
        growth_pct: gPct,
        projected_revenue: Math.round((r14 / 14) * horizonDays),
        trend: (gPct >= 10 ? 'growing' : gPct <= -10 ? 'declining' : 'stable') as 'growing' | 'stable' | 'declining',
      };
    })
    .sort((a, b) => b.projected_revenue - a.projected_revenue)
    .slice(0, 10);

  const payTotalAll = [...payTotals.values()].reduce((s, v) => s + v, 0);
  const paymentForecast = [...payTotals.entries()].map(([pm, rev]) => ({
    payment_method: pm,
    share_pct: payTotalAll > 0 ? Math.round((rev / payTotalAll) * 100) : 0,
    projected_revenue: payTotalAll > 0 ? Math.round((projRev * rev) / payTotalAll) : 0,
  }));

  const confScore = Math.max(15, Math.min(85, Math.round((activeSalesDays / 21) * 75)));

  return {
    generated_at: new Date().toISOString(),
    today: todayIso,
    horizon_days: horizonDays,
    offline_computed: true,
    confidence: {
      score: confScore,
      level: confScore >= 70 ? 'high' : confScore >= 40 ? 'medium' : 'low',
      history_days: n,
      active_sales_days: activeSalesDays,
    },
    health_score: Math.max(25, Math.min(95, projNet >= 0 ? 72 : 45)),
    kpis: {
      projected_revenue: projRev,
      projected_revenue_low: projLow,
      projected_revenue_high: projHigh,
      projected_cogs: Math.max(0, projRev - projGp),
      projected_gross_profit: projGp,
      projected_expenses: projExp,
      projected_net_profit: projNet,
      projected_net_margin_pct: projRev > 0 ? Math.round((projNet / projRev) * 100) : 0,
      projected_orders: forecastSeries.reduce((s, f) => s + f.orders, 0),
      projected_daily_revenue: Math.round(projRev / horizonDays),
      daily_expense_burn: dailyExpBurn,
      gross_margin_pct: Math.round(grossMarginRatio * 100),
      momentum_pct: 0,
      break_even_daily_revenue: dailyExpBurn > 0 ? Math.round(dailyExpBurn / grossMarginRatio) : 0,
      pending_po_commitment: 0,
      projected_net_cashflow: projNet,
      restock_capital_needed: restockCapital,
      revenue_at_risk_stockout: revAtRisk,
      profit_at_risk_stockout: profitAtRisk,
      dead_stock_value: 0,
      inventory_cost_value: Math.round(invCost),
      inventory_retail_value: Math.round(invRetail),
    },
    seasonality: {
      dow_factors: [1, 1, 1, 1, 1, 1, 1],
      peak_day_index: 6,
      peak_day_name: DAY_NAMES[6],
      slow_day_index: 0,
      slow_day_name: DAY_NAMES[0],
    },
    history_series: grid.slice(-30),
    forecast_series: forecastSeries,
    stockout_risks: stockoutRisks.slice(0, 12),
    category_forecasts: categoryForecasts,
    customer_outlook: {
      total_customers: customers.length,
      vip_count: 0,
      loyal_count: customers.filter((c) => c.visit_count >= 5).length,
      at_risk_count: 0,
      lost_count: 0,
      repeat_rate_pct:
        customers.length > 0 ? Math.round((customers.filter((c) => c.visit_count >= 2).length / customers.length) * 100) : 0,
      recoverable_revenue: 0,
    },
    payment_forecast: paymentForecast,
    signals: [],
    ai_outlook: null,
  };
}

/** Safe RFC-4180 CSV download helper with UTF-8 BOM for clean Excel opening. */
export function downloadCsv(filename: string, headers: string[], rows: (string | number | null | undefined)[][]) {
  const esc = (val: string | number | null | undefined) => {
    const s = val == null ? '' : String(val);
    return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const csv = '\uFEFF' + [headers.map(esc).join(','), ...rows.map((r) => r.map(esc).join(','))].join('\r\n');
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
