import React, { useCallback, useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  Users, UserPlus, Search, X, Loader2, MessageCircle, Crown, Star,
  Gift, RefreshCw, Check, TrendingDown,
} from 'lucide-react';
import { api, shouldFallBackOffline } from '../../lib/api';
import { getOfflineCustomers, saveOfflineCustomer } from '../../lib/offlineData';
import { formatMoney, formatNumber, formatDate } from '../../lib/format';
import { PageHeader, EmptyState } from '../../components/ui/Surface';
import { SkeletonList } from '../../components/ui/Skeleton';
import { useToast } from '../../components/ui/Toast';
import { useT, type TranslationKey } from '../../lib/i18n';

/**
 * CUSTOMERS & RETENTION — who buys, who stopped, and what to do about it.
 *
 * The retention loop this screen closes: the till captures a phone number, sync
 * turns it into a profile with history, segmentation flags the ones going quiet,
 * and a campaign prepares the WhatsApp messages to win them back.
 */

interface Customer {
  id: number;
  name: string | null;
  phone: string | null;
  email: string | null;
  total_spent: number;
  visit_count: number;
  loyalty_points: string;
  average_basket: number;
  days_since_last_purchase: number | null;
  last_purchase_at: string | null;
  segment: string;
  is_vip: boolean;
}

interface Summary {
  total: number;
  active: number;
  at_risk: number;
  lost: number;
  vip: number;
  at_risk_vip: number;
  at_risk_value: number;
  lifetime_value: number;
  average_basket: number;
}

interface Recipient {
  id: number;
  name: string | null;
  phone: string;
  message: string;
  wa_link: string;
  is_vip: boolean;
}

const SEGMENTS: { id: string; label: TranslationKey }[] = [
  { id: 'all', label: 'customers.segAll' },
  { id: 'vip', label: 'customers.segVip' },
  { id: 'loyal', label: 'customers.segLoyal' },
  { id: 'active', label: 'customers.segActive' },
  { id: 'new', label: 'customers.segNew' },
  { id: 'at_risk', label: 'customers.segAtRisk' },
  { id: 'lost', label: 'customers.segLost' },
];

const SEGMENT_TONE: Record<string, string> = {
  loyal: 'badge-success',
  active: 'badge-info',
  new: 'badge-info',
  at_risk: 'badge-warning',
  lost: 'badge-danger',
  prospect: 'badge-neutral',
};

