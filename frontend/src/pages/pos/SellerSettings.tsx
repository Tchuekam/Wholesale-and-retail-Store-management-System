import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { User, KeyRound, Loader2, Save, Image as ImageIcon, CheckCircle2, Lock, LogOut, type LucideIcon } from 'lucide-react';
import { api, setToken, shouldFallBackOffline } from '../../lib/api';
import { readSession, writeSession } from '../../lib/session';
import { rememberCredential } from '../../lib/offlineAuth';
import { saveOfflineProductImage } from '../../lib/offlineData';
import { useAuth } from '../../lib/auth';
import { useToast } from '../../components/ui/Toast';
import { useConfirm } from '../../components/ui/ConfirmDialog';
import { LanguageCard } from '../../components/LanguageCard';
import { ImageUploader } from '../../components/ImageUploader';
import { useLiveQuery } from 'dexie-react-hooks';
import { db, type Product } from '../../db/dexie';
import { ProductImage } from '../../components/ui/ProductImage';
import { ShowMoreFooter, useIncrementalList } from '../../components/ui/IncrementalList';
import { formatMoney } from '../../lib/format';
import { useT } from '../../lib/i18n';
import { roleLabelKey, visibleEmail } from '../../lib/people';

export default function SellerSettings() {
  const { user, store, logout, refreshStore } = useAuth();
  const toast = useToast();
  const confirm = useConfirm();
  const navigate = useNavigate();
  const t = useT();

  const [avatarUrl, setAvatarUrl] = useState<string | null>(user?.avatar_url || null);
  const [savingAvatar, setSavingAvatar] = useState(false);

  // Password state
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [repeatPassword, setRepeatPassword] = useState('');
  const [changingPassword, setChangingPassword] = useState(false);

  // Products with no images
  const allProducts = useLiveQuery(() => db.products.toArray(), []) ?? [];
  const productsWithoutImage = (allProducts || []).filter((p) => p && p.active && !p.image_url);
  // Each row carries an uploader; a fresh catalogue can have thousands of them.
  const photoRows = useIncrementalList(productsWithoutImage, 24, 'photos');
  const [uploadingProductId, setUploadingProductId] = useState<number | null>(null);

  async function handleSaveAvatar(newUrl: string | null) {
    const previousAvatar = avatarUrl;
    setAvatarUrl(newUrl);
    setSavingAvatar(true);
    try {
      await api.post('/auth/avatar', { avatar_url: newUrl }, { timeout: 4000 });
      await refreshStore();
      toast.success(t('sellerSettings.photoSaved'));
    } catch (err: any) {
      if (shouldFallBackOffline(err) && user) {
        const currentSession = readSession();
        if (currentSession) {
          writeSession({ ...currentSession, user: { ...currentSession.user, avatar_url: newUrl } });
        }
        toast.success(t('sellerSettings.photoSaved'));
        return;
      }
      setAvatarUrl(previousAvatar);
      toast.error(err.message || t('sellerSettings.photoFailed'));
    } finally {
      setSavingAvatar(false);
    }
  }

  async function handleChangePassword(e: React.FormEvent) {
    e.preventDefault();
    if (!currentPassword || !newPassword) return;
    if (newPassword.length < 6) {
      toast.error(t('settings.passwordTooShort'));
      return;
    }
    if (newPassword !== repeatPassword) {
      toast.error(t('settings.passwordMismatch'));
      return;
    }

    setChangingPassword(true);
    try {
      const res = await api.post<{ ok?: boolean; token?: string }>('/auth/password', {
        current_password: currentPassword,
        new_password: newPassword,
      });
      if (res?.token) setToken(res.token);
      if (user?.email) {
        try {
          const activeToken = res?.token || localStorage.getItem('auth_token') || '';
          if (activeToken) {
            await rememberCredential(user.email, newPassword, activeToken, { ...user, has_password: true }, false);
          }
        } catch {}
      }
      await refreshStore();
      toast.success(t('settings.passwordChanged'));
      setCurrentPassword('');
      setNewPassword('');
      setRepeatPassword('');
    } catch (err: any) {
      // Never mutate credentials locally offline — doing so would skip current-password
      // verification and create split-brain credentials that diverge from the Store Hub.
      toast.error(err.message || t('sellerSettings.passwordFailed'));
    } finally {
      setChangingPassword(false);
    }
  }

  async function handleAddProductImage(product: Product, dataUrl: string | null) {
    if (!dataUrl) return;
    setUploadingProductId(product.id);
    try {
      if (product.id < 0) {
        await saveOfflineProductImage(product.id, dataUrl);
      } else {
        try {
          // Persist to server first so a 403/400 failure never leaves Dexie out of sync
          await api.patch(`/products/${product.id}/image`, { image_url: dataUrl }, { timeout: 5000 });
          await db.products.update(product.id, { image_url: dataUrl });
        } catch (err) {
          if (!shouldFallBackOffline(err)) throw err;
          await saveOfflineProductImage(product.id, dataUrl);
        }
      }
      toast.success(t('sellerSettings.productPhotoAdded', { name: product.name }));
    } catch (err: any) {
      toast.error(err.message || t('sellerSettings.productPhotoFailed'));
    } finally {
      setUploadingProductId(null);
    }
  }

  async function handleLogout() {
    const ok = await confirm({
      title: t('pos.signOutTitle'),
      message: t('pos.sessionDesc'),
      confirmLabel: t('common.signOut'),
      destructive: true,
    });
    if (!ok) return;
    logout();
    // `replace` so the till this cashier just left is not one Back press away.
    navigate('/login', { replace: true });
  }

  return (
    // Normal document flow — POSLayout's <main> owns the scrolling. The bottom
    // padding clears the tab dock so the last card is never half-hidden behind it.
    <div className="p-4 sm:p-6 max-w-4xl mx-auto space-y-5 pb-10">
      <div>
        <h1 className="page-title">{t('sellerSettings.title')}</h1>
        <p className="meta-label mt-1">
          {store?.name ? `${store.name} · ` : ''}
          {user?.name} · {t(roleLabelKey(user?.role))}
        </p>
      </div>

      <section className="card p-4 sm:p-5 space-y-4">
        <SectionHeader icon={User} title={t('sellerSettings.profileTitle')} subtitle={t('sellerSettings.profileDesc')} />

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 items-start">
          <ImageUploader
            value={avatarUrl}
            onChange={handleSaveAvatar}
            label={t('sellerSettings.photoLabel')}
            maxDimension={400}
            disabled={savingAvatar}
          />

          <dl className="inset-well space-y-3 text-xs">
            <div>
              <dt className="meta-label">{t('sellerSettings.name')}</dt>
              <dd className="font-semibold text-ink-900 dark:text-ink-50 text-sm mt-0.5">{user?.name}</dd>
            </div>
            {visibleEmail(user?.email) && (
              <div>
                <dt className="meta-label">{t('sellerSettings.email')}</dt>
                <dd className="font-medium text-stone-700 dark:text-stone-300 mt-0.5 break-all">{visibleEmail(user?.email)}</dd>
              </div>
            )}
            <div>
              <dt className="meta-label">{t('sellerSettings.maxDiscount')}</dt>
              <dd className="mt-1">
                <span className="badge-neutral tabular-nums">
                  {t('sellerSettings.upTo', { percent: user?.max_discount_percent ?? 0 })}
                </span>
              </dd>
            </div>
          </dl>
        </div>
      </section>

      <LanguageCard />

      {/* Sellers may add a photo where a product has none; only managers can
          change or remove one. */}
      <section className="card p-4 sm:p-5 space-y-4">
        <SectionHeader
          icon={ImageIcon}
          title={t('sellerSettings.photosTitle', { count: productsWithoutImage.length })}
          subtitle={t('sellerSettings.photosDesc')}
        />

        <p className="text-xs text-stone-600 dark:text-stone-300 inset-well !py-2.5 flex items-start gap-2">
          <Lock size={14} className="text-stone-400 shrink-0 mt-px" />
          {t('sellerSettings.photosRule')}
        </p>

        {productsWithoutImage.length === 0 ? (
          <div className="p-6 text-center text-xs text-stone-500 rounded-2xl border border-dashed border-stone-200 dark:border-stone-800">
            <CheckCircle2 size={24} className="mx-auto mb-2 text-stone-300" />
            {t('sellerSettings.photosNone')}
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 max-h-96 overflow-y-auto pr-1">
            {photoRows.visible.map((p) => (
              <div
                key={p.id}
                className="p-3 rounded-2xl border border-stone-200/80 dark:border-stone-800 bg-white dark:bg-stone-900 flex flex-col justify-between space-y-2"
              >
                <div className="flex items-center gap-2.5">
                  <ProductImage name={p.name} src={p.image_url} className="w-10 h-10 text-xs shrink-0" />
                  <div className="min-w-0">
                    <h4 className="font-semibold text-xs text-ink-900 dark:text-ink-50 truncate">{p.name}</h4>
                    <p className="text-[11px] text-stone-500 tabular-nums">{formatMoney(p.price)}</p>
                  </div>
                </div>

                <ImageUploader
                  value={p.image_url}
                  onChange={(url) => handleAddProductImage(p, url)}
                  label=""
                  cannotModifyExisting={true}
                  disabled={uploadingProductId === p.id}
                />
              </div>
            ))}
            {photoRows.hasMore && (
              <div className="col-span-full">
                <ShowMoreFooter
                  shown={photoRows.visible.length}
                  total={photoRows.total}
                  onShowMore={photoRows.showMore}
                  endRef={photoRows.endRef}
                />
              </div>
            )}
          </div>
        )}
      </section>

      {/* Password Change Form */}
      <form onSubmit={handleChangePassword} className="card p-4 sm:p-5 space-y-4">
        <SectionHeader icon={KeyRound} title={t('sellerSettings.passwordTitle')} subtitle={t('sellerSettings.passwordDesc')} />

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div>
            <label className="label" htmlFor="seller-current-password">{t('settings.currentPassword')}</label>
            <input
              id="seller-current-password"
              type="password"
              autoComplete="current-password"
              className="input"
              value={currentPassword}
              onChange={(e) => setCurrentPassword(e.target.value)}
            />
          </div>
          <div>
            <label className="label" htmlFor="seller-new-password">{t('sellerSettings.newPassword')}</label>
            <input
              id="seller-new-password"
              type="password"
              autoComplete="new-password"
              className="input"
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
            />
          </div>
          <div>
            <label className="label" htmlFor="seller-repeat-password">{t('settings.repeatPassword')}</label>
            <input
              id="seller-repeat-password"
              type="password"
              autoComplete="new-password"
              className="input"
              value={repeatPassword}
              onChange={(e) => setRepeatPassword(e.target.value)}
            />
          </div>
        </div>

        <div className="flex justify-end pt-1">
          <button
            type="submit"
            disabled={changingPassword || !currentPassword || !newPassword}
            className="btn-primary w-full sm:w-auto"
          >
            {changingPassword ? <Loader2 size={16} className="animate-spin" /> : <Save size={16} />}
            {changingPassword ? t('common.saving') : t('settings.changePassword')}
          </button>
        </div>
      </form>

      {/* Session — the last card on the page, and the reason the page has to scroll. */}
      <div className="card p-4 sm:p-5 space-y-4" data-testid="seller-session-card">
        <SectionHeader icon={LogOut} title={t('pos.sessionTitle')} subtitle={t('pos.signedInAs', { name: user?.name || '—' })} />

        <p className="text-xs text-stone-600 dark:text-stone-300 leading-relaxed">{t('pos.sessionDesc')}</p>

        <button
          type="button"
          onClick={handleLogout}
          className="btn-danger w-full sm:w-auto"
          data-testid="seller-logout"
        >
          <LogOut size={16} />
          <span>{t('common.signOut')}</span>
        </button>
      </div>
    </div>
  );
}

function SectionHeader({ icon: Icon, title, subtitle }: { icon: LucideIcon; title: string; subtitle: string }) {
  return (
    <div className="flex items-center gap-3 border-b pb-3 border-stone-100 dark:border-stone-800">
      <div className="w-9 h-9 rounded-xl bg-stone-100 dark:bg-stone-800 text-stone-600 dark:text-stone-300 flex items-center justify-center shrink-0">
        <Icon size={18} />
      </div>
      <div className="min-w-0">
        <h2 className="font-semibold text-sm text-ink-900 dark:text-ink-50">{title}</h2>
        <p className="text-xs text-stone-500 dark:text-stone-400">{subtitle}</p>
      </div>
    </div>
  );
}
