/**
 * MAGIDA BUSINESS PREDICTIONS — Full-store multi-signal forecasting engine.
 *
 * Pure deterministic statistical forecasting over every real business signal
 * available in the store:
 *  - Trailing daily sales (revenue, COGS, gross profit, order volume, weekday seasonality)
 *  - Operating expenses (daily burn rate, expense-to-revenue pressure, break-even)
 *  - Inventory & velocity (stockout countdowns, lost-revenue exposure, reorder capital)
 *  - Category momentum (recent 14d vs prior 14d growth trajectories)
 *  - Customer retention (VIP / loyal / at-risk / lost recoverable revenue)
 *  - Pending purchase orders & payment-method liquidity mix
 *
 * Zero SQL, zero external network calls, 100% reproducible and unit-testable.
 */

const {
  analyseProduct,
  reorderList,
  deadStockList,
  vipThresholdFor,
  segmentCustomer,
} = require('./forecast');

const VALID_HORIZONS = new Set([7, 30, 90]);

function round2(n) {
  return Math.round((Number(n) || 0) * 100) / 100;
}

function clamp(n, min, max) {
  return Math.max(min, Math.min(max, n));
}

function parseIsoDay(iso) {
  const [y, m, d] = String(iso || '').split('-').map(Number);
  if (!y || !m || !d) return null;
  return new Date(Date.UTC(y, m - 1, d));
}

function addDaysIso(iso, offsetDays) {
  const dt = parseIsoDay(iso);
  if (!dt) return iso;
  dt.setUTCDate(dt.getUTCDate() + offsetDays);
  return dt.toISOString().slice(0, 10);
}

function dayOfWeekUtc(iso) {
  const dt = parseIsoDay(iso);
  return dt ? dt.getUTCDay() : 0; // 0=Sun..6=Sat
}

/**
 * Build a contiguous calendar-day array up to `todayIso` (spanning `lookbackDays`
 * or since the store's first recorded sale, whichever is shorter, minimum 1 day).
 */
function buildDailyGrid(dailySales, dailyExpenses, todayIso, maxLookback = 90) {
  const salesMap = new Map();
  let earliest = null;

  for (const row of dailySales || []) {
    const day = String(row.date || row.bucket || '').slice(0, 10);
    if (!day) continue;
    const prev = salesMap.get(day) || { revenue: 0, cogs: 0, profit: 0, discount: 0, sales_count: 0, units_sold: 0 };
    const rev = Number(row.revenue) || 0;
    const cogs = Number(row.cogs) || 0;
    const profit = row.profit != null ? Number(row.profit) : rev - cogs;
    salesMap.set(day, {
      revenue: prev.revenue + rev,
      cogs: prev.cogs + cogs,
      profit: prev.profit + profit,
      discount: prev.discount + (Number(row.discount) || 0),
      sales_count: prev.sales_count + (Number(row.sales_count) || 0),
      units_sold: prev.units_sold + (Number(row.units_sold) || 0),
    });
    if (!earliest || day < earliest) earliest = day;
  }

  const expMap = new Map();
  for (const row of dailyExpenses || []) {
    const day = String(row.date || row.bucket || '').slice(0, 10);
    if (!day) continue;
    expMap.set(day, (expMap.get(day) || 0) + (Number(row.amount) || 0));
    if (!earliest || day < earliest) earliest = day;
  }

  const floorDate = addDaysIso(todayIso, -(maxLookback - 1));
  const startIso = earliest && earliest > floorDate && earliest <= todayIso ? earliest : earliest ? floorDate : todayIso;

  const startDt = parseIsoDay(startIso);
  const endDt = parseIsoDay(todayIso);
  if (!startDt || !endDt || startDt > endDt) {
    return [{ date: todayIso, dow: dayOfWeekUtc(todayIso), revenue: 0, cogs: 0, profit: 0, discount: 0, sales_count: 0, units_sold: 0, expenses: 0 }];
  }

  const grid = [];
  const totalDays = Math.min(maxLookback, Math.floor((endDt - startDt) / 86400000) + 1);
  for (let i = 0; i < totalDays; i++) {
    const date = addDaysIso(startIso, i);
    const s = salesMap.get(date) || { revenue: 0, cogs: 0, profit: 0, discount: 0, sales_count: 0, units_sold: 0 };
    const exp = expMap.get(date) || 0;
    grid.push({
      date,
      dow: dayOfWeekUtc(date),
      revenue: round2(s.revenue),
      cogs: round2(s.cogs),
      profit: round2(s.profit),
      discount: round2(s.discount),
      sales_count: Math.round(s.sales_count),
      units_sold: round2(s.units_sold),
      expenses: round2(exp),
    });
  }
  return grid;
}