export default function Customers() {
  const t = useT();
  const toast = useToast();
  const [params, setParams] = useSearchParams();

  const segment = params.get('segment') || 'all';
  const [query, setQuery] = useState('');
  const [customers, setCustomers] = useState<Customer[] | null>(null);
  const [counts, setCounts] = useState<Record<string, number>>({});
  const [summary, setSummary] = useState<Summary | null>(null);
  const [loading, setLoading] = useState(true);
  const [campaign, setCampaign] = useState<Recipient[] | null>(null);
  const [adding, setAdding] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const qs = new URLSearchParams({ segment });
      if (query.trim()) qs.set('q', query.trim());
      const [list, sum] = await Promise.all([
        api.get<{ customers: Customer[]; counts: Record<string, number> }>(`/customers?${qs}`, { timeout: 4000 }),
        api.get<Summary>('/customers/summary', { timeout: 4000 }),
      ]);
      setCustomers(Array.isArray(list?.customers) ? list.customers : []);
      setCounts(list?.counts || {});
      setSummary(sum || null);
    } catch {
      // Offline fallback
      try {
        const local = await getOfflineCustomers();
        const q = query.trim().toLowerCase();
        const filtered = (local || []).filter((c) => {
          if (!c) return false;
          if (!q) return true;
          return (c.name || '').toLowerCase().includes(q) || (c.phone || '').includes(q);
        });

        const formatted: Customer[] = filtered.map((c) => ({
          id: c.id,
          name: c.name,
          phone: c.phone,
          email: c.email || null,
          total_spent: c.total_spent || 0,
          visit_count: c.visit_count || 0,
          loyalty_points: String(c.loyalty_points || 0),
          average_basket: c.visit_count ? Math.round(c.total_spent / c.visit_count) : 0,
          days_since_last_purchase: null,
          last_purchase_at: c.created_at,
          segment: 'active',
          is_vip: (c.total_spent || 0) > 50000,
        }));

        setCustomers(formatted);
        setCounts({ all: formatted.length, active: formatted.length, vip: formatted.filter((c) => c && c.is_vip).length });
        setSummary({
          total: formatted.length,
          active: formatted.length,
          at_risk: 0,
          lost: 0,
          vip: formatted.filter((c) => c && c.is_vip).length,
          at_risk_vip: 0,
          at_risk_value: 0,
          lifetime_value: formatted.reduce((acc, c) => acc + (c.total_spent || 0), 0),
          average_basket: formatted.length ? Math.round(formatted.reduce((acc, c) => acc + (c.total_spent || 0), 0) / formatted.length) : 0,
        });
      } catch {
        setCustomers([]);
        setCounts({});
        setSummary(null);
      }
    } finally {
      setLoading(false);
    }
  }, [segment, query, toast, t]);

  useEffect(() => {
    const timer = setTimeout(load, query ? 300 : 0);
    return () => clearTimeout(timer);
  }, [load, query]);

  const setSegment = (id: string) => {
    const next = new URLSearchParams(params);
    if (id === 'all') next.delete('segment');
    else next.set('segment', id);
    setParams(next, { replace: true });
  };

  const startCampaign = async () => {
    try {
      const message = t('customers.defaultMessage');
      const res = await api.post<{ recipients: Recipient[] }>('/customers/campaigns', {
        name: t(`customers.seg${segment === 'at_risk' ? 'AtRisk' : 'All'}` as TranslationKey),
        segment,
        message,
      });
      if (res.recipients.length === 0) {
        toast.info(t('customers.noRecipients'));
        return;
      }
      setCampaign(res.recipients);
    } catch (err: any) {
      toast.error(err?.message || t('customers.campaignFailed'));
    }
  };

  return (
    <div className="space-y-4 max-w-5xl">
      <PageHeader
        title={t('customers.title')}
        subtitle={t('customers.subtitle')}
        actions={
          <>
            <button onClick={() => setAdding(true)} className="btn-secondary !py-2 !px-3 !min-h-[40px] text-xs">
              <UserPlus size={14} /> <span className="hidden sm:inline">{t('customers.add')}</span>
            </button>
            <button onClick={load} disabled={loading} className="btn-ghost !py-2 !px-3 !min-h-[40px] text-xs">
              <RefreshCw size={14} className={loading ? 'animate-spin' : ''} />
            </button>
          </>
        }
      />

      {/* Retention headline */}
      {summary && (
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5">
          <Stat icon={Users} label={t('customers.statTotal')} value={String(summary.total)} />
          <Stat icon={Crown} label={t('customers.statVip')} value={String(summary.vip)} tone="royal" />
          <Stat
            icon={TrendingDown}
            label={t('customers.statAtRisk')}
            value={String(summary.at_risk)}
            hint={summary.at_risk_value > 0 ? formatMoney(summary.at_risk_value) : undefined}
            tone={summary.at_risk > 0 ? 'amber' : undefined}
          />
          <Stat icon={Star} label={t('customers.statLifetime')} value={formatMoney(summary.lifetime_value)} />
        </div>
      )}

      {/* At-risk nudge with a one-tap action — the retention opportunity */}
      {summary && summary.at_risk > 0 && (
        <div className="card p-4 flex flex-wrap sm:flex-nowrap items-center gap-3 bg-amber-400/[0.06] border-amber-400/20">
          <span className="w-9 h-9 rounded-xl bg-amber-400/15 text-amber-600 flex items-center justify-center shrink-0">
            <MessageCircle size={18} />
          </span>
          <p className="min-w-0 flex-1 text-sm leading-snug">
            {t('customers.opportunity', { count: summary.at_risk, vip: summary.at_risk_vip })}
          </p>
          <button
            onClick={() => {
              setSegment('at_risk');
              startCampaign();
            }}
            className="btn-primary !min-h-[38px] text-xs shrink-0"
          >
            {t('customers.reachOut')}
          </button>
        </div>
      )}

      {/* Search + segments */}
      <div className="space-y-2.5">
        <div className="relative">
          <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-ink/30" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t('customers.searchPlaceholder')}
            className="input !pl-9"
          />
        </div>
        <div className="flex flex-wrap gap-1.5">
          {SEGMENTS.map((s) => {
            const n = counts[s.id === 'all' ? 'all' : s.id];
            return (
              <button
                key={s.id}
                onClick={() => setSegment(s.id)}
                className={`text-xs font-semibold px-2.5 py-1.5 rounded-full border transition ${
                  segment === s.id
                    ? 'bg-royal-50 border-royal-200 text-royal-600'
                    : 'bg-white/60 border-black/5 text-ink/50 hover:text-ink/80'
                }`}
              >
                {t(s.label)}
                {n != null && <span className="ml-1 opacity-60">{n}</span>}
              </button>
            );
          })}
        </div>
      </div>

      {loading && <SkeletonList rows={6} />}

      {!loading && customers && (
        <div className="card overflow-hidden">
          {customers.length === 0 ? (
            <EmptyState icon={Users} title={t('customers.empty')} body={t('customers.emptyBody')} />
          ) : (
            <div className="divide-y divide-black/5">
              {customers.map((c) => (
                <CustomerRow key={c.id} customer={c} onChanged={load} />
              ))}
            </div>
          )}
        </div>
      )}

      {campaign && <CampaignSheet recipients={campaign} onClose={() => setCampaign(null)} />}
      {adding && <AddCustomer onClose={() => setAdding(false)} onDone={load} />}
    </div>
  );
}

