import React, { useCallback, useEffect, useState } from 'react';
import {
  Users, Search, LogOut, KeyRound, Unlock, ShieldCheck, UserX, UserCheck,
} from 'lucide-react';
import { ccApi } from '../lib/api';
import { formatMoney, timeAgo } from '../lib/format';
import type { GlobalUser, StoreSummary } from '../types';
import {
  EmptyState, Modal, PaginationBar, PlatformBadge, SkeletonPage, StatusBadge, useToast,
} from '../components/Ui';

export function UsersPage({
  refreshTick,
  onOpenStore,
}: {
  refreshTick: number;
  onOpenStore: (storeId: number) => void;
}) {
  const { push } = useToast();
  const [users, setUsers] = useState<GlobalUser[]>([]);
  const [stores, setStores] = useState<StoreSummary[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState('');
  const [role, setRole] = useState('');
  const [storeId, setStoreId] = useState<number | ''>('');
  const [activeFilter, setActiveFilter] = useState('');
  const [includePresets, setIncludePresets] = useState(false);
  const [loading, setLoading] = useState(true);

  const [credTarget, setCredTarget] = useState<GlobalUser | null>(null);
  const [newPassword, setNewPassword] = useState('');
  const [newPin, setNewPin] = useState('');
  const [savingCreds, setSavingCreds] = useState(false);

  const load = useCallback(async () => {
    try {
      const [uRes, sRes] = await Promise.all([
        ccApi.listUsers({
          search,
          role,
          store_id: storeId,
          active: activeFilter,
          include_presets: includePresets,
          page,
          limit: 30,
        }),
        stores.length === 0 ? ccApi.listStores({ limit: 200 }) : Promise.resolve(null),
      ]);
      setUsers(uRes.users);
      setTotal(uRes.total);
      if (sRes) setStores(sRes.stores);
    } catch (err: any) {
      push(err?.message || 'Failed to load users', 'error');
    } finally {
      setLoading(false);
    }
  }, [search, role, storeId, activeFilter, includePresets, page, push, stores.length]);

  useEffect(() => {
    load();
  }, [load, refreshTick]);

  async function toggleActive(u: GlobalUser) {
    try {
      await ccApi.updateUser(u.id, { active: !u.active });
      push(`${u.name} ${u.active ? 'disabled' : 'enabled'}`, 'success');
      load();
    } catch (err: any) {
      push(err?.message || 'Update failed', 'error');
    }
  }

  async function changeRole(u: GlobalUser, nextRole: 'admin' | 'manager' | 'seller') {
    try {
      await ccApi.updateUser(u.id, { role: nextRole });
      push(`${u.name} role updated to ${nextRole}`, 'success');
      load();
    } catch (err: any) {
      push(err?.message || 'Role update failed', 'error');
    }
  }

  async function forceLogout(u: GlobalUser) {
    try {
      await ccApi.forceLogoutUser(u.id);
      push(`Signed out ${u.name} from all Web & Mobile sessions`, 'success');
    } catch (err: any) {
      push(err?.message || 'Force logout failed', 'error');
    }
  }

  async function unlockPin(u: GlobalUser) {
    try {
      await ccApi.updateUser(u.id, { unlock_pin: true });
      push(`PIN unlocked for ${u.name}`, 'success');
      load();
    } catch (err: any) {
      push(err?.message || 'Failed to unlock PIN', 'error');
    }
  }

  async function handleResetCreds(e: React.FormEvent) {
    e.preventDefault();
    if (!credTarget) return;
    setSavingCreds(true);
    try {
      const payload: { password?: string; pin?: string } = {};
      if (newPassword.trim()) payload.password = newPassword.trim();
      if (newPin.trim()) payload.pin = newPin.trim();
      await ccApi.resetUserCredentials(credTarget.id, payload);
      push(`Credentials updated for ${credTarget.name}`, 'success');
      setCredTarget(null);
      setNewPassword('');
      setNewPin('');
      load();
    } catch (err: any) {
      push(err?.message || 'Reset failed', 'error');
    } finally {
      setSavingCreds(false);
    }
  }

  if (loading && users.length === 0) return <SkeletonPage />;

  return (
    <div className="space-y-6 animate-fade-in">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="page-title">All Users</h1>
          <p className="meta-label mt-0.5">
            {total} user{total === 1 ? '' : 's'} across every registered store · Manage roles, sessions, passwords &amp; PINs
          </p>
        </div>

        <button
          onClick={() => {
            setPage(1);
            setIncludePresets((v) => !v);
          }}
          className={includePresets ? 'chip-on' : 'chip-off'}
        >
          {includePresets ? 'Showing Presets' : 'Hide Preset Accounts'}
        </button>
      </div>

      {/* Filters */}
      <div className="card p-4 flex flex-col lg:flex-row gap-3">
        <div className="relative flex-1">
          <Search size={15} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-stone-400" />
          <input
            value={search}
            onChange={(e) => {
              setPage(1);
              setSearch(e.target.value);
            }}
            placeholder="Search name, email, or store..."
            className="pill-search"
          />
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <select
            value={storeId}
            onChange={(e) => {
              setPage(1);
              setStoreId(e.target.value ? Number(e.target.value) : '');
            }}
            className="input w-auto min-w-[160px] py-1.5 min-h-[38px] text-xs"
          >
            <option value="">All Stores</option>
            {stores.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>

          <select
            value={role}
            onChange={(e) => {
              setPage(1);
              setRole(e.target.value);
            }}
            className="input w-auto py-1.5 min-h-[38px] text-xs"
          >
            <option value="">All Roles</option>
            <option value="admin">Admin</option>
            <option value="manager">Manager</option>
            <option value="seller">Seller</option>
          </select>

          <select
            value={activeFilter}
            onChange={(e) => {
              setPage(1);
              setActiveFilter(e.target.value);
            }}
            className="input w-auto py-1.5 min-h-[38px] text-xs"
          >
            <option value="">All Status</option>
            <option value="true">Active</option>
            <option value="false">Disabled</option>
          </select>
        </div>
      </div>

      {/* Users List */}
      <div className="card p-4 sm:p-5 space-y-2.5">
        {users.length === 0 ? (
          <EmptyState icon={Users} title="No users found" body="Try clearing your search or store filter." />
        ) : (
          users.map((u) => {
            const isLocked = u.pin_locked_until && new Date(u.pin_locked_until).getTime() > Date.now();
            return (
              <div
                key={u.id}
                className="inset-well p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-4"
              >
                <div className="min-w-0 space-y-1">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="font-display font-bold text-sm text-ink-900 dark:text-ink-50">
                      {u.name}
                    </span>
                    <StatusBadge status={u.active ? (u.is_online ? 'online' : 'active') : 'suspended'} />
                    {u.is_online && u.online_platform && <PlatformBadge platform={u.online_platform} />}
                    {u.is_preset && <span className="badge-warning">Preset</span>}
                    {isLocked && <span className="badge-danger">PIN Locked</span>}
                  </div>
                  <div className="text-xs text-stone-500 flex flex-wrap items-center gap-2">
                    <span className="font-mono">{u.email}</span>
                    <span>·</span>
                    <button
                      onClick={() => onOpenStore(u.store_id)}
                      className="font-semibold text-ink-800 dark:text-ink-200 hover:underline"
                    >
                      {u.store_name || `Store #${u.store_id}`}
                    </button>
                    <span>·</span>
                    <span>Last login: {timeAgo(u.last_login_at)}</span>
                  </div>
                  <div className="text-[11px] text-stone-400">
                    30d: {u.sales_count_30d} sales ({formatMoney(u.revenue_30d, u.store_currency || 'XAF')}) · Max discount{' '}
                    {u.max_discount_percent}% · {u.has_password ? 'Password set' : 'Passwordless'} ·{' '}
                    {u.has_pin ? 'PIN set' : 'No PIN'}
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  <select
                    value={u.role}
                    onChange={(e) => changeRole(u, e.target.value as 'admin' | 'manager' | 'seller')}
                    className="input w-auto py-1 px-3 min-h-[34px] text-xs font-semibold capitalize"
                  >
                    <option value="admin">Admin</option>
                    <option value="manager">Manager</option>
                    <option value="seller">Seller</option>
                  </select>

                  {isLocked && (
                    <button
                      onClick={() => unlockPin(u)}
                      className="btn-secondary py-1.5 px-3 min-h-[34px] text-[11px]"
                    >
                      <Unlock size={12} />
                      <span>Unlock</span>
                    </button>
                  )}

                  <button
                    onClick={() => {
                      setCredTarget(u);
                      setNewPassword('');
                      setNewPin('');
                    }}
                    className="btn-ghost py-1.5 px-3 min-h-[34px] text-[11px]"
                  >
                    <KeyRound size={12} />
                    <span>Reset Creds</span>
                  </button>

                  <button
                    onClick={() => forceLogout(u)}
                    className="btn-ghost py-1.5 px-3 min-h-[34px] text-[11px]"
                    title="Revoke active JWTs on all devices"
                  >
                    <LogOut size={12} />
                    <span>Kick</span>
                  </button>

                  <button
                    onClick={() => toggleActive(u)}
                    className={`py-1.5 px-3 min-h-[34px] text-[11px] ${
                      u.active ? 'btn-danger' : 'btn-success'
                    }`}
                  >
                    {u.active ? <UserX size={12} /> : <UserCheck size={12} />}
                    <span>{u.active ? 'Disable' : 'Enable'}</span>
                  </button>
                </div>
              </div>
            );
          })
        )}

        <PaginationBar page={page} limit={30} total={total} onPageChange={setPage} />
      </div>

      {/* Reset Credentials Modal */}
      <Modal
        open={Boolean(credTarget)}
        onClose={() => setCredTarget(null)}
        title={`Reset Credentials · ${credTarget?.name || ''}`}
        subtitle="Updating credentials immediately signs the user out of all active devices."
      >
        <form onSubmit={handleResetCreds} className="space-y-4">
          <div>
            <label className="label">New Password (leave blank to keep current)</label>
            <input
              type="password"
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              placeholder="Minimum 6 characters"
              className="input"
            />
          </div>
          <div>
            <label className="label">New PIN (4-8 digits, leave blank to keep current)</label>
            <input
              value={newPin}
              onChange={(e) => setNewPin(e.target.value)}
              placeholder="e.g. 1234"
              className="input font-mono"
            />
          </div>
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setCredTarget(null)} className="btn-ghost">
              Cancel
            </button>
            <button type="submit" disabled={savingCreds} className="btn-primary">
              <ShieldCheck size={14} />
              <span>{savingCreds ? 'Updating...' : 'Save & Revoke Sessions'}</span>
            </button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