/**
 * Exponentially weighted linear trend + mean over a numeric daily series.
 * Gives recent days higher weight while preventing single-day spikes from
 * producing absurd runaway forecasts.
 */
function fitWeightedTrend(values) {
  const n = values.length;
  if (n === 0) return { level: 0, slope: 0, mean: 0, stdDev: 0 };
  if (n === 1) return { level: Math.max(0, values[0]), slope: 0, mean: values[0], stdDev: 0 };

  const mean = values.reduce((a, b) => a + b, 0) / n;
  const variance = values.reduce((acc, v) => acc + (v - mean) ** 2, 0) / n;
  const stdDev = Math.sqrt(variance);

  // Recency-weighted least squares (half-life ~14 days)
  const decay = 0.95;
  let sw = 0;
  let sx = 0;
  let sy = 0;
  let sxx = 0;
  let sxy = 0;

  for (let i = 0; i < n; i++) {
    const w = Math.pow(decay, n - 1 - i);
    const x = i;
    const y = values[i];
    sw += w;
    sx += w * x;
    sy += w * y;
    sxx += w * x * x;
    sxy += w * x * y;
  }

  const denom = sw * sxx - sx * sx;
  let rawSlope = denom > 1e-9 ? (sw * sxy - sx * sy) / denom : 0;

  // Exponential smoothing level at the end of history
  const alpha = n >= 14 ? 0.18 : 0.3;
  let ewma = values[0];
  for (let i = 1; i < n; i++) {
    ewma = alpha * values[i] + (1 - alpha) * ewma;
  }

  // Blend EWMA and weighted mean so a quiet single day doesn't collapse baseline
  const weightedMean = sw > 0 ? sy / sw : mean;
  const level = Math.max(0, 0.55 * ewma + 0.45 * weightedMean);

  // Shrink slope toward 0 when history is very short (< 7 days) & clamp daily change
  const maturity = clamp((n - 3) / 18, 0, 1);
  const maxDailySlope = Math.max(level * 0.018, 0); // max ~1.8%/day trend before damping
  const slope = clamp(rawSlope * maturity, -maxDailySlope, maxDailySlope);

  return { level, slope, mean, stdDev };
}

/**
 * Day-of-week seasonality indices (0=Sun..6=Sat), shrunk toward 1.0 when sparse.
 */
function computeDowSeasonality(grid) {
  const buckets = Array.from({ length: 7 }, () => ({ sum: 0, count: 0 }));
  let totalRev = 0;
  let totalCount = 0;
  for (const row of grid) {
    buckets[row.dow].sum += row.revenue;
    buckets[row.dow].count += 1;
    totalRev += row.revenue;
    totalCount += 1;
  }
  const overallAvg = totalCount > 0 ? totalRev / totalCount : 0;
  if (!(overallAvg > 0)) return Array(7).fill(1);

  // Require at least ~3 weeks of data for full seasonality weight
  const shrink = clamp((totalCount - 6) / 21, 0, 1);
  const raw = buckets.map((b) => {
    if (b.count < 2) return 1;
    const ratio = b.sum / b.count / overallAvg;
    return clamp(1 + (ratio - 1) * shrink, 0.65, 1.45);
  });

  // Normalize so the 7-day average factor equals exactly 1.0
  const avgFactor = raw.reduce((a, b) => a + b, 0) / 7;
  return avgFactor > 0 ? raw.map((f) => Number((f / avgFactor).toFixed(3))) : Array(7).fill(1);
}

/**
 * Core full-business prediction computation.
 */
