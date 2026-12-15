import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { User, KeyRound, Loader2, Save, Image as ImageIcon, Check, CheckCircle2, Lock, LogOut, Shield, ShoppingBag } from 'lucide-react';
import { api, setToken } from '../../lib/api';
import { readSession, writeSession } from '../../lib/session';
import { rememberCredential } from '../../lib/offlineAuth';
import { useAuth } from '../../lib/auth';
import { useToast } from '../../components/ui/Toast';
import { useConfirm } from '../../components/ui/ConfirmDialog';
import { LanguageCard } from '../../components/LanguageCard';
import { ImageUploader } from '../../components/ImageUploader';
import { useLiveQuery } from 'dexie-react-hooks';
import { db, type Product } from '../../db/dexie';
import { ProductImage } from '../../components/ui/ProductImage';
import { formatMoney } from '../../lib/format';
import { useT } from '../../lib/i18n';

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
  const [uploadingProductId, setUploadingProductId] = useState<number | null>(null);

  async function handleSaveAvatar(newUrl: string | null) {
    const previousAvatar = avatarUrl;
    setAvatarUrl(newUrl);
    setSavingAvatar(true);
    try {
      await api.post('/auth/avatar', { avatar_url: newUrl });
      await refreshStore();
      toast.success('Photo de profil mise à jour avec succès!');
    } catch (err: any) {
      setAvatarUrl(previousAvatar);
      toast.error(err.message || 'Erreur lors de la mise à jour de la photo.');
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
      const unreachable = err?.name === 'ApiError' && (err?.offline || !err?.status);
      if (unreachable && user?.email) {
        try {
          const token = localStorage.getItem('auth_token') || `offline_jwt_${btoa(JSON.stringify({ id: user.id, role: user.role, email: user.email, offline: true }))}`;
          const updatedUser = { ...user, has_password: true };
          await rememberCredential(user.email, newPassword, token, updatedUser, false);
          const currentSession = readSession();
          if (currentSession) {
            writeSession({ ...currentSession, user: updatedUser });
          }
          toast.success(t('settings.passwordChanged'));
          setCurrentPassword('');
          setNewPassword('');
          setRepeatPassword('');
          return;
        } catch {}
      }
      toast.error(err.message || 'Erreur lors du changement de mot de passe.');
    } finally {
      setChangingPassword(false);
    }
  }

  async function handleAddProductImage(product: Product, dataUrl: string | null) {
    if (!dataUrl) return;
    setUploadingProductId(product.id);
    try {
      // Persist to server first so a 403/400/offline failure never leaves Dexie out of sync
      await api.patch(`/products/${product.id}/image`, { image_url: dataUrl });
      await db.products.update(product.id, { image_url: dataUrl });
      toast.success(`Photo ajoutée pour ${product.name}!`);
    } catch (err: any) {
      toast.error(err.message || 'Erreur lors de l\'ajout de la photo.');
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
      {/* Header */}
      <div className="flex items-center justify-between gap-3">
        <div>
          <h1 className="font-display font-black text-xl sm:text-2xl text-slate-900">
            Paramètres Vendeur & Profil
          </h1>
          <p className="text-xs text-slate-500 mt-0.5">
            {store?.name || 'Supermarché'} · Compte {user?.name} ({user?.role})
          </p>
        </div>
      </div>

      {/* Seller Profile & Avatar Card */}
      <div className="card p-4 sm:p-5 space-y-4">
        <div className="flex items-center gap-3 border-b pb-3 border-slate-100">
          <div className="w-10 h-10 rounded-2xl bg-royal-50 text-royal-600 flex items-center justify-center font-bold">
            <User size={20} />
          </div>
          <div>
            <h2 className="font-bold text-sm text-slate-900">Mon Profil Vendeur</h2>
            <p className="text-xs text-slate-500">Changer ma photo de profil et mes informations</p>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 items-start">
          <ImageUploader
            value={avatarUrl}
            onChange={handleSaveAvatar}
            label="Photo de profil Vendeur"
            maxDimension={400}
          />

          <div className="space-y-3 bg-slate-50 p-4 rounded-2xl border border-slate-200/80 text-xs">
            <div>
              <span className="font-semibold text-slate-500 block">Nom complet:</span>
              <span className="font-bold text-slate-900 text-sm">{user?.name}</span>
            </div>
            <div>
              <span className="font-semibold text-slate-500 block">Adresse E-mail:</span>
              <span className="font-medium text-slate-800">{user?.email}</span>
            </div>
            <div>
              <span className="font-semibold text-slate-500 block">Autorisation de Remise Max:</span>
              <span className="font-bold text-royal-700 bg-royal-50 px-2 py-0.5 rounded-lg border border-royal-200">
                Jusqu'à {user?.max_discount_percent ?? 0}%
              </span>
            </div>
          </div>
        </div>
      </div>

      {/* Language Preferences Card */}
      <LanguageCard />

      {/* Missing Product Photos Uploader (Seller Feature) */}
      <div className="card p-4 sm:p-5 space-y-4">
        <div className="flex items-center justify-between border-b pb-3 border-slate-100">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-2xl bg-amber-50 text-amber-600 flex items-center justify-center font-bold">
              <ImageIcon size={20} />
            </div>
            <div>
              <h2 className="font-bold text-sm text-slate-900">
                Ajouter des Photos aux Produits sans Image ({productsWithoutImage.length})
              </h2>
              <p className="text-xs text-slate-500">
                Vous pouvez ajouter une photo aux produits qui n'en possèdent pas encore.
              </p>
            </div>
          </div>
        </div>

        <p className="text-xs text-slate-600 bg-amber-50/80 border border-amber-200 p-3 rounded-xl flex items-center gap-2 font-medium">
          <Lock size={16} className="text-amber-700 shrink-0" />
          Règle d'image: Le vendeur peut ajouter une photo uniquement si le produit n'en a pas. Seul l'administrateur peut modifier ou supprimer une image existante.
        </p>

        {productsWithoutImage.length === 0 ? (
          <div className="p-6 text-center text-xs text-slate-500 font-medium bg-slate-50 rounded-2xl border border-dashed">
            <CheckCircle2 size={28} className="mx-auto mb-2 text-slate-300" />
            Tous les produits actifs possèdent déjà une photo
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 max-h-96 overflow-y-auto pr-1">
            {productsWithoutImage.map((p) => (
              <div
                key={p.id}
                className="p-3 rounded-2xl border border-slate-200 bg-white flex flex-col justify-between space-y-2 shadow-sm"
              >
                <div className="flex items-center gap-2.5">
                  <ProductImage name={p.name} src={p.image_url} className="w-10 h-10 text-xs shrink-0" />
                  <div className="min-w-0">
                    <h4 className="font-bold text-xs text-slate-900 truncate">{p.name}</h4>
                    <p className="text-[11px] text-slate-500">{formatMoney(p.price)}</p>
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
          </div>
        )}
      </div>

      {/* Password Change Form */}
      <form onSubmit={handleChangePassword} className="card p-4 sm:p-5 space-y-4">
        <div className="flex items-center gap-3 border-b pb-3 border-slate-100">
          <div className="w-10 h-10 rounded-2xl bg-indigo-50 text-indigo-600 flex items-center justify-center font-bold">
            <KeyRound size={20} />
          </div>
          <div>
            <h2 className="font-bold text-sm text-slate-900">Changer mon Mot de Passe</h2>
            <p className="text-xs text-slate-500">Mettre à jour le mot de passe de ma caisse</p>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div>
            <label className="label">{t('settings.currentPassword')}</label>
            <input
              type="password"
              className="input"
              value={currentPassword}
              onChange={(e) => setCurrentPassword(e.target.value)}
            />
          </div>
          <div>
            <label className="label">Nouveau mot de passe</label>
            <input
              type="password"
              className="input"
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
            />
          </div>
          <div>
            <label className="label">{t('settings.repeatPassword')}</label>
            <input
              type="password"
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
        <div className="flex items-center gap-3 border-b pb-3 border-slate-100">
          <div className="w-10 h-10 rounded-2xl bg-rose-50 text-rose-600 flex items-center justify-center font-bold">
            <LogOut size={20} />
          </div>
          <div>
            <h2 className="font-bold text-sm text-slate-900">{t('pos.sessionTitle')}</h2>
            <p className="text-xs text-slate-500">{t('pos.signedInAs', { name: user?.name || '—' })}</p>
          </div>
        </div>

        <p className="text-xs text-slate-600 leading-relaxed">{t('pos.sessionDesc')}</p>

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
