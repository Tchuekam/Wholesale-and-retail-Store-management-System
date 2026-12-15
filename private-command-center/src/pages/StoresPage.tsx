import React, { useCallback, useEffect, useState } from 'react';
import {
  Store, Search, Plus, ArrowLeft, Download, ShieldAlert, CheckCircle2,
  Database, Package, Users, ReceiptText, Smartphone, Wallet, Truck,
  ClipboardList, ScrollText, ChevronDown, ChevronUp, Ban, Play,
} from 'lucide-react';
import { ccApi } from '../lib/api';
import { formatDateTime, formatMoney, formatNumber, platformLabel, timeAgo } from '../lib/format';
import type { StoreDataSection, StoreDetailResponse, StoreSummary } from '../types';
import {
  EmptyState, MiniBarMatrix, Modal, PaginationBar, PlatformBadge,
  SectionCard, SkeletonPage, StatCard, StatusBadge, useToast,
} from '../components/Ui';

const DATA_SECTIONS: { id: StoreDataSection; label: string; icon: typeof ReceiptText }[] = [
  { id: 'sales', label: 'Sales', icon: ReceiptText },
  { id: 'products', label: 'Products', icon: Package },
  { id: 'customers', label: 'Customers', icon: Users },
  { id: 'users', label: 'Staff & Users', icon: Users },
  { id: 'devices', label: 'Web/Mobile & Tills', icon: Smartphone },
  { id: 'expenses', label: 'Expenses', icon: Wallet },
  { id: 'suppliers', label: 'Suppliers', icon: Truck },
  { id: 'purchase_orders', label: 'Purchase Orders', icon: ClipboardList },
  { id: 'audit_logs', label: 'Audit Logs', icon: ScrollText },
];

export function StoresPage({
  refreshTick,
  selectedStoreId,
  onSelectStore,
}: {
  refreshTick: number;
  selectedStoreId: number | null;
  onSelectStore: (id: number | null) => void;
}) {
  if (selectedStoreId !== null) {
    return (
      <StoreExplorer
        storeId={selectedStoreId}
        refreshTick={refreshTick}
        onBack={() => onSelectStore(null)}
      />
    );
  }

  return <StoreDirectory refreshTick={refreshTick} onOpenStore={onSelectStore} />;
}

// ─── Store Directory ──────────────────────────────────────────────────────────

