import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { formatMoney, formatNumber } from '../../lib/format';
import { useT } from '../../lib/i18n';

/**
 * Charts are hand-rolled SVG rather than a charting library: the app must work
 * offline from a service-worker cache, and this is a fraction of the bundle.
 *
 * Series colours are validated for colour-vision deficiency against a white
 * surface (CVD ΔE 8.3 protan, 26.0 tritan; both ≥ 3:1 contrast). Do not swap
 * them for the brand greens without re-validating — those read as grey.
 */
export const SERIES = {
  profit: '#12855A',
  cost: '#C97E14',
  forecast: '#2563EB',
  band: 'rgba(37, 99, 235, 0.14)',
} as const;

const AXIS = 'rgba(31,36,33,0.10)';
const TICK = 'rgba(31,36,33,0.45)';

/**
 * Track a container's width so the SVG can be laid out in real pixels.
 *
 * Measures the *parent*, not the element itself. A fixed-width SVG inside the
 * measured box props it open, so observing the box would feed its own width back
 * in and the chart could grow but never shrink.
 */
function useWidth<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [width, setWidth] = useState(0);

  useLayoutEffect(() => {
    const target = ref.current?.parentElement;
    if (!target) return;
    // clientWidth includes the parent's padding; the chart only gets the
    // content box, or its right edge is clipped by the padding's width.
    const measure = () => {
      const style = getComputedStyle(target);
      const padding = (parseFloat(style.paddingLeft) || 0) + (parseFloat(style.paddingRight) || 0);
      setWidth(Math.max(0, Math.floor(target.clientWidth - padding)));
    };
    const observer = new ResizeObserver(measure);
    observer.observe(target);
    measure();
    return () => observer.disconnect();
  }, []);

  return [ref, width] as const;
}

/** Round to 1/2/5 × 10ⁿ so the axis reads in human numbers. */
function niceCeil(value: number): number {
  if (value <= 0) return 1;
  const magnitude = 10 ** Math.floor(Math.log10(value));
  const scaled = value / magnitude;
  const step = scaled <= 1 ? 1 : scaled <= 2 ? 2 : scaled <= 5 ? 5 : 10;
  return step * magnitude;
}

