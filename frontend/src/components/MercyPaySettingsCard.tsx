import React, { useCallback, useEffect, useState } from 'react';
import {
  CreditCard,
  Loader2,
  RefreshCw,
  CheckCircle2,
  AlertCircle,
  Copy,
  KeyRound,
  Wallet,
  Send,
  RotateCcw,
  ExternalLink,
  ShieldCheck,
} from 'lucide-react';
import { api } from '../lib/api';
import { formatMoney, formatDate } from '../lib/format';
import { useAuth } from '../lib/auth';
import { useToast } from './ui/Toast';
import { useConfirm } from './ui/ConfirmDialog';
import { useT } from '../lib/i18n';

interface MercyWallet {
  id: string;
  channel: string;
  country?: string | null;
  provider?: string | null;
  currency: string;
  available_balance: number;
  pending_balance: number;
}

interface MercyTransaction {
  id: number;
  gateway_id: string;
  kind: string;
  livemode: boolean;
  amount: string | number;
  fee_amount?: string | number;
  net_amount?: string | number;
  currency: string;
  payment_method?: string | null;
  provider?: string | null;
  payer_phone?: string | null;
  payer_name?: string | null;
  status: string;
  checkout_url?: string | null;
  created_at: string;
}

interface MercyAccountResponse {
  configured: boolean;
  enabled: boolean;
  active: boolean;
  mode: 'sandbox' | 'live' | null;
  masked_key: string | null;
  key_source: 'store' | 'env' | null;
  webhook_secret_configured: boolean;
  webhook_url: string;
  account?: {
    merchant?: {
      name?: string;
      status?: string;
      kyc_status?: string;
      default_currency?: string;
    };
    wallets?: MercyWallet[];
    fees?: {
      mobile_money?: { rate_bps?: number };
      card?: { rate_bps?: number; fixed_fee?: Record<string, number> };
      payout?: { rate_bps?: number };
    };
  } | null;
  provider_status?: {
    overall?: string;
    countries?: {
      code: string;
      label: string;
      operators?: { code: string; label: string; status: string; status_label?: string }[];
    }[];
  } | null;
  recent_gateway_payments?: any[];
  transactions?: MercyTransaction[];
}