/* -------------------------------------------------------------------------- */

function Stat({
  icon: Icon,
  label,
  value,
  hint,
  tone,
}: {
  icon: React.ComponentType<any>;
  label: string;
  value: string;
  hint?: string;
  tone?: 'royal' | 'amber';
}) {
  const tones = {
    royal: 'bg-royal-100 text-royal-600',
    amber: 'bg-amber-400/15 text-amber-600',
  };
  return (
    <div className="card p-3.5">
      <div className={`w-9 h-9 rounded-xl flex items-center justify-center mb-2 ${tone ? tones[tone] : 'bg-ink/[0.06] text-ink/60'}`}>
        <Icon size={18} />
      </div>
      <div className="text-xs text-ink/50">{label}</div>
      <div className="font-display font-bold text-lg tabular-nums break-words">{value}</div>
      {hint && <div className="text-[11px] text-ink/40">{hint}</div>}
    </div>
  );
}

function CustomerRow({ customer, onChanged }: { customer: Customer; onChanged: () => void }) {
  const t = useT();
  const toast = useToast();
  const [open, setOpen] = useState(false);

  const waLink = customer.phone
    ? `https://wa.me/${customer.phone.replace(/[^0-9]/g, '')}?text=${encodeURIComponent(
        t('customers.defaultMessage').replace(/\{name\}/g, customer.name || '')
      )}`
    : null;

  return (
    <>
      <div className="flex items-center gap-3 px-4 py-3">
        <div className="w-9 h-9 rounded-full bg-royal-50 text-royal-600 flex items-center justify-center
                        font-display font-bold text-sm shrink-0">
          {(customer.name || customer.phone || '?').trim().charAt(0).toUpperCase()}
        </div>
        <button onClick={() => setOpen(true)} className="min-w-0 flex-1 text-left">
          <div className="text-sm font-semibold truncate flex items-center gap-1.5">
            {customer.name || customer.phone || '—'}
            {customer.is_vip && <Crown size={12} className="text-royal-600 shrink-0" />}
          </div>
          <div className="text-[11px] text-ink/40 truncate">
            {t('customers.rowMeta', {
              visits: customer.visit_count,
              basket: formatMoney(customer.average_basket),
              days:
                customer.days_since_last_purchase == null
                  ? '—'
                  : formatNumber(customer.days_since_last_purchase, 0),
            })}
          </div>
        </button>
        <span className={`badge ${SEGMENT_TONE[customer.segment] || 'badge-neutral'} shrink-0 hidden sm:inline-flex`}>
          {t(`customers.seg_${customer.segment}` as TranslationKey)}
        </span>
        <div className="text-sm font-bold tabular-nums shrink-0">{formatMoney(customer.total_spent)}</div>
        {waLink && (
          <a
            href={waLink}
            target="_blank"
            rel="noopener noreferrer"
            className="btn-icon shrink-0"
            title={t('customers.whatsapp')}
            aria-label={t('customers.whatsapp')}
            onClick={() => toast.info(t('customers.openingWhatsApp'))}
          >
            <MessageCircle size={16} />
          </a>
        )}
      </div>
      {open && <CustomerDetail id={customer.id} onClose={() => setOpen(false)} onChanged={onChanged} />}
    </>
  );
}