function compact(value: number): string {
  if (Math.abs(value) >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`;
  if (Math.abs(value) >= 1_000) return `${Math.round(value / 1_000)}k`;
  return String(Math.round(value));
}

export interface TrendPoint {
  bucket: string;
  label: string;
  revenue: number;
  profit: number;
  sales_count: number;
}

/**
 * Revenue over time, each column split into the profit kept and the cost of the
 * goods sold. Profit is anchored to the baseline because it is the figure being
 * compared bar to bar; the full column height is revenue.
 */
export function RevenueTrend({ points, height = 220 }: { points: TrendPoint[]; height?: number }) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);

  const PAD = { top: 12, right: 8, bottom: 26, left: 44 };
  const plotW = Math.max(0, width - PAD.left - PAD.right);
  const plotH = height - PAD.top - PAD.bottom;

  const maxRevenue = Math.max(...points.map((p) => p.revenue), 1);
  const axisMax = niceCeil(maxRevenue);
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((f) => axisMax * f);

  const band = points.length ? plotW / points.length : 0;
  const barW = Math.max(3, Math.min(band - 4, 30));
  const y = (value: number) => PAD.top + plotH - (value / axisMax) * plotH;

  // Thin x labels so they never collide, whatever the bucket count.
  const labelEvery = Math.max(1, Math.ceil(points.length / (width < 400 ? 4 : width < 700 ? 7 : 12)));

  const active = hover != null ? points[hover] : null;

  /** Which column is under the pointer. */
  function bandAt(e: React.PointerEvent<SVGRectElement>): number | null {
    if (!band) return null;
    const rect = e.currentTarget.getBoundingClientRect();
    const index = Math.floor((e.clientX - rect.left) / band);
    return index >= 0 && index < points.length ? index : null;
  }

  return (
    <div ref={ref} className="relative w-full min-w-0 overflow-hidden select-none">
      {width > 0 && (
        <svg
          width={width}
          height={height}
          className="block"
          role="img"
          aria-label={`Revenue and profit by period, ${points.length} points`}
        >
          {/* Gridlines and value axis */}
          {ticks.map((t, i) => (
            <g key={i}>
              <line x1={PAD.left} x2={width - PAD.right} y1={y(t)} y2={y(t)} stroke={AXIS} strokeWidth={1} />
              <text x={PAD.left - 6} y={y(t) + 3.5} textAnchor="end" fontSize={10} fill={TICK}>
                {compact(t)}
              </text>
            </g>
          ))}

          {points.map((p, i) => {
            const cx = PAD.left + band * i + band / 2;
            const profitTop = y(p.profit);
            const revenueTop = y(p.revenue);
            const baseline = y(0);
            const profitH = Math.max(0, baseline - profitTop);
            // 2px of surface between the two fills keeps the boundary readable.
            const costH = Math.max(0, profitTop - revenueTop - 2);
            const isActive = hover === i;
            const dim = hover != null && !isActive ? 0.45 : 1;

            return (
              <g key={p.bucket}>
                {isActive && (
                  <rect
                    x={PAD.left + band * i}
                    y={PAD.top}
                    width={band}
                    height={plotH}
                    fill="rgba(31,36,33,0.035)"
                  />
                )}
                {costH > 0 && (
                  <rect
                    x={cx - barW / 2}
                    y={revenueTop}
                    width={barW}
                    height={costH}
                    rx={Math.min(4, barW / 2)}
                    fill={SERIES.cost}
                    opacity={dim}
                  />
                )}
                {profitH > 0 && (
                  <path
                    // Rounded at the free end, square where it meets the baseline.
                    d={roundedTop(cx - barW / 2, profitTop, barW, profitH, Math.min(4, barW / 2))}
                    fill={SERIES.profit}
                    opacity={dim}
                  />
                )}
                {i % labelEvery === 0 && (
                  <text x={cx} y={height - 8} textAnchor="middle" fontSize={10} fill={TICK}>
                    {p.label}
                  </text>
                )}
              </g>
            );
          })}

          <line
            x1={PAD.left}
            x2={width - PAD.right}
            y1={y(0)}
            y2={y(0)}
            stroke="rgba(31,36,33,0.25)"
            strokeWidth={1}
          />

          {/*
            One transparent surface captures all pointer input and derives the
            band from the x position. Pointer events cover mouse and touch alike,
            so the numbers are reachable on a phone, where hover does not exist.
          */}
          <rect
            x={PAD.left}
            y={PAD.top}
            width={Math.max(0, plotW)}
            height={plotH}
            fill="transparent"
            style={{ touchAction: 'pan-y' }}
            onPointerDown={(e) => setHover(bandAt(e))}
            onPointerMove={(e) => e.pressure > 0 || e.pointerType === 'mouse' ? setHover(bandAt(e)) : undefined}
            onPointerLeave={() => setHover(null)}
            onPointerUp={(e) => e.pointerType !== 'mouse' && setHover(null)}
          />
        </svg>
      )}

      {active && (
        <div
          className="absolute pointer-events-none bg-ink text-white rounded-xl px-3 py-2 text-xs shadow-lift z-10 whitespace-nowrap"
          style={{
            left: Math.min(Math.max(PAD.left + band * (hover ?? 0) + band / 2, 70), Math.max(width - 70, 70)),
            transform: 'translateX(-50%)',
            top: 4,
          }}
        >
          <div className="font-semibold mb-1">{active.label}</div>
          <TooltipRow color={SERIES.profit} label="Profit" value={formatMoney(active.profit)} />
          <TooltipRow color={SERIES.cost} label="Cost" value={formatMoney(active.revenue - active.profit)} />
          <div className="flex justify-between gap-4 mt-1 pt-1 border-t border-white/15">
            <span className="text-white/70">Revenue</span>
            <span className="font-semibold tabular-nums">{formatMoney(active.revenue)}</span>
          </div>
          <div className="text-white/50 mt-0.5">{active.sales_count} sales</div>
        </div>
      )}
    </div>
  );
}

function TooltipRow({ color, label, value }: { color: string; label: string; value: string }) {
  return (
    <div className="flex items-center justify-between gap-4">
      <span className="flex items-center gap-1.5 text-white/70">
        <span className="w-2 h-2 rounded-sm" style={{ background: color }} />
        {label}
      </span>
      <span className="font-semibold tabular-nums">{value}</span>
    </div>
  );
}

/** Bar path with only the top corners rounded. */
function roundedTop(x: number, y: number, w: number, h: number, r: number): string {
  const radius = Math.min(r, h);
  return `M${x},${y + h} L${x},${y + radius} Q${x},${y} ${x + radius},${y} L${x + w - radius},${y} Q${x + w},${y} ${x + w},${y + radius} L${x + w},${y + h} Z`;
}

/** Identity is never colour-alone: a legend accompanies every 2-series chart. */
export function ChartLegend({ items }: { items: { color: string; label: string }[] }) {
  return (
    <div className="flex items-center gap-4 flex-wrap">
      {items.map((item) => (
        <span key={item.label} className="flex items-center gap-1.5 text-xs text-ink/60">
          <span className="w-2.5 h-2.5 rounded-sm" style={{ background: item.color }} />
          {item.label}
        </span>
      ))}
    </div>
  );
}

/**
 * Magnitude comparison for a ranked list — one hue, more-is-longer.
 * Used for the product / category / seller / payment breakdowns.
 */
export function RankedBars({
  rows,
  emptyMessage,
}: {
  rows: { key: string; title: string; subtitle: string; value: number }[];
  emptyMessage: string;
}) {
  if (rows.length === 0) {
    return <p className="text-sm text-ink/40 py-10 text-center">{emptyMessage}</p>;
  }
  const max = Math.max(...rows.map((r) => r.value), 1);

  return (
    <div className="divide-y divide-black/5">
      {rows.map((row, i) => (
        <div key={row.key} className="px-4 py-3">
          <div className="flex items-baseline justify-between gap-3">
            <div className="min-w-0 flex items-baseline gap-2">
              <span className="text-xs text-ink/30 tabular-nums w-4 shrink-0">{i + 1}</span>
              <span className="font-semibold text-sm truncate">{row.title}</span>
            </div>
            <span className="font-semibold text-sm tabular-nums shrink-0">{formatMoney(row.value)}</span>
          </div>
          <div className="flex items-center gap-2 mt-1.5 pl-6">
            <div className="flex-1 h-1.5 rounded-full bg-black/[0.06] overflow-hidden">
              <div
                className="h-full rounded-full transition-[width] duration-500"
                style={{ width: `${Math.max(2, (row.value / max) * 100)}%`, background: SERIES.profit }}
              />
            </div>
            <span className="text-[11px] text-ink/40 shrink-0">{row.subtitle}</span>
          </div>
        </div>
      ))}
    </div>
  );
}

/** Tiny inline trend for stat tiles. No axes — it shows shape, not values. */
export function Sparkline({
  values,
  width = 64,
  height = 20,
  color = SERIES.profit,
}: {
  values: number[];
  width?: number;
  height?: number;
  color?: string;
}) {
  if (values.length < 2) return null;
  const max = Math.max(...values, 1);
  const min = Math.min(...values, 0);
  const span = max - min || 1;
  const step = width / (values.length - 1);
  const points = values.map((v, i) => `${i * step},${height - ((v - min) / span) * height}`);

  return (
    <svg width={width} height={height} aria-hidden="true" className="overflow-visible">
      <polyline
        points={points.join(' ')}
        fill="none"
        stroke={color}
        strokeWidth={2}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/**
 * The accessible equivalent of the trend chart. Colour and position are not the
 * only way to read the numbers.
 */
export function TrendTable({ points }: { points: TrendPoint[] }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  useEffect(() => setOpen(false), [points]);

  return (
    <div className="mt-3">
      <button
        onClick={() => setOpen((v) => !v)}
        className="text-xs font-semibold text-royal-600 py-2"
        aria-expanded={open}
      >
        {open ? t('reports.hideTable') : t('reports.viewTable')}
      </button>
      {open && (
        <div className="overflow-x-auto -mx-4 px-4 sm:mx-0 sm:px-0 mt-1">
          <table className="w-full text-sm min-w-[380px]">
            <thead>
              <tr className="text-left text-ink/40 text-xs border-b border-black/5">
                <th className="py-2 pr-3 font-semibold">{t('reports.period')}</th>
                <th className="py-2 px-3 font-semibold text-right">{t('nav.sales')}</th>
                <th className="py-2 px-3 font-semibold text-right">{t('dash.revenue')}</th>
                <th className="py-2 pl-3 font-semibold text-right">{t('reports.profitKept')}</th>
              </tr>
            </thead>
            <tbody>
              {points.map((p) => (
                <tr key={p.bucket} className="border-b border-black/5 last:border-0">
                  <td className="py-2 pr-3">{p.label}</td>
                  <td className="py-2 px-3 text-right tabular-nums">{formatNumber(p.sales_count, 0)}</td>
                  <td className="py-2 px-3 text-right tabular-nums whitespace-nowrap">{formatMoney(p.revenue)}</td>
                  <td className="py-2 pl-3 text-right tabular-nums whitespace-nowrap">{formatMoney(p.profit)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}


export interface ForecastHistoryPoint {
  date: string;
  revenue: number;
  gross_profit?: number;
  orders?: number;
}

export interface ForecastProjectedPoint {
  date: string;
  revenue: number;
  revenue_low: number;
  revenue_high: number;
  net_profit: number;
  orders: number;
}

/**
 * Combined Historical + Projected Revenue chart with conservative-to-optimistic
 * confidence band. Hand-rolled responsive SVG with touch & mouse scrub tooltip.
 */
export function ForecastChart({
  history,
  forecast,
  height = 240,
}: {
  history: ForecastHistoryPoint[];
  forecast: ForecastProjectedPoint[];
  height?: number;
}) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);

  const histSlice = history.slice(-14);
  const combined = [
    ...histSlice.map((h) => ({
      kind: 'history' as const,
      date: h.date,
      label: h.date.slice(5),
      revenue: h.revenue,
      low: h.revenue,
      high: h.revenue,
      net_profit: h.gross_profit ?? 0,
      orders: h.orders ?? 0,
    })),
    ...forecast.map((f) => ({
      kind: 'forecast' as const,
      date: f.date,
      label: f.date.slice(5),
      revenue: f.revenue,
      low: f.revenue_low,
      high: f.revenue_high,
      net_profit: f.net_profit,
      orders: f.orders,
    })),
  ];

  const PAD = { top: 14, right: 12, bottom: 26, left: 46 };
  const plotW = Math.max(0, width - PAD.left - PAD.right);
  const plotH = height - PAD.top - PAD.bottom;

  const maxVal = Math.max(...combined.map((p) => Math.max(p.revenue, p.high)), 1);
  const axisMax = niceCeil(maxVal);
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((f) => axisMax * f);

  const count = combined.length;
  const stepX = count > 1 ? plotW / (count - 1) : 0;
  const xAt = (i: number) => PAD.left + (count > 1 ? i * stepX : plotW / 2);
  const yAt = (v: number) => PAD.top + plotH - (Math.max(0, v) / axisMax) * plotH;

  const splitIdx = histSlice.length;
  const forecastPoints = combined.slice(splitIdx);
  const hasForecast = forecastPoints.length > 0;

  // Build confidence band polygon spanning forecast points (anchored to last historical point)
  const anchorIdx = Math.max(0, splitIdx - 1);
  const bandPoints = hasForecast
    ? [
        ...(splitIdx > 0 ? [{ i: anchorIdx, hi: combined[anchorIdx].revenue, lo: combined[anchorIdx].revenue }] : []),
        ...forecastPoints.map((p, idx) => ({ i: splitIdx + idx, hi: p.high, lo: p.low })),
      ]
    : [];

  const bandPath =
    bandPoints.length >= 2
      ? [
          `M ${xAt(bandPoints[0].i)},${yAt(bandPoints[0].hi)}`,
          ...bandPoints.slice(1).map((b) => `L ${xAt(b.i)},${yAt(b.hi)}`),
          ...bandPoints
            .slice()
            .reverse()
            .map((b) => `L ${xAt(b.i)},${yAt(b.lo)}`),
          'Z',
        ].join(' ')
      : '';

  const forecastLine =
    bandPoints.length >= 2
      ? bandPoints
          .map((b, idx) => {
            const val = b.i < splitIdx ? combined[b.i].revenue : combined[b.i].revenue;
            return `${idx === 0 ? 'M' : 'L'} ${xAt(b.i)},${yAt(val)}`;
          })
          .join(' ')
      : '';

  const histLine =
    histSlice.length >= 2
      ? histSlice.map((h, i) => `${i === 0 ? 'M' : 'L'} ${xAt(i)},${yAt(h.revenue)}`).join(' ')
      : '';

  const labelEvery = Math.max(1, Math.ceil(count / (width < 420 ? 4 : width < 720 ? 7 : 10)));
  const active = hover != null ? combined[hover] : null;

  function indexAt(e: React.PointerEvent<SVGRectElement>): number | null {
    if (count === 0) return null;
    if (count === 1) return 0;
    const rect = e.currentTarget.getBoundingClientRect();
    const rel = e.clientX - rect.left;
    const idx = Math.round(rel / stepX);
    return Math.max(0, Math.min(count - 1, idx));
  }

  return (
    <div ref={ref} className="relative w-full min-w-0 overflow-hidden select-none">
      {width > 0 && count > 0 && (
        <svg
          width={width}
          height={height}
          className="block"
          role="img"
          aria-label={`Business revenue history and ${forecast.length}-day forecast`}
        >
          {/* Gridlines */}
          {ticks.map((t, i) => (
            <g key={i}>
              <line x1={PAD.left} x2={width - PAD.right} y1={yAt(t)} y2={yAt(t)} stroke={AXIS} strokeWidth={1} />
              <text x={PAD.left - 6} y={yAt(t) + 3.5} textAnchor="end" fontSize={10} fill={TICK}>
                {compact(t)}
              </text>
            </g>
          ))}

          {/* Confidence band */}
          {bandPath && <path d={bandPath} fill={SERIES.band} />}

          {/* Vertical divider between history and forecast */}
          {splitIdx > 0 && splitIdx < count && (
            <line
              x1={xAt(splitIdx - 1)}
              x2={xAt(splitIdx - 1)}
              y1={PAD.top}
              y2={yAt(0)}
              stroke="rgba(31,36,33,0.28)"
              strokeDasharray="3 3"
              strokeWidth={1}
            />
          )}

          {/* Historical actuals line & soft bars */}
          {histSlice.map((h, i) => {
            const barW = Math.max(2, Math.min(stepX * 0.55, 14));
            const top = yAt(h.revenue);
            const hPx = Math.max(0, yAt(0) - top);
            return (
              <rect
                key={h.date}
                x={xAt(i) - barW / 2}
                y={top}
                width={barW}
                height={hPx}
                rx={Math.min(3, barW / 2)}
                fill={SERIES.profit}
                opacity={0.28}
              />
            );
          })}
          {histLine && (
            <path d={histLine} fill="none" stroke={SERIES.profit} strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round" />
          )}

          {/* Forecast expected trajectory */}
          {forecastLine && (
            <path
              d={forecastLine}
              fill="none"
              stroke={SERIES.forecast}
              strokeWidth={2.4}
              strokeDasharray="5 3"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          )}

          {/* X-axis labels */}
          {combined.map((p, i) =>
            i % labelEvery === 0 ? (
              <text key={p.date} x={xAt(i)} y={height - 8} textAnchor="middle" fontSize={10} fill={TICK}>
                {p.label}
              </text>
            ) : null
          )}

          {/* Hover indicator */}
          {hover != null && active && (
            <g>
              <line
                x1={xAt(hover)}
                x2={xAt(hover)}
                y1={PAD.top}
                y2={yAt(0)}
                stroke={active.kind === 'forecast' ? SERIES.forecast : SERIES.profit}
                strokeWidth={1}
                opacity={0.5}
              />
              <circle
                cx={xAt(hover)}
                cy={yAt(active.revenue)}
                r={4.5}
                fill={active.kind === 'forecast' ? SERIES.forecast : SERIES.profit}
                stroke="#fff"
                strokeWidth={2}
              />
            </g>
          )}

          <line x1={PAD.left} x2={width - PAD.right} y1={yAt(0)} y2={yAt(0)} stroke="rgba(31,36,33,0.25)" strokeWidth={1} />

          <rect
            x={PAD.left}
            y={PAD.top}
            width={Math.max(0, plotW)}
            height={plotH}
            fill="transparent"
            style={{ touchAction: 'pan-y' }}
            onPointerDown={(e) => setHover(indexAt(e))}
            onPointerMove={(e) => (e.pressure > 0 || e.pointerType === 'mouse' ? setHover(indexAt(e)) : undefined)}
            onPointerLeave={() => setHover(null)}
            onPointerUp={(e) => e.pointerType !== 'mouse' && setHover(null)}
          />
        </svg>
      )}

      {active && hover != null && (
        <div
          className="absolute pointer-events-none bg-stone-900 text-white rounded-2xl px-3 py-2 text-xs shadow-lift z-10 whitespace-nowrap"
          style={{
            left: Math.min(Math.max(xAt(hover), 84), Math.max(width - 84, 84)),
            transform: 'translateX(-50%)',
            top: 4,
          }}
        >
          <div className="flex items-center justify-between gap-3 mb-1">
            <span className="font-semibold">{active.date}</span>
            <span className="text-[10px] uppercase tracking-wider px-1.5 py-0.5 rounded bg-white/15">
              {active.kind === 'forecast' ? 'Forecast' : 'Actual'}
            </span>
          </div>
          <TooltipRow
            color={active.kind === 'forecast' ? SERIES.forecast : SERIES.profit}
            label="Revenue"
            value={formatMoney(active.revenue)}
          />
          {active.kind === 'forecast' && (
            <>
              <div className="text-[10px] text-white/65 mt-0.5 tabular-nums">
                Range: {formatMoney(active.low)} – {formatMoney(active.high)}
              </div>
              <TooltipRow color={SERIES.profit} label="Est. Net" value={formatMoney(active.net_profit)} />
            </>
          )}
          <div className="text-white/50 mt-0.5 text-[10px]">{active.orders} orders</div>
        </div>
      )}
    </div>
  );
}