export function MercyPaySettingsCard() {
  const { user, offlineSession, store } = useAuth();
  const toast = useToast();
  const confirm = useConfirm();
  const t = useT();

  const [data, setData] = useState<MercyAccountResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Admin config inputs
  const [apiKeyInput, setApiKeyInput] = useState('');
  const [webhookSecretInput, setWebhookSecretInput] = useState('');
  const [savingConfig, setSavingConfig] = useState(false);

  // Payout form
  const [payoutOpen, setPayoutOpen] = useState(false);
  const [payoutProvider, setPayoutProvider] = useState<'MTN_MOMO_CMR' | 'ORANGE_CMR'>('MTN_MOMO_CMR');
  const [payoutPhone, setPayoutPhone] = useState(store?.momo_number || '');
  const [payoutAmount, setPayoutAmount] = useState('');
  const [payoutBusy, setPayoutBusy] = useState(false);

  const [refundBusyId, setRefundBusyId] = useState<string | null>(null);

  const isAdmin = user?.role === 'admin';

  const loadAccount = useCallback(async () => {
    if (offlineSession || user?.is_guest) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const res = await api.get<MercyAccountResponse>('/payments/account', { timeout: 15_000, noRetry: true });
      setData(res);
    } catch (err: any) {
      setError(err?.message || t('mercy.loadFailed'));
    } finally {
      setLoading(false);
    }
  }, [offlineSession, user?.is_guest, t]);

  useEffect(() => {
    void loadAccount();
  }, [loadAccount]);

  if (offlineSession || user?.is_guest) return null;

  async function handleSaveConfig(e: React.FormEvent) {
    e.preventDefault();
    if (!isAdmin || savingConfig) return;
    const payload: Record<string, any> = {};
    if (apiKeyInput.trim()) payload.api_key = apiKeyInput.trim();
    if (webhookSecretInput.trim()) payload.webhook_secret = webhookSecretInput.trim();
    if (Object.keys(payload).length === 0) return;

    setSavingConfig(true);
    try {
      await api.put('/payments/config', payload, { timeout: 15_000, noRetry: true });
      setApiKeyInput('');
      setWebhookSecretInput('');
      toast.success(t('mercy.configSaved'));
      await loadAccount();
    } catch (err: any) {
      toast.error(err?.message || t('mercy.configFailed'));
    } finally {
      setSavingConfig(false);
    }
  }

  async function handleToggleEnabled() {
    if (!isAdmin || !data || savingConfig) return;
    setSavingConfig(true);
    try {
      await api.put('/payments/config', { enabled: !data.enabled }, { timeout: 10_000, noRetry: true });
      toast.success(t('mercy.configSaved'));
      await loadAccount();
    } catch (err: any) {
      toast.error(err?.message || t('mercy.configFailed'));
    } finally {
      setSavingConfig(false);
    }
  }

  async function handlePayout(e: React.FormEvent) {
    e.preventDefault();
    if (!isAdmin || payoutBusy) return;
    const amt = Math.round(Number(payoutAmount) || 0);
    if (amt < 500 || !payoutPhone.trim()) {
      toast.error(t('mercy.payoutInvalid'));
      return;
    }
    setPayoutBusy(true);
    try {
      await api.post(
        '/payments/payouts',
        {
          amount: amt,
          currency: data?.account?.merchant?.default_currency || store?.currency || 'XAF',
          country: 'CMR',
          provider: payoutProvider,
          phone: payoutPhone.trim(),
          purpose: `${store?.name || 'MAGIDA'} withdrawal`,
        },
        { timeout: 18_000, noRetry: true }
      );
      toast.success(t('mercy.payoutSubmitted'));
      setPayoutAmount('');
      setPayoutOpen(false);
      await loadAccount();
    } catch (err: any) {
      toast.error(err?.message || t('mercy.payoutFailed'));
    } finally {
      setPayoutBusy(false);
    }
  }

  async function handleRefund(gatewayId: string, amount: number) {
    if (!isAdmin || refundBusyId) return;
    const ok = await confirm({
      title: t('mercy.refundConfirmTitle'),
      message: t('mercy.refundConfirmBody', { amount: formatMoney(amount), id: gatewayId }),
      confirmLabel: t('mercy.refund'),
      destructive: true,
    });
    if (!ok) return;
    setRefundBusyId(gatewayId);
    try {
      await api.post(
        `/payments/transactions/${encodeURIComponent(gatewayId)}/refund`,
        { reason: 'Refunded by store admin in MAGIDA' },
        { timeout: 18_000, noRetry: true }
      );
      toast.success(t('mercy.refundSuccess'));
      await loadAccount();
    } catch (err: any) {
      toast.error(err?.message || t('mercy.refundFailed'));
    } finally {
      setRefundBusyId(null);
    }
  }

  const cmrOperators =
    data?.provider_status?.countries?.find((c) => c.code === 'CMR')?.operators || [];
  const wallets = data?.account?.wallets || [];
  const totalAvailable = wallets.reduce((s, w) => s + Number(w.available_balance || 0), 0);
  const transactions = data?.transactions || [];

  return (
    <div className="card overflow-hidden">
      <div className="flex items-center gap-2 px-4 sm:px-5 py-3.5 border-b border-black/5">
        <CreditCard size={16} className="text-emerald-600" />
        <div className="min-w-0">
          <h2 className="font-display font-bold text-sm truncate">{t('mercy.title')}</h2>
          <p className="text-[11px] text-ink/40 truncate">{t('mercy.subtitle')}</p>
        </div>
        <div className="ml-auto flex items-center gap-2 shrink-0">
          {data?.configured && (
            <span
              className={`badge text-[10px] ${
                data.mode === 'live'
                  ? 'badge-success'
                  : 'badge-warning'
              }`}
            >
              {data.mode === 'live' ? t('mercy.modeLive') : t('mercy.modeSandbox')}
            </span>
          )}
          <button
            type="button"
            onClick={() => void loadAccount()}
            disabled={loading}
            aria-label={t('common.refresh')}
            className="w-8 h-8 shrink-0 rounded-full bg-stone-100 dark:bg-stone-800 hover:bg-stone-200 dark:hover:bg-stone-700 flex items-center justify-center transition"
          >
            <RefreshCw size={13} className={loading ? 'animate-spin' : ''} />
          </button>
        </div>
      </div>

      <div className="p-4 sm:p-5 space-y-4">
        {loading && !data ? (
          <div className="flex items-center justify-center py-6 text-stone-400 text-xs gap-2">
            <Loader2 size={15} className="animate-spin" />
            <span>{t('mercy.loading')}</span>
          </div>
        ) : (
          <>
            {error && (
              <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-xs text-rose-700 dark:text-rose-300 flex items-center gap-2">
                <AlertCircle size={14} className="shrink-0" />
                <span>{error}</span>
              </div>
            )}

            {/* Merchant Account & Operator Status Summary */}
            {data?.configured && data.account?.merchant && (
              <div className="inset-well p-3.5 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <CheckCircle2 size={15} className="text-emerald-600 shrink-0" />
                    <div className="min-w-0">
                      <div className="text-xs font-bold text-ink-900 dark:text-ink-50 truncate">
                        {data.account.merchant.name}
                      </div>
                      <div className="text-[10px] font-mono text-stone-500">
                        {data.masked_key} · KYC: {data.account.merchant.kyc_status || 'active'}
                      </div>
                    </div>
                  </div>
                  {isAdmin && (
                    <button
                      type="button"
                      onClick={() => void handleToggleEnabled()}
                      disabled={savingConfig}
                      className={`px-3 py-1 rounded-full text-[11px] font-semibold transition ${
                        data.enabled
                          ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/70 dark:text-emerald-300'
                          : 'bg-stone-200 text-stone-600 dark:bg-stone-800 dark:text-stone-300'
                      }`}
                    >
                      {data.enabled ? t('mercy.enabled') : t('mercy.disabled')}
                    </button>
                  )}
                </div>

                {/* Live Operator Pills */}
                {cmrOperators.length > 0 && (
                  <div className="flex flex-wrap gap-1.5">
                    {cmrOperators.map((op) => (
                      <span
                        key={op.code}
                        className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-white dark:bg-stone-900 border border-stone-200/80 dark:border-stone-700 text-[11px] font-medium"
                      >
                        <span
                          className={`w-2 h-2 rounded-full ${
                            op.status === 'operational' ? 'bg-emerald-500' : 'bg-amber-500'
                          }`}
                        />
                        <span>{op.label}</span>
                      </span>
                    ))}
                    <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-white dark:bg-stone-900 border border-stone-200/80 dark:border-stone-700 text-[11px] font-medium">
                      <span className="w-2 h-2 rounded-full bg-emerald-500" />
                      <span>Visa / Mastercard</span>
                    </span>
                  </div>
                )}

                {/* Wallet Balances */}
                {wallets.length > 0 && (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1">
                    {wallets.map((w) => (
                      <div
                        key={w.id}
                        className="rounded-xl bg-white dark:bg-stone-900 border border-stone-200/70 dark:border-stone-700 px-3 py-2.5 flex items-center justify-between gap-2"
                      >
                        <div className="min-w-0">
                          <div className="text-[10px] font-bold uppercase tracking-wider text-stone-400 truncate">
                            {w.provider || w.channel}
                          </div>
                          <div className="text-sm font-extrabold tabular-nums text-ink-900 dark:text-ink-50">
                            {formatMoney(Number(w.available_balance || 0))}
                          </div>
                        </div>
                        <Wallet size={16} className="text-emerald-600 shrink-0" />
                      </div>
                    ))}
                  </div>
                )}

                {/* Payout Action Bar (Admin) */}
                {isAdmin && (
                  <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-stone-200/60 dark:border-stone-800">
                    <span className="text-[11px] text-stone-500">
                      {t('mercy.totalAvailable', { amount: formatMoney(totalAvailable) })}
                    </span>
                    <button
                      type="button"
                      onClick={() => setPayoutOpen((v) => !v)}
                      className="btn-secondary text-[11px] !py-1.5 !px-3 rounded-full"
                    >
                      <Send size={11} />
                      <span>{t('mercy.withdrawFunds')}</span>
                    </button>
                  </div>
                )}

                {isAdmin && payoutOpen && (
                  <form onSubmit={handlePayout} className="pt-2 border-t border-stone-200/60 dark:border-stone-800 space-y-2.5">
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                      <select
                        className="input !py-2 text-xs"
                        value={payoutProvider}
                        onChange={(e) => setPayoutProvider(e.target.value as 'MTN_MOMO_CMR' | 'ORANGE_CMR')}
                      >
                        <option value="MTN_MOMO_CMR">MTN Mobile Money</option>
                        <option value="ORANGE_CMR">Orange Money</option>
                      </select>
                      <input
                        type="tel"
                        className="input !py-2 text-xs font-mono"
                        value={payoutPhone}
                        onChange={(e) => setPayoutPhone(e.target.value)}
                        placeholder="6XX XX XX XX"
                      />
                      <input
                        type="number"
                        min={500}
                        step={50}
                        className="input !py-2 text-xs font-mono"
                        value={payoutAmount}
                        onChange={(e) => setPayoutAmount(e.target.value)}
                        placeholder={t('mercy.payoutAmountPlaceholder')}
                      />
                    </div>
                    <div className="flex justify-end gap-2">
                      <button
                        type="button"
                        onClick={() => setPayoutOpen(false)}
                        className="btn-secondary text-xs !py-1.5 !px-3 rounded-full"
                      >
                        {t('common.cancel')}
                      </button>
                      <button
                        type="submit"
                        disabled={payoutBusy}
                        className="btn-primary text-xs !py-1.5 !px-4"
                      >
                        {payoutBusy && <Loader2 size={12} className="animate-spin" />}
                        <span>{t('mercy.confirmPayout')}</span>
                      </button>
                    </div>
                  </form>
                )}
              </div>
            )}

            {/* Recent Gateway Transactions */}
            {transactions.length > 0 && (
              <div className="space-y-2">
                <div className="text-[11px] font-bold uppercase tracking-wider text-stone-400">
                  {t('mercy.recentTransactions')}
                </div>
                <div className="divide-y divide-stone-200/60 dark:divide-stone-800 rounded-2xl border border-stone-200/70 dark:border-stone-800 overflow-hidden">
                  {transactions.slice(0, 6).map((tx) => (
                    <div
                      key={tx.gateway_id}
                      className="px-3 py-2.5 bg-white dark:bg-stone-900 flex items-center justify-between gap-2 text-xs"
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="font-bold tabular-nums text-ink-900 dark:text-ink-50">
                            {formatMoney(Number(tx.amount || 0))}
                          </span>
                          <span
                            className={`badge text-[9px] py-0 ${
                              tx.status === 'succeeded'
                                ? 'badge-success'
                                : tx.status === 'failed' || tx.status === 'refunded'
                                  ? 'badge-danger'
                                  : 'badge-warning'
                            }`}
                          >
                            {tx.status}
                          </span>
                          <span className="text-[10px] font-mono text-stone-400">
                            {tx.provider || tx.kind}
                          </span>
                        </div>
                        <div className="text-[10px] text-stone-400 truncate">
                          {tx.payer_phone || tx.payer_name || tx.gateway_id} · {formatDate(tx.created_at)}
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        {tx.checkout_url && tx.status === 'pending' && (
                          <a
                            href={tx.checkout_url}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="p-1.5 rounded-lg text-stone-500 hover:text-ink-900 hover:bg-stone-100"
                            title={t('mercy.openCheckout')}
                          >
                            <ExternalLink size={13} />
                          </a>
                        )}
                        {isAdmin && tx.status === 'succeeded' && tx.kind !== 'payout' && (
                          <button
                            type="button"
                            disabled={refundBusyId === tx.gateway_id}
                            onClick={() => void handleRefund(tx.gateway_id, Number(tx.amount || 0))}
                            className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-stone-100 dark:bg-stone-800 hover:bg-rose-50 hover:text-rose-700 text-[10px] font-semibold transition"
                          >
                            {refundBusyId === tx.gateway_id ? (
                              <Loader2 size={10} className="animate-spin" />
                            ) : (
                              <RotateCcw size={10} />
                            )}
                            <span>{t('mercy.refund')}</span>
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Admin API Key & Webhook Setup */}
            {isAdmin && (
              <form onSubmit={handleSaveConfig} className="pt-3 border-t border-black/5 space-y-3">
                <div className="flex items-center gap-1.5 text-xs font-bold text-ink-900 dark:text-ink-50">
                  <KeyRound size={13} className="text-emerald-600" />
                  <span>{t('mercy.credentialsTitle')}</span>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  <div>
                    <label className="label">{t('mercy.apiKeyLabel')}</label>
                    <input
                      type="password"
                      autoComplete="off"
                      value={apiKeyInput}
                      onChange={(e) => setApiKeyInput(e.target.value)}
                      placeholder={data?.masked_key || 'mp_sandbox_... / mp_live_...'}
                      className="input font-mono text-xs"
                    />
                  </div>
                  <div>
                    <label className="label">{t('mercy.webhookSecretLabel')}</label>
                    <input
                      type="password"
                      autoComplete="off"
                      value={webhookSecretInput}
                      onChange={(e) => setWebhookSecretInput(e.target.value)}
                      placeholder={data?.webhook_secret_configured ? 'whsec_••••••••' : 'whsec_...'}
                      className="input font-mono text-xs"
                    />
                  </div>
                </div>

                {data?.webhook_url && (
                  <div className="flex items-center justify-between gap-2 rounded-xl bg-stone-50 dark:bg-stone-800/70 border border-stone-200/70 dark:border-stone-700 px-3 py-2 text-[11px]">
                    <div className="min-w-0">
                      <div className="font-semibold text-stone-500 flex items-center gap-1">
                        <ShieldCheck size={11} className="text-emerald-600" />
                        <span>{t('mercy.webhookUrlLabel')}</span>
                      </div>
                      <div className="font-mono text-ink-900 dark:text-ink-50 truncate">{data.webhook_url}</div>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        navigator.clipboard
                          ?.writeText(data.webhook_url)
                          .then(() => toast.success(t('agent.copied')))
                          .catch(() => {});
                      }}
                      className="btn-secondary text-[11px] !py-1 !px-2.5 rounded-lg shrink-0"
                    >
                      <Copy size={11} />
                      <span>{t('agent.copy')}</span>
                    </button>
                  </div>
                )}

                <div className="flex justify-end">
                  <button
                    type="submit"
                    disabled={savingConfig || (!apiKeyInput.trim() && !webhookSecretInput.trim())}
                    className="btn-primary text-xs !py-2 !px-4"
                  >
                    {savingConfig && <Loader2 size={13} className="animate-spin" />}
                    <span>{t('mercy.saveAndVerify')}</span>
                  </button>
                </div>
              </form>
            )}
          </>
        )}
      </div>
    </div>
  );
}