function CustomerDetail({ id, onClose, onChanged }: { id: number; onClose: () => void; onChanged: () => void }) {
  const t = useT();
  const toast = useToast();
  const [data, setData] = useState<any>(null);
  const [points, setPoints] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api.get(`/customers/${id}`).then(setData).catch(() => setData(null));
  }, [id]);

  const redeem = async () => {
    const n = Number(points);
    if (!n || n <= 0) return;
    setBusy(true);
    try {
      await api.post(`/customers/${id}/loyalty`, { type: 'redeem', points: n });
      toast.success(t('customers.pointsRedeemed', { points: n }));
      setPoints('');
      setData(await api.get(`/customers/${id}`));
      onChanged();
    } catch (err: any) {
      toast.error(err?.message || t('customers.loyaltyFailed'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/40 sm:p-4" onClick={onClose}>
      <div
        className="bg-white w-full sm:max-w-lg rounded-t-2xl sm:rounded-2xl max-h-[85vh] overflow-y-auto"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="sticky top-0 bg-white flex items-center gap-2 px-4 py-3 border-b border-black/5">
          <div className="min-w-0 flex-1">
            <div className="font-display font-bold text-sm truncate">{data?.name || data?.phone || '—'}</div>
            <div className="text-xs text-ink/40 truncate">{data?.phone}</div>
          </div>
          <button onClick={onClose} className="btn-icon" aria-label={t('common.close')}>
            <X size={16} />
          </button>
        </div>

        {!data ? (
          <div className="p-6"><SkeletonList rows={3} /></div>
        ) : (
          <div className="p-4 space-y-4">
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
              <MiniStat label={t('customers.statSpent')} value={formatMoney(data.total_spent)} />
              <MiniStat label={t('customers.statVisits')} value={String(data.visit_count)} />
              <MiniStat label={t('customers.statPoints')} value={formatNumber(data.loyalty_points, 0)} />
            </div>

            {Number(data.loyalty_points) > 0 && (
              <div className="rounded-xl border border-black/5 p-3">
                <div className="flex items-center gap-2 mb-2">
                  <Gift size={15} className="text-royal-600" />
                  <span className="text-sm font-semibold">{t('customers.redeemTitle')}</span>
                </div>
                <div className="flex gap-2">
                  <input
                    type="number"
                    min={0}
                    max={Number(data.loyalty_points)}
                    value={points}
                    onChange={(e) => setPoints(e.target.value)}
                    placeholder={t('customers.pointsPlaceholder')}
                    className="input flex-1 !min-h-[38px]"
                  />
                  <button onClick={redeem} disabled={busy || !points} className="btn-primary !min-h-[38px] text-xs">
                    {busy ? <Loader2 size={14} className="animate-spin" /> : <Check size={14} />}
                    {t('customers.redeem')}
                  </button>
                </div>
              </div>
            )}

            {data.favourite_products?.length > 0 && (
              <div>
                <h3 className="text-xs font-semibold text-ink/50 mb-2">{t('customers.favourites')}</h3>
                <div className="space-y-1.5">
                  {data.favourite_products.map((p: any, i: number) => (
                    <div key={i} className="flex justify-between text-sm gap-3">
                      <span className="truncate">{p.product_name}</span>
                      <span className="tabular-nums shrink-0 text-ink/60">{formatMoney(p.spent)}</span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {data.sales?.length > 0 && (
              <div>
                <h3 className="text-xs font-semibold text-ink/50 mb-2">{t('customers.history')}</h3>
                <div className="divide-y divide-black/5 rounded-xl border border-black/5">
                  {data.sales.slice(0, 10).map((s: any) => (
                    <div key={s.id} className="flex items-center gap-3 px-3 py-2 text-sm">
                      <div className="min-w-0 flex-1">
                        <div className="truncate">{s.receipt_number || `#${s.id}`}</div>
                        <div className="text-[11px] text-ink/40">{formatDate(s.created_at)}</div>
                      </div>
                      <span className="tabular-nums font-semibold shrink-0">{formatMoney(s.total)}</span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

function MiniStat({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-xl bg-ink/[0.02] border border-black/5 px-3 py-2.5">
      <div className="text-[11px] text-ink/50">{label}</div>
      <div className="font-display font-bold text-sm tabular-nums break-words">{value}</div>
    </div>
  );
}

/**
 * The campaign sheet. Magida prepares each message; the owner sends it from
 * their own WhatsApp — a corner shop has no Business API account, and a link
 * that opens the app with the text ready costs nothing and works offline.
 */
function CampaignSheet({ recipients, onClose }: { recipients: Recipient[]; onClose: () => void }) {
  const t = useT();
  const [sent, setSent] = useState<Set<number>>(new Set());

  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/40 sm:p-4" onClick={onClose}>
      <div
        className="bg-white w-full sm:max-w-lg rounded-t-2xl sm:rounded-2xl max-h-[85vh] overflow-y-auto"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="sticky top-0 bg-white flex items-center gap-2 px-4 py-3 border-b border-black/5">
          <div className="min-w-0 flex-1">
            <div className="font-display font-bold text-sm">{t('customers.campaignTitle')}</div>
            <div className="text-xs text-ink/40">
              {t('customers.campaignCount', { count: recipients.length, done: sent.size })}
            </div>
          </div>
          <button onClick={onClose} className="btn-icon" aria-label={t('common.close')}>
            <X size={16} />
          </button>
        </div>

        <p className="px-4 pt-3 text-xs text-ink/50">{t('customers.campaignHint')}</p>

        <div className="p-4 space-y-2">
          {recipients.map((r) => (
            <div key={r.id} className="flex items-center gap-3 rounded-xl border border-black/5 px-3 py-2.5">
              <div className="min-w-0 flex-1">
                <div className="text-sm font-medium truncate flex items-center gap-1.5">
                  {r.name || r.phone}
                  {r.is_vip && <Crown size={11} className="text-royal-600 shrink-0" />}
                </div>
                <div className="text-[11px] text-ink/40 truncate">{r.phone}</div>
              </div>
              <a
                href={r.wa_link}
                target="_blank"
                rel="noopener noreferrer"
                onClick={() => setSent((prev) => new Set(prev).add(r.id))}
                className={`shrink-0 inline-flex items-center gap-1 text-xs font-semibold px-2.5 py-1.5 rounded-lg ${
                  sent.has(r.id) ? 'bg-royal-50 text-royal-600' : 'bg-royal-600 text-white'
                }`}
              >
                {sent.has(r.id) ? <Check size={13} /> : <MessageCircle size={13} />}
                {sent.has(r.id) ? t('customers.opened') : t('customers.send')}
              </a>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

function AddCustomer({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const t = useT();
  const toast = useToast();
  const [form, setForm] = useState({ name: '', phone: '' });
  const [busy, setBusy] = useState(false);

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      try {
        await api.post('/customers', form, { timeout: 4000 });
      } catch (err) {
        if (!shouldFallBackOffline(err)) throw err;
        await saveOfflineCustomer(form);
      }
      toast.success(t('customers.added'));
      onDone();
      onClose();
    } catch (err: any) {
      toast.error(err?.message || t('customers.addFailed'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/40 sm:p-4" onClick={onClose}>
      <form
        onSubmit={save}
        className="bg-white w-full sm:max-w-sm rounded-t-2xl sm:rounded-2xl p-4 space-y-3"
        onClick={(e) => e.stopPropagation()}
      >
        <h2 className="font-display font-bold">{t('customers.add')}</h2>
        <div>
          <label className="label">{t('customers.name')}</label>
          <input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} className="input" maxLength={120} autoFocus />
        </div>
        <div>
          <label className="label">{t('customers.phone')}</label>
          <input value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} className="input" maxLength={40} />
        </div>
        <p className="text-xs text-ink/40">{t('customers.addHint')}</p>
        <div className="flex gap-2">
          <button type="submit" disabled={busy || (!form.name.trim() && !form.phone.trim())} className="btn-primary flex-1">
            {busy ? <Loader2 size={15} className="animate-spin" /> : <Check size={15} />} {t('common.save')}
          </button>
          <button type="button" onClick={onClose} className="btn-ghost">{t('common.cancel')}</button>
        </div>
      </form>
    </div>
  );
}