function StoreDirectory({
  refreshTick,
  onOpenStore,
}: {
  refreshTick: number;
  onOpenStore: (id: number) => void;
}) {
  const { push } = useToast();
  const [stores, setStores] = useState<StoreSummary[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'' | 'active' | 'suspended'>('');
  const [loading, setLoading] = useState(true);

  const [createOpen, setCreateOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  const [newStore, setNewStore] = useState({
    name: '',
    currency: 'XAF',
    plan: 'free',
    phone: '',
    address: '',
    ownerName: '',
    ownerEmail: '',
    ownerPassword: '',
    ownerPin: '',
  });

  const [suspendTarget, setSuspendTarget] = useState<StoreSummary | null>(null);
  const [suspendReason, setSuspendReason] = useState('');

  const load = useCallback(async () => {
    try {
      const res = await ccApi.listStores({ search, status: statusFilter, page, limit: 30 });
      setStores(res.stores);
      setTotal(res.total);
    } catch (err: any) {
      push(err?.message || 'Failed to load stores', 'error');
    } finally {
      setLoading(false);
    }
  }, [search, statusFilter, page, push]);

  useEffect(() => {
    load();
  }, [load, refreshTick]);

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    setCreating(true);
    try {
      const res = await ccApi.createStore({
        name: newStore.name,
        currency: newStore.currency,
        plan: newStore.plan,
        phone: newStore.phone || undefined,
        address: newStore.address || undefined,
        owner: newStore.ownerName.trim()
          ? {
              name: newStore.ownerName,
              email: newStore.ownerEmail || undefined,
              password: newStore.ownerPassword || undefined,
              pin: newStore.ownerPin || undefined,
            }
          : undefined,
      });
      push(`Store "${res.store.name}" registered`, 'success');
      setCreateOpen(false);
      setNewStore({
        name: '', currency: 'XAF', plan: 'free', phone: '', address: '',
        ownerName: '', ownerEmail: '', ownerPassword: '', ownerPin: '',
      });
      load();
    } catch (err: any) {
      push(err?.message || 'Failed to create store', 'error');
    } finally {
      setCreating(false);
    }
  }

  async function handleToggleSuspend(store: StoreSummary, reason?: string) {
    const nextStatus = store.status === 'suspended' ? 'active' : 'suspended';
    try {
      await ccApi.updateStore(store.id, {
        status: nextStatus,
        suspended_reason: nextStatus === 'suspended' ? reason || 'Suspended by platform owner' : null,
      });
      push(
        nextStatus === 'suspended' ? `${store.name} suspended` : `${store.name} reactivated`,
        'success'
      );
      setSuspendTarget(null);
      setSuspendReason('');
      load();
    } catch (err: any) {
      push(err?.message || 'Status update failed', 'error');
    }
  }

  if (loading && stores.length === 0) return <SkeletonPage />;

  return (
    <div className="space-y-6 animate-fade-in">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="page-title">Registered Stores</h1>
          <p className="meta-label mt-0.5">
            {total} registered store{total === 1 ? '' : 's'} — click any store to inspect all sales, stock, customers, staff &amp; logs
          </p>
        </div>

        <button onClick={() => setCreateOpen(true)} className="pill-action self-start sm:self-auto">
          <Plus size={15} />
          <span>Register Store</span>
        </button>
      </div>

      {/* Filters */}
      <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-3">
        <div className="relative flex-1">
          <Search size={15} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-stone-400" />
          <input
            value={search}
            onChange={(e) => {
              setPage(1);
              setSearch(e.target.value);
            }}
            placeholder="Search store name, email, phone, address..."
            className="pill-search"
          />
        </div>

        <div className="flex items-center gap-1.5">
          {([
            ['', 'All'],
            ['active', 'Active'],
            ['suspended', 'Suspended'],
          ] as const).map(([val, label]) => (
            <button
              key={label}
              onClick={() => {
                setPage(1);
                setStatusFilter(val);
              }}
              className={statusFilter === val ? 'chip-on' : 'chip-off'}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {/* Store Cards */}
      {stores.length === 0 ? (
        <div className="card">
          <EmptyState icon={Store} title="No matching stores" body="Try adjusting your search or filter." />
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {stores.map((s) => (
            <div key={s.id} className="card card-hover p-5 flex flex-col justify-between gap-4">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <h3 className="font-display font-bold text-base text-ink-900 dark:text-ink-50 truncate">
                      {s.name}
                    </h3>
                    <StatusBadge status={s.status} />
                    <span className="badge-neutral uppercase">{s.plan}</span>
                  </div>
                  <div className="text-xs text-stone-400 mt-1 truncate">
                    #{s.id} · Owner: {s.owner_name || 'Unclaimed'} {s.owner_email ? `(${s.owner_email})` : ''}
                  </div>
                </div>
                <span className="text-[11px] font-mono text-stone-400 shrink-0">{s.currency}</span>
              </div>

              <div className="grid grid-cols-3 gap-2">
                <div className="inset-well p-3">
                  <div className="text-[10px] text-stone-400 font-medium">30d Revenue</div>
                  <div className="font-display font-extrabold text-sm tabular-nums truncate">
                    {formatMoney(s.revenue_30d, s.currency)}
                  </div>
                  <div className="text-[10px] text-stone-400">{s.sales_30d} sales</div>
                </div>
                <div className="inset-well p-3">
                  <div className="text-[10px] text-stone-400 font-medium">All-Time</div>
                  <div className="font-display font-extrabold text-sm tabular-nums truncate">
                    {formatMoney(s.revenue_total, s.currency)}
                  </div>
                  <div className="text-[10px] text-stone-400">{s.products_count} products</div>
                </div>
                <div className="inset-well p-3">
                  <div className="text-[10px] text-stone-400 font-medium">Live / Staff</div>
                  <div className="font-display font-extrabold text-sm tabular-nums">
                    {s.online_clients} live
                  </div>
                  <div className="text-[10px] text-stone-400">{s.users_count} users · {s.devices_count} tills</div>
                </div>
              </div>

              {s.status === 'suspended' && s.suspended_reason && (
                <div className="px-3 py-2 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200/70 dark:border-rose-800/50 text-[11px] text-rose-700 dark:text-rose-300">
                  Suspended: {s.suspended_reason}
                </div>
              )}

              <div className="flex items-center justify-between gap-2 pt-1 border-t border-stone-200/50 dark:border-stone-800/60">
                <span className="text-[11px] text-stone-400">
                  Last sale: {timeAgo(s.last_sale_at)}
                </span>
                <div className="flex items-center gap-2">
                  <button
                    onClick={() => ccApi.exportStoreJson(s.id).catch((e) => push(e.message, 'error'))}
                    className="btn-ghost py-1.5 px-3 min-h-[32px] text-[11px]"
                    title="Export full store JSON"
                  >
                    <Download size={12} />
                    <span>Export</span>
                  </button>
                  {s.status === 'suspended' ? (
                    <button
                      onClick={() => handleToggleSuspend(s)}
                      className="btn-success py-1.5 px-3 min-h-[32px] text-[11px]"
                    >
                      <Play size={12} />
                      <span>Reactivate</span>
                    </button>
                  ) : (
                    <button
                      onClick={() => setSuspendTarget(s)}
                      className="btn-ghost py-1.5 px-3 min-h-[32px] text-[11px] text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/40"
                    >
                      <Ban size={12} />
                      <span>Suspend</span>
                    </button>
                  )}
                  <button
                    onClick={() => onOpenStore(s.id)}
                    className="btn-primary py-1.5 px-3.5 min-h-[32px] text-[11px]"
                  >
                    <Database size={12} />
                    <span>Inspect Data</span>
                  </button>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}

      <PaginationBar page={page} limit={30} total={total} onPageChange={setPage} />

      {/* Register New Store Modal */}
      <Modal
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        title="Register New Store"
        subtitle="Provision a new tenant store and optional administrator account."
      >
        <form onSubmit={handleCreate} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="sm:col-span-2">
              <label className="label">Store Name *</label>
              <input
                required
                value={newStore.name}
                onChange={(e) => setNewStore({ ...newStore, name: e.target.value })}
                placeholder="Magida Market Douala"
                className="input"
              />
            </div>
            <div>
              <label className="label">Currency</label>
              <input
                value={newStore.currency}
                onChange={(e) => setNewStore({ ...newStore, currency: e.target.value })}
                className="input"
              />
            </div>
            <div>
              <label className="label">Plan</label>
              <select
                value={newStore.plan}
                onChange={(e) => setNewStore({ ...newStore, plan: e.target.value })}
                className="input"
              >
                <option value="free">Free</option>
                <option value="pro">Pro</option>
                <option value="enterprise">Enterprise</option>
              </select>
            </div>
            <div>
              <label className="label">Phone</label>
              <input
                value={newStore.phone}
                onChange={(e) => setNewStore({ ...newStore, phone: e.target.value })}
                placeholder="+237 ..."
                className="input"
              />
            </div>
            <div>
              <label className="label">Address</label>
              <input
                value={newStore.address}
                onChange={(e) => setNewStore({ ...newStore, address: e.target.value })}
                placeholder="City / District"
                className="input"
              />
            </div>
          </div>

          <div className="inset-well space-y-3">
            <div className="text-xs font-bold text-ink-900 dark:text-ink-50">Owner Account (Optional)</div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="label">Owner Name</label>
                <input
                  value={newStore.ownerName}
                  onChange={(e) => setNewStore({ ...newStore, ownerName: e.target.value })}
                  placeholder="Jean Dupont"
                  className="input"
                />
              </div>
              <div>
                <label className="label">Owner Email</label>
                <input
                  type="email"
                  value={newStore.ownerEmail}
                  onChange={(e) => setNewStore({ ...newStore, ownerEmail: e.target.value })}
                  placeholder="owner@shop.com"
                  className="input"
                />
              </div>
              <div>
                <label className="label">Password (min 6)</label>
                <input
                  type="password"
                  value={newStore.ownerPassword}
                  onChange={(e) => setNewStore({ ...newStore, ownerPassword: e.target.value })}
                  placeholder="••••••"
                  className="input"
                />
              </div>
              <div>
                <label className="label">Admin PIN (4-8 digits)</label>
                <input
                  value={newStore.ownerPin}
                  onChange={(e) => setNewStore({ ...newStore, ownerPin: e.target.value })}
                  placeholder="1234"
                  className="input font-mono"
                />
              </div>
            </div>
          </div>

          <div className="flex justify-end gap-2 pt-2">
            <button type="button" onClick={() => setCreateOpen(false)} className="btn-ghost">
              Cancel
            </button>
            <button type="submit" disabled={creating} className="btn-primary">
              {creating ? 'Creating...' : 'Create Store'}
            </button>
          </div>
        </form>
      </Modal>

      {/* Suspend Store Modal */}
      <Modal
        open={Boolean(suspendTarget)}
        onClose={() => setSuspendTarget(null)}
        title={`Suspend ${suspendTarget?.name || 'Store'}`}
        subtitle="Suspending immediately blocks all Web, Mobile, and Till API requests for this store."
      >
        <div className="space-y-4">
          <div>
            <label className="label">Reason shown to store users</label>
            <input
              value={suspendReason}
              onChange={(e) => setSuspendReason(e.target.value)}
              placeholder="e.g. Subscription payment overdue"
              className="input"
            />
          </div>
          <div className="flex justify-end gap-2">
            <button onClick={() => setSuspendTarget(null)} className="btn-ghost">Cancel</button>
            <button
              onClick={() => suspendTarget && handleToggleSuspend(suspendTarget, suspendReason)}
              className="btn-danger"
            >
              Confirm Suspension
            </button>
          </div>
        </div>
      </Modal>
    </div>
  );
}

// ─── Full Store Data Explorer ─────────────────────────────────────────────────

function StoreExplorer({
  storeId,
  refreshTick,
  onBack,
}: {
  storeId: number;
  refreshTick: number;
  onBack: () => void;
}) {
  const { push } = useToast();
  const [detail, setDetail] = useState<StoreDetailResponse | null>(null);
  const [loading, setLoading] = useState(true);

  const [section, setSection] = useState<StoreDataSection>('sales');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [sectionData, setSectionData] = useState<{ items: any[]; devices?: any[]; clients?: any[]; total: number }>({
    items: [],
    total: 0,
  });
  const [loadingSection, setLoadingSection] = useState(false);
  const [expandedSaleId, setExpandedSaleId] = useState<number | null>(null);

  const [planDraft, setPlanDraft] = useState('free');
  const [notesDraft, setNotesDraft] = useState('');
  const [savingMeta, setSavingMeta] = useState(false);

  const loadDetail = useCallback(async () => {
    try {
      const res = await ccApi.getStore(storeId);
      setDetail(res);
      setPlanDraft(res.store.plan || 'free');
      setNotesDraft(res.store.notes || '');
    } catch (err: any) {
      push(err?.message || 'Failed to load store details', 'error');
    } finally {
      setLoading(false);
    }
  }, [storeId, push]);

  const loadSection = useCallback(async () => {
    setLoadingSection(true);
    try {
      const res = await ccApi.getStoreData(storeId, section, { search, page, limit: 30 });
      setSectionData({
        items: res.items || [],
        devices: res.devices,
        clients: res.clients,
        total: res.total || 0,
      });
    } catch (err: any) {
      push(err?.message || `Failed to load ${section}`, 'error');
    } finally {
      setLoadingSection(false);
    }
  }, [storeId, section, search, page, push]);

  useEffect(() => {
    loadDetail();
  }, [loadDetail, refreshTick]);

  useEffect(() => {
    loadSection();
  }, [loadSection, refreshTick]);

  if (loading && !detail) return <SkeletonPage />;
  if (!detail) return null;

  const { store, metrics, counts } = detail;
  const cur = store.currency || 'XAF';

  async function saveStoreMeta() {
    setSavingMeta(true);
    try {
      await ccApi.updateStore(store.id, { plan: planDraft, notes: notesDraft });
      push('Store metadata updated', 'success');
      loadDetail();
    } catch (err: any) {
      push(err?.message || 'Update failed', 'error');
    } finally {
      setSavingMeta(false);
    }
  }

  async function toggleStatus() {
    const next = store.status === 'suspended' ? 'active' : 'suspended';
    try {
      await ccApi.updateStore(store.id, {
        status: next,
        suspended_reason: next === 'suspended' ? 'Suspended from Store Data Explorer' : null,
      });
      push(`Store ${next}`, 'success');
      loadDetail();
    } catch (err: any) {
      push(err?.message || 'Failed', 'error');
    }
  }

  return (
    <div className="space-y-6 animate-fade-in">
      {/* Top Breadcrumb & Controls */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <button onClick={onBack} className="btn-icon shrink-0" title="Back to all stores">
            <ArrowLeft size={16} />
          </button>
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <h1 className="page-title truncate">{store.name}</h1>
              <StatusBadge status={store.status} />
              <span className="badge-neutral uppercase">{store.plan}</span>
            </div>
            <p className="meta-label mt-0.5 truncate">
              Store #{store.id} · {store.currency} · {store.phone || 'No phone'} · {store.address || 'No address'}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            onClick={() => ccApi.exportStoreJson(store.id).catch((e) => push(e.message, 'error'))}
            className="btn-secondary"
          >
            <Download size={14} />
            <span>Export JSON</span>
          </button>
          <button
            onClick={toggleStatus}
            className={store.status === 'suspended' ? 'btn-success' : 'btn-danger'}
          >
            {store.status === 'suspended' ? <CheckCircle2 size={14} /> : <ShieldAlert size={14} />}
            <span>{store.status === 'suspended' ? 'Reactivate' : 'Suspend Store'}</span>
          </button>
        </div>
      </div>

      {/* Store KPI Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
        <StatCard
          icon={ReceiptText}
          label="30-Day Revenue"
          value={formatMoney(metrics.revenue_30d, cur)}
          hint={`Today: ${formatMoney(metrics.revenue_today, cur)} (${metrics.sales_today} sales)`}
        />
        <StatCard
          icon={Wallet}
          label="30-Day Net Profit"
          value={formatMoney(metrics.net_profit_30d, cur)}
          hint={`Gross: ${formatMoney(metrics.gross_profit_30d, cur)} · Exp: ${formatMoney(metrics.expenses_30d, cur)}`}
        />
        <StatCard
          icon={Package}
          label="Inventory Retail Value"
          value={formatMoney(metrics.inventory_retail_value, cur)}
          hint={`Cost: ${formatMoney(metrics.inventory_cost_value, cur)} · ${metrics.product_count} active SKUs`}
        />
        <StatCard
          icon={Users}
          label="Store Footprint"
          value={`${counts.online_clients_count} live`}
          hint={`${counts.users_count} staff · ${counts.customers_count} customers · ${counts.devices_count} tills`}
        />
      </div>

      {/* 14d Trend + Admin Notes & Plan */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        <SectionCard title="14-Day Revenue Trend" className="lg:col-span-2">
          <MiniBarMatrix
            heightClass="h-24"
            items={detail.daily_trend_14d.map((d) => ({
              key: d.date,
              value: d.revenue,
              tooltip: `${d.date}: ${formatMoney(d.revenue, cur)} (${d.sales_count} sales)`,
            }))}
          />
          {detail.payment_methods_30d.length > 0 && (
            <div className="flex flex-wrap gap-2 mt-4 pt-3 border-t border-stone-200/60 dark:border-stone-800">
              {detail.payment_methods_30d.map((pm) => (
                <span key={pm.payment_method} className="badge-neutral capitalize">
                  {pm.payment_method}: {formatMoney(pm.revenue, cur)} ({pm.sales_count})
                </span>
              ))}
            </div>
          )}
        </SectionCard>

        <SectionCard title="Owner Controls & Notes">
          <div className="space-y-3">
            <div>
              <label className="label">Subscription Plan</label>
              <select
                value={planDraft}
                onChange={(e) => setPlanDraft(e.target.value)}
                className="input"
              >
                <option value="free">Free</option>
                <option value="pro">Pro</option>
                <option value="enterprise">Enterprise</option>
              </select>
            </div>
            <div>
              <label className="label">Internal Notes</label>
              <textarea
                rows={2}
                value={notesDraft}
                onChange={(e) => setNotesDraft(e.target.value)}
                placeholder="Account manager notes..."
                className="input min-h-[68px] py-2"
              />
            </div>
            <button onClick={saveStoreMeta} disabled={savingMeta} className="btn-primary w-full">
              {savingMeta ? 'Saving...' : 'Save Plan & Notes'}
            </button>
          </div>
        </SectionCard>
      </div>

      {/* Interactive Store Data Explorer */}
      <SectionCard
        title="Full Store Database Explorer"
        icon={<Database size={17} className="text-stone-400" />}
        action={
          <div className="relative w-52 sm:w-64">
            <Search size={13} className="absolute left-3 top-1/2 -translate-y-1/2 text-stone-400" />
            <input
              value={search}
              onChange={(e) => {
                setPage(1);
                setSearch(e.target.value);
              }}
              placeholder={`Search ${section}...`}
              className="pill-search pl-8 min-h-[34px] py-1.5"
            />
          </div>
        }
      >
        {/* Section Tabs */}
        <div className="flex items-center gap-1.5 overflow-x-auto pb-3 mb-4 border-b border-stone-200/60 dark:border-stone-800">
          {DATA_SECTIONS.map((tab) => {
            const Icon = tab.icon;
            return (
              <button
                key={tab.id}
                onClick={() => {
                  setSection(tab.id);
                  setPage(1);
                  setSearch('');
                }}
                className={section === tab.id ? 'chip-on' : 'chip-off'}
              >
                <Icon size={13} />
                <span>{tab.label}</span>
              </button>
            );
          })}
        </div>

        {/* Section Content */}
        {loadingSection ? (
          <div className="py-12 text-center text-xs text-stone-400">Loading {section}...</div>
        ) : section === 'devices' ? (
          <div className="space-y-4">
            <div>
              <h4 className="text-xs font-bold text-stone-500 uppercase tracking-wider mb-2">
                Live Web &amp; Mobile App Sessions ({sectionData.clients?.length || 0})
              </h4>
              {(sectionData.clients || []).length === 0 ? (
                <p className="text-xs text-stone-400 py-4">No active Web/Mobile sessions for this store.</p>
              ) : (
                <div className="space-y-2">
                  {(sectionData.clients || []).map((c: any) => (
                    <div key={c.install_id} className="inset-well p-3 flex items-center justify-between gap-3 flex-wrap">
                      <div className="min-w-0">
                        <div className="flex items-center gap-2 flex-wrap">
                          <PlatformBadge platform={c.platform} />
                          <StatusBadge status={c.live_status} />
                          <span className="text-xs font-bold">{c.user_name || 'Guest / Unauthenticated'}</span>
                        </div>
                        <div className="text-[11px] text-stone-400 mt-1 font-mono">
                          {c.install_id} · {c.current_screen || '/'} · v{c.app_version || '?'} · {c.ip_address || '—'}
                        </div>
                      </div>
                      <span className="text-[11px] text-stone-400">{timeAgo(c.last_seen_at)}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div>
              <h4 className="text-xs font-bold text-stone-500 uppercase tracking-wider mb-2">
                Paired Hardware Tills ({sectionData.devices?.length || 0})
              </h4>
              {(sectionData.devices || []).length === 0 ? (
                <p className="text-xs text-stone-400 py-4">No paired hardware tills for this store.</p>
              ) : (
                <div className="space-y-2">
                  {(sectionData.devices || []).map((d: any) => (
                    <div key={d.id} className="inset-well p-3 flex items-center justify-between gap-3">
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="text-xs font-bold">{d.device_name}</span>
                          <StatusBadge status={d.status} />
                          <span className="badge-neutral">{d.device_type}</span>
                        </div>
                        <div className="text-[11px] text-stone-400 font-mono mt-0.5">
                          {d.device_id} · {d.ip_address || '—'}
                        </div>
                      </div>
                      <span className="text-[11px] text-stone-400">{timeAgo(d.last_seen_at)}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        ) : sectionData.items.length === 0 ? (
          <EmptyState icon={Database} title={`No ${section} records found`} />
        ) : (
          <div className="space-y-2">
            {section === 'sales' &&
              sectionData.items.map((sale: any) => {
                const open = expandedSaleId === sale.id;
                return (
                  <div key={sale.id} className="inset-well p-3.5 space-y-2">
                    <button
                      type="button"
                      onClick={() => setExpandedSaleId(open ? null : sale.id)}
                      className="w-full flex items-center justify-between gap-3 text-left"
                    >
                      <div className="min-w-0">
                        <div className="text-xs font-bold text-ink-900 dark:text-ink-50 flex items-center gap-2">
                          <span>{sale.receipt_number || `Sale #${sale.id}`}</span>
                          <span className="badge-neutral capitalize">{sale.payment_method}</span>
                          {sale.status === 'voided' && <span className="badge-danger">voided</span>}
                        </div>
                        <div className="text-[11px] text-stone-400 mt-0.5">
                          {formatDateTime(sale.created_at)} · Seller: {sale.seller_name || 'Unknown'}
                          {sale.customer_name ? ` · Customer: ${sale.customer_name}` : ''}
                        </div>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <span className="font-display font-extrabold text-sm tabular-nums">
                          {formatMoney(sale.total, cur)}
                        </span>
                        {open ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
                      </div>
                    </button>
                    {open && Array.isArray(sale.items) && (
                      <div className="pt-2 border-t border-stone-200/60 dark:border-stone-800 space-y-1">
                        {sale.items.map((it: any) => (
                          <div key={it.id} className="flex items-center justify-between text-[11px] text-stone-600 dark:text-stone-300">
                            <span>
                              {it.product_name} × {formatNumber(it.quantity)} @ {formatMoney(it.unit_price, cur)}
                            </span>
                            <span className="font-semibold tabular-nums">{formatMoney(it.subtotal, cur)}</span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })}

            {section === 'products' &&
              sectionData.items.map((p: any) => (
                <div key={p.id} className="inset-well p-3 flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="text-xs font-bold truncate">{p.name}</span>
                      {!p.active && <span className="badge-neutral">inactive</span>}
                      {Number(p.stock_quantity) <= Number(p.low_stock_threshold) && (
                        <span className="badge-warning">Low Stock</span>
                      )}
                    </div>
                    <div className="text-[11px] text-stone-400 mt-0.5">
                      {p.category_name || 'Uncategorized'} · SKU: {p.sku || '—'} · Barcode: {p.barcode || '—'}
                    </div>
                  </div>
                  <div className="text-right shrink-0 tabular-nums">
                    <div className="text-xs font-extrabold">{formatMoney(p.price, cur)}</div>
                    <div className="text-[11px] text-stone-400">
                      Stock: {formatNumber(p.stock_quantity)} {p.unit}
                    </div>
                  </div>
                </div>
              ))}

            {section === 'customers' &&
              sectionData.items.map((c: any) => (
                <div key={c.id} className="inset-well p-3 flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className="text-xs font-bold truncate">{c.name || 'Unnamed Customer'}</div>
                    <div className="text-[11px] text-stone-400">
                      {c.phone || 'No phone'} · {c.visit_count} visits · {formatNumber(c.loyalty_points)} pts
                    </div>
                  </div>
                  <div className="text-right shrink-0 tabular-nums">
                    <div className="text-xs font-extrabold">{formatMoney(c.total_spent, cur)}</div>
                    <div className="text-[10px] text-stone-400">Last: {timeAgo(c.last_purchase_at)}</div>
                  </div>
                </div>
              ))}

            {section === 'users' &&
              sectionData.items.map((u: any) => (
                <div key={u.id} className="inset-well p-3 flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="text-xs font-bold">{u.name}</span>
                      <span className="badge-neutral capitalize">{u.role}</span>
                      {!u.active && <span className="badge-danger">Disabled</span>}
                      {u.is_preset && <span className="badge-warning">Preset</span>}
                    </div>
                    <div className="text-[11px] text-stone-400 mt-0.5">
                      {u.email} · Max discount: {u.max_discount_percent}% · Last login: {timeAgo(u.last_login_at)}
                    </div>
                  </div>
                  <div className="text-right shrink-0 tabular-nums">
                    <div className="text-xs font-bold">{formatMoney(u.revenue_30d, cur)}</div>
                    <div className="text-[10px] text-stone-400">{u.sales_count_30d} sales (30d)</div>
                  </div>
                </div>
              ))}

            {section === 'expenses' &&
              sectionData.items.map((ex: any) => (
                <div key={ex.id} className="inset-well p-3 flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className="text-xs font-bold capitalize">{ex.category}</div>
                    <div className="text-[11px] text-stone-400">
                      {ex.description || 'No description'} · {ex.seller_name || 'Admin'} · {formatDateTime(ex.created_at)}
                    </div>
                  </div>
                  <span className="text-xs font-extrabold text-rose-600 tabular-nums shrink-0">
                    -{formatMoney(ex.amount, cur)}
                  </span>
                </div>
              ))}

            {section === 'suppliers' &&
              sectionData.items.map((sup: any) => (
                <div key={sup.id} className="inset-well p-3 flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className="text-xs font-bold">{sup.name}</div>
                    <div className="text-[11px] text-stone-400">
                      {sup.phone || '—'} · {sup.email || '—'} · Lead time {sup.lead_time_days}d
                    </div>
                  </div>
                  <div className="text-right text-[11px] text-stone-500 shrink-0">
                    {sup.products_count} SKUs · {sup.po_count} POs
                  </div>
                </div>
              ))}

            {section === 'purchase_orders' &&
              sectionData.items.map((po: any) => (
                <div key={po.id} className="inset-well p-3 flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="text-xs font-bold">{po.reference || `PO #${po.id}`}</span>
                      <span className="badge-info capitalize">{po.status}</span>
                    </div>
                    <div className="text-[11px] text-stone-400">
                      {po.supplier_name || 'No supplier'} · {po.item_count} items · {formatDateTime(po.created_at)}
                    </div>
                  </div>
                  <span className="text-xs font-extrabold tabular-nums">{formatMoney(po.expected_total, cur)}</span>
                </div>
              ))}

            {section === 'audit_logs' &&
              sectionData.items.map((log: any) => (
                <div key={log.id} className="inset-well p-3 flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className="text-xs font-mono font-semibold">{log.action}</div>
                    <div className="text-[11px] text-stone-400">
                      {log.user_name || 'System'} {log.device_id ? `· ${log.device_id}` : ''}
                    </div>
                  </div>
                  <span className="text-[11px] text-stone-400 shrink-0">{timeAgo(log.created_at)}</span>
                </div>
              ))}
          </div>
        )}

        <PaginationBar page={page} limit={30} total={sectionData.total} onPageChange={setPage} />
      </SectionCard>
    </div>
  );
}
