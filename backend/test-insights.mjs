/**
 * Unit tests for the Magida Brain insights engine (lib/insights.js).
 *
 * Pure logic only — no database, no server, deterministic. Run:
 *   node test-insights.mjs
 */
import { createRequire } from 'module';
import assert from 'assert';

const require = createRequire(import.meta.url);
const {
  daysToStockout,
  recommendedReorder,
  buildInsights,
  DEFAULTS,
} = require('./lib/insights.js');

let passed = 0;
function test(name, fn) {
  try {
    fn();
    passed++;
    console.log(`  ✓ ${name}`);
  } catch (err) {
    console.error(`  ✗ ${name}\n    ${err.message}`);
    process.exitCode = 1;
  }
}

console.log('MAGIDA BRAIN — insights engine');

test('daysToStockout: divides stock by daily velocity', () => {
  // 20 in stock, 2/day => 10 days.
  assert.strictEqual(daysToStockout(20, 2), 10);
});

test('daysToStockout: null when the product is not selling', () => {
  assert.strictEqual(daysToStockout(20, 0), null);
});

test('daysToStockout: 0 when already out but still selling', () => {
  assert.strictEqual(daysToStockout(0, 2), 0);
});

test('recommendedReorder: covers cover+lead days minus what is on hand', () => {
  // velocity 2/day, cover 14 + lead 3 = 17 days => 34 target, minus 4 on hand = 30.
  const qty = recommendedReorder(2, 4, DEFAULTS);
  assert.strictEqual(qty, 30);
});

test('recommendedReorder: never negative when well stocked', () => {
  assert.strictEqual(recommendedReorder(1, 1000, DEFAULTS), 0);
});

test('stockout: fast mover running out is CRITICAL and ranks first', () => {
  const feed = buildInsights({
    products: [
      // 4 in stock, sold 28 in 14 days => 2/day => 2 days left => critical.
      { id: 1, name: 'Coca-Cola', unit: 'pcs', stock_quantity: 4, units_sold_window: 28 },
      // Comfortable: 100 in stock, 14 sold => 1/day => 100 days => no insight.
      { id: 2, name: 'Rice 5kg', unit: 'bag', stock_quantity: 100, units_sold_window: 14 },
    ],
  });
  assert.strictEqual(feed[0].type, 'stockout_risk');
  assert.strictEqual(feed[0].severity, 'critical');
  assert.strictEqual(feed[0].vars.name, 'Coca-Cola');
  assert.strictEqual(feed[0].vars.days, 2);
  assert.strictEqual(feed[0].action.kind, 'reorder');
  // Only the fast mover should surface; the comfortable one must not.
  assert.ok(!feed.some((i) => i.vars && i.vars.name === 'Rice 5kg'));
});

test('dead stock and below-floor both surface with their actions', () => {
  const feed = buildInsights({
    products: [],
    deadStock: { count: 3, value: 45000 },
    belowFloor: { count: 2 },
  });
  const dead = feed.find((i) => i.type === 'dead_stock');
  const floor = feed.find((i) => i.type === 'below_floor');
  assert.ok(dead, 'dead_stock present');
  assert.strictEqual(dead.vars.count, 3);
  assert.strictEqual(dead.action.to, '/admin/inventory');
  assert.ok(floor, 'below_floor present');
  assert.strictEqual(floor.action.to, '/admin/sales');
});

test('day trend: a big up-day is "good", a big down-day is a warning', () => {
  const up = buildInsights({ products: [], dayTrend: { lastDayRevenue: 124, avgDayRevenue: 100, weekday: 6 } });
  assert.ok(up.some((i) => i.type === 'sales_up' && i.vars.percent === 24));
  const down = buildInsights({ products: [], dayTrend: { lastDayRevenue: 70, avgDayRevenue: 100, weekday: 2 } });
  assert.ok(down.some((i) => i.type === 'sales_down' && i.vars.percent === 30));
});

test('day trend: small swings stay quiet (no noise)', () => {
  const feed = buildInsights({ products: [], dayTrend: { lastDayRevenue: 105, avgDayRevenue: 100, weekday: 3 } });
  assert.ok(!feed.some((i) => i.type === 'sales_up' || i.type === 'sales_down'));
});

test('critical ranks above warning ranks above good', () => {
  const feed = buildInsights({
    products: [{ id: 1, name: 'X', unit: 'pcs', stock_quantity: 2, units_sold_window: 28 }],
    deadStock: { count: 1, value: 1000 },
    dayTrend: { lastDayRevenue: 200, avgDayRevenue: 100, weekday: 6 },
  });
  const sev = feed.map((i) => i.severity);
  assert.strictEqual(sev[0], 'critical');
  assert.ok(sev.indexOf('warning') < sev.indexOf('good'));
});

test('nothing wrong => a single all-clear, never a blank feed', () => {
  const feed = buildInsights({ products: [], deadStock: { count: 0, value: 0 }, belowFloor: { count: 0 } });
  assert.strictEqual(feed.length, 1);
  assert.strictEqual(feed[0].type, 'all_clear');
});

test('feed is capped so the briefing stays short', () => {
  const products = Array.from({ length: 20 }, (_, i) => ({
    id: i, name: `P${i}`, unit: 'pcs', stock_quantity: 1, units_sold_window: 28,
  }));
  const feed = buildInsights({ products });
  assert.ok(feed.length <= DEFAULTS.maxInsights);
});

console.log(`\n${passed} checks passed.`);