function computeBusinessPredictions(input, options = {}) {
  const rawHorizon = Number(options.horizonDays || input.horizonDays || 30);
  const horizonDays = VALID_HORIZONS.has(rawHorizon) ? rawHorizon : 30;
  const todayIso = input.todayIso || new Date().toISOString().slice(0, 10);

  const grid = buildDailyGrid(input.dailySales, input.dailyExpenses, todayIso, 90);
  const historyDays = grid.length;
  const activeSalesDays = grid.filter((d) => d.sales_count > 0 || d.revenue > 0).length;

  // Exclude today's incomplete partial day from trend/seasonality fitting when
  // sufficient closed historical days exist so morning visits don't skew forecasts down.
  const fitGrid = grid.length >= 4 && grid[grid.length - 1]?.date === todayIso ? grid.slice(0, -1) : grid;
  const revSeries = fitGrid.map((d) => d.revenue);
  const orderSeries = fitGrid.map((d) => d.sales_count);
  const expSeries = fitGrid.map((d) => d.expenses);

  const revModel = fitWeightedTrend(revSeries);
  const orderModel = fitWeightedTrend(orderSeries);
  const dowFactors = computeDowSeasonality(fitGrid);

  // Gross margin ratio from historical totals (fallback to catalog average margin if no sales yet)
  const histRevenue = grid.reduce((s, d) => s + d.revenue, 0);
  const histCogs = grid.reduce((s, d) => s + d.cogs, 0);
  const histGrossProfit = grid.reduce((s, d) => s + d.profit, 0);
  const histExpenses = grid.reduce((s, d) => s + d.expenses, 0);

  let catalogMarginRatio = 0.25;
  const products = Array.isArray(input.products) ? input.products : [];
  if (products.length > 0) {
    let sumPrice = 0;
    let sumMargin = 0;
    for (const p of products) {
      const price = Number(p.price) || 0;
      const cost = Number(p.cost) || 0;
      if (price > 0) {
        sumPrice += price;
        sumMargin += Math.max(0, price - cost);
      }
    }
    if (sumPrice > 0) catalogMarginRatio = clamp(sumMargin / sumPrice, 0.05, 0.85);
  }

  // Preserve genuine negative/zero margins rather than clamping up to +2%.
  const grossMarginRatio = histRevenue > 0 ? clamp(histGrossProfit / histRevenue, -0.5, 0.95) : catalogMarginRatio;

  // Daily expense burn rate (weighted average over last 30d vs full history)
  const recent30 = grid.slice(-30);
  const recent30ExpDaily = recent30.length > 0 ? recent30.reduce((s, d) => s + d.expenses, 0) / recent30.length : 0;
  const fullExpDaily = historyDays > 0 ? histExpenses / historyDays : 0;
  const dailyExpenseBurn = round2(historyDays >= 14 ? 0.65 * recent30ExpDaily + 0.35 * fullExpDaily : fullExpDaily);

  // Momentum: compare last 14 days vs previous 14 days (or split history in half if < 28d)
  let momentumPct = 0;
  if (historyDays >= 6) {
    const split = Math.min(14, Math.floor(historyDays / 2));
    const recentSlice = grid.slice(-split);
    const prevSlice = grid.slice(-split * 2, -split);
    const recentAvg = recentSlice.reduce((s, d) => s + d.revenue, 0) / split;
    const prevAvg = prevSlice.reduce((s, d) => s + d.revenue, 0) / split;
    if (prevAvg > 0) {
      momentumPct = round2(clamp(((recentAvg - prevAvg) / prevAvg) * 100, -85, 250));
    } else if (recentAvg > 0) {
      momentumPct = 100;
    }
  }

  // Empirical volatility for confidence bands (coefficient of variation)
  const cv = revModel.mean > 0 ? clamp(revModel.stdDev / revModel.mean, 0.1, 0.65) : 0.35;
  const bandHalfWidth = clamp(cv * 0.55, 0.1, 0.35);

  // Confidence score: rewards both sample depth and stability
  const depthScore = clamp((activeSalesDays / 28) * 65, 0, 65);
  const stabilityScore = activeSalesDays >= 3 ? clamp((1 - cv) * 35, 5, 35) : 5;
  const confidenceScore = Math.round(clamp(depthScore + stabilityScore, 10, 96));
  const confidenceLevel = confidenceScore >= 72 ? 'high' : confidenceScore >= 42 ? 'medium' : 'low';

  // Generate day-by-day forecast curve for [today + 1 .. today + horizonDays]
  const forecastSeries = [];
  let projectedRevenue = 0;
  let projectedRevenueLow = 0;
  let projectedRevenueHigh = 0;
  let projectedGrossProfit = 0;
  let projectedOrders = 0;

  let cumulativeSlopeEffect = 0;
  for (let step = 1; step <= horizonDays; step++) {
    // Damped trend (Holt damped-trend style: phi = 0.96 per day so 90d stays realistic)
    cumulativeSlopeEffect += revModel.slope * Math.pow(0.96, step - 1);
    const date = addDaysIso(todayIso, step);
    const dow = dayOfWeekUtc(date);
    const seasonal = dowFactors[dow] ?? 1;

    const baseRev = Math.max(0, (revModel.level + cumulativeSlopeEffect) * seasonal);
    // Uncertainty widens gently with square-root of horizon
    const spread = clamp(bandHalfWidth * (1 + Math.sqrt(step / 30) * 0.35), 0.1, 0.45);
    const revExpected = round2(baseRev);
    const revLow = round2(Math.max(0, baseRev * (1 - spread)));
    const revHigh = round2(baseRev * (1 + spread));
    const gpExpected = round2(revExpected * grossMarginRatio);
    const netExpected = round2(gpExpected - dailyExpenseBurn);
    const ordersExpected = Math.max(0, Math.round(Math.max(0, orderModel.level * seasonal)));

    projectedRevenue += revExpected;
    projectedRevenueLow += revLow;
    projectedRevenueHigh += revHigh;
    projectedGrossProfit += gpExpected;
    projectedOrders += ordersExpected;

    forecastSeries.push({
      date,
      dow,
      revenue: revExpected,
      revenue_low: revLow,
      revenue_high: revHigh,
      gross_profit: gpExpected,
      expenses: dailyExpenseBurn,
      net_profit: netExpected,
      orders: ordersExpected,
    });
  }

  projectedRevenue = round2(projectedRevenue);
  projectedRevenueLow = round2(projectedRevenueLow);
  projectedRevenueHigh = round2(projectedRevenueHigh);
  projectedGrossProfit = round2(projectedGrossProfit);
  const projectedCogs = round2(Math.max(0, projectedRevenue - projectedGrossProfit));
  const projectedExpenses = round2(dailyExpenseBurn * horizonDays);
  const projectedNetProfit = round2(projectedGrossProfit - projectedExpenses);
  const projectedNetMarginPct = projectedRevenue > 0 ? round2((projectedNetProfit / projectedRevenue) * 100) : 0;
  const breakEvenDailyRevenue = grossMarginRatio > 0 && dailyExpenseBurn > 0 ? round2(dailyExpenseBurn / grossMarginRatio) : 0;
  const pendingPoCommitment = round2(Number(input.pendingPoTotal) || 0);

  // Inventory & Stockout Exposure Forecast
  const analyzedProducts = products.map((p) => {
    const analysis = analyseProduct(p);
    const price = Number(p.price) || 0;
    const cost = Number(p.cost) || 0;
    const daysLeft = analysis.days_to_stockout;
    const stockoutDaysInHorizon =
      daysLeft !== null && daysLeft < horizonDays ? Math.max(0, horizonDays - daysLeft) : 0;
    const atRiskUnits = round2(stockoutDaysInHorizon * analysis.velocity);
    const atRiskRevenue = round2(atRiskUnits * price);
    const atRiskProfit = round2(atRiskUnits * Math.max(0, price - cost));
    return {
      ...analysis,
      price,
      category_name: p.category_name || 'Uncategorised',
      stockout_days_in_horizon: round2(stockoutDaysInHorizon),
      at_risk_units: atRiskUnits,
      at_risk_revenue: atRiskRevenue,
      at_risk_profit: atRiskProfit,
    };
  });

  const reorders = reorderList(products);
  const deadStock = deadStockList(products);
  const totalRestockCapital = round2(reorders.reduce((s, r) => s + r.estimated_cost, 0));
  const totalDeadStockValue = round2(deadStock.reduce((s, d) => s + d.idle_value, 0));

  const stockoutRisks = analyzedProducts
    .filter((p) => p.at_risk_revenue > 0 || p.status === 'out_of_stock' || p.status === 'critical')
    .sort((a, b) => b.at_risk_revenue - a.at_risk_revenue || (a.days_to_stockout ?? 999) - (b.days_to_stockout ?? 999))
    .slice(0, 12);

  const totalRevenueAtRisk = round2(analyzedProducts.reduce((s, p) => s + p.at_risk_revenue, 0));
  const totalProfitAtRisk = round2(analyzedProducts.reduce((s, p) => s + p.at_risk_profit, 0));
  const projectedNetCashflow = round2(projectedNetProfit - pendingPoCommitment);

  // Category Growth Predictions
  const categoryForecasts = (Array.isArray(input.categoriesRecent) ? input.categoriesRecent : [])
    .map((c) => {
      const recent14 = Number(c.revenue_recent_14d) || 0;
      const prev14 = Number(c.revenue_prev_14d) || 0;
      const units14 = Number(c.units_recent_14d) || 0;
      const growthPct =
        prev14 > 0 ? round2(clamp(((recent14 - prev14) / prev14) * 100, -90, 300)) : recent14 > 0 ? 100 : 0;
      const dailyRate = recent14 / 14;
      const trendMultiplier = 1 + clamp(growthPct / 100, -0.35, 0.45) * 0.35;
      const projectedCatRevenue = round2(dailyRate * horizonDays * trendMultiplier);
      const trend = growthPct >= 10 ? 'growing' : growthPct <= -10 ? 'declining' : 'stable';
      return {
        category_name: c.category_name || 'Uncategorised',
        recent_14d_revenue: round2(recent14),
        prev_14d_revenue: round2(prev14),
        units_14d: round2(units14),
        growth_pct: growthPct,
        projected_revenue: projectedCatRevenue,
        trend,
      };
    })
    .sort((a, b) => b.projected_revenue - a.projected_revenue)
    .slice(0, 10);

  // Customer Retention & Churn Exposure
  const customers = Array.isArray(input.customers) ? input.customers : [];
  const vipThresh = vipThresholdFor(customers.map((c) => c.total_spent));
  const segmented = customers.map((c) => segmentCustomer(c, vipThresh));
  const vipCount = segmented.filter((c) => c.is_vip).length;
  const loyalCount = segmented.filter((c) => c.segment === 'loyal').length;
  const atRiskList = segmented.filter((c) => c.segment === 'at_risk');
  const lostList = segmented.filter((c) => c.segment === 'lost');
  const repeatCount = segmented.filter((c) => c.visit_count >= 2).length;
  const repeatRatePct = customers.length > 0 ? round2((repeatCount / customers.length) * 100) : 0;
  // Recoverable revenue assumes 35% reactivation on 1 average basket for at-risk customers
  const recoverableRevenue = round2(atRiskList.reduce((s, c) => s + c.average_basket * 0.35, 0));

  // Payment liquidity mix
  const paymentRaw = Array.isArray(input.paymentMix) ? input.paymentMix : [];
  const paymentTotal = paymentRaw.reduce((s, p) => s + (Number(p.revenue) || 0), 0);
  const paymentForecast = paymentRaw.map((p) => {
    const rev = Number(p.revenue) || 0;
    const share = paymentTotal > 0 ? rev / paymentTotal : 0;
    return {
      payment_method: p.payment_method || 'cash',
      share_pct: round2(share * 100),
      projected_revenue: round2(projectedRevenue * share),
    };
  });

  // Peak trading weekday
  const dayNames = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  let peakDow = 6;
  let slowDow = 0;
  for (let i = 0; i < 7; i++) {
    if (dowFactors[i] > dowFactors[peakDow]) peakDow = i;
    if (dowFactors[i] < dowFactors[slowDow]) slowDow = i;
  }

  // Composite Business Health Score (0-100)
  const activeProductsCount = products.length;
  const healthyStockRatio =
    activeProductsCount > 0
      ? clamp(1 - stockoutRisks.filter((p) => p.status === 'out_of_stock' || p.status === 'critical').length / activeProductsCount, 0, 1)
      : 1;
  const momentumScore = clamp(15 + momentumPct * 0.25, 0, 25);
  const marginScore = clamp((projectedNetMarginPct / 25) * 25, 0, 25);
  const stockScore = healthyStockRatio * 25;
  const retentionScore = customers.length > 0 ? clamp((repeatRatePct / 60) * 15, 3, 15) : 10;
  const expenseRatio = projectedRevenue > 0 ? projectedExpenses / projectedRevenue : 0;
  const expenseScore = clamp((1 - expenseRatio / 0.4) * 10, 0, 10);
  const healthScore = Math.round(clamp(momentumScore + marginScore + stockScore + retentionScore + expenseScore, 10, 100));

  // Strategic Signals (ranked critical -> warning -> opportunity -> positive)
  const signals = [];
  if (totalRevenueAtRisk > 0 && stockoutRisks.length > 0) {
    signals.push({
      id: 'stockout_exposure',
      severity: stockoutRisks.some((s) => s.status === 'out_of_stock' || s.status === 'critical') ? 'critical' : 'warning',
      title_key: 'pred.sigStockoutTitle',
      body_key: 'pred.sigStockoutBody',
      vars: {
        count: stockoutRisks.length,
        days: horizonDays,
        revenue: totalRevenueAtRisk,
        capital: totalRestockCapital,
      },
      route: '/admin/purchasing',
    });
  }
  if (projectedNetProfit < 0) {
    signals.push({
      id: 'negative_net_profit',
      severity: 'critical',
      title_key: 'pred.sigLossTitle',
      body_key: 'pred.sigLossBody',
      vars: {
        loss: Math.abs(projectedNetProfit),
        breakeven: breakEvenDailyRevenue,
      },
      route: '/admin/reports',
    });
  } else if (momentumPct >= 10) {
    signals.push({
      id: 'positive_momentum',
      severity: 'positive',
      title_key: 'pred.sigGrowthTitle',
      body_key: 'pred.sigGrowthBody',
      vars: { pct: momentumPct, revenue: projectedRevenue, days: horizonDays },
      route: '/admin/reports',
    });
  } else if (momentumPct <= -10) {
    signals.push({
      id: 'revenue_decline',
      severity: 'warning',
      title_key: 'pred.sigDropTitle',
      body_key: 'pred.sigDropBody',
      vars: { pct: Math.abs(momentumPct) },
      route: '/admin/customers',
    });
  }
  if (totalDeadStockValue > 0 && deadStock.length >= 2) {
    signals.push({
      id: 'dead_stock_cash',
      severity: 'opportunity',
      title_key: 'pred.sigDeadStockTitle',
      body_key: 'pred.sigDeadStockBody',
      vars: { count: deadStock.length, value: totalDeadStockValue },
      route: '/admin/inventory',
    });
  }
  if (atRiskList.length > 0 && recoverableRevenue > 0) {
    signals.push({
      id: 'customer_reactivation',
      severity: 'opportunity',
      title_key: 'pred.sigCustomersTitle',
      body_key: 'pred.sigCustomersBody',
      vars: { count: atRiskList.length, revenue: recoverableRevenue },
      route: '/admin/customers',
    });
  }

  return {
    generated_at: new Date().toISOString(),
    today: todayIso,
    horizon_days: horizonDays,
    confidence: {
      score: confidenceScore,
      level: confidenceLevel,
      history_days: historyDays,
      active_sales_days: activeSalesDays,
    },
    health_score: healthScore,
    kpis: {
      projected_revenue: projectedRevenue,
      projected_revenue_low: projectedRevenueLow,
      projected_revenue_high: projectedRevenueHigh,
      projected_cogs: projectedCogs,
      projected_gross_profit: projectedGrossProfit,
      projected_expenses: projectedExpenses,
      projected_net_profit: projectedNetProfit,
      projected_net_margin_pct: projectedNetMarginPct,
      projected_orders: projectedOrders,
      projected_daily_revenue: round2(projectedRevenue / horizonDays),
      daily_expense_burn: dailyExpenseBurn,
      gross_margin_pct: round2(grossMarginRatio * 100),
      momentum_pct: momentumPct,
      break_even_daily_revenue: breakEvenDailyRevenue,
      pending_po_commitment: pendingPoCommitment,
      projected_net_cashflow: projectedNetCashflow,
      restock_capital_needed: totalRestockCapital,
      revenue_at_risk_stockout: totalRevenueAtRisk,
      profit_at_risk_stockout: totalProfitAtRisk,
      dead_stock_value: totalDeadStockValue,
      inventory_cost_value: round2(Number(input.inventoryValuation?.cost_value) || 0),
      inventory_retail_value: round2(Number(input.inventoryValuation?.retail_value) || 0),
    },
    seasonality: {
      dow_factors: dowFactors,
      peak_day_index: peakDow,
      peak_day_name: dayNames[peakDow],
      slow_day_index: slowDow,
      slow_day_name: dayNames[slowDow],
    },
    history_series: grid.slice(-30).map((d) => ({
      date: d.date,
      revenue: d.revenue,
      gross_profit: d.profit,
      expenses: d.expenses,
      orders: d.sales_count,
    })),
    forecast_series: forecastSeries,
    stockout_risks: stockoutRisks,
    category_forecasts: categoryForecasts,
    customer_outlook: {
      total_customers: customers.length,
      vip_count: vipCount,
      loyal_count: loyalCount,
      at_risk_count: atRiskList.length,
      lost_count: lostList.length,
      repeat_rate_pct: repeatRatePct,
      recoverable_revenue: recoverableRevenue,
    },
    payment_forecast: paymentForecast,
    signals,
  };
}

module.exports = {
  computeBusinessPredictions,
  buildDailyGrid,
  fitWeightedTrend,
  computeDowSeasonality,
};
