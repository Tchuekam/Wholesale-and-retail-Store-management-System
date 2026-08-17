import React, { useEffect, useState } from 'react';
import { useNavigate, Navigate } from 'react-router-dom';
import {
  Store,
  Loader2,
  Lock,
  User,
  Smartphone,
  QrCode,
  Sparkles,
  ArrowRight,
  ShieldCheck,
  AlertCircle,
  Eye,
  EyeOff,
  Server,
  RefreshCw,
} from 'lucide-react';
import { useAuth, ApiError } from '../lib/auth';
import { useT } from '../lib/i18n';
import { api } from '../lib/api';
import { getCachedStaffList, cacheStaffList, type OfflineUser } from '../lib/offlineAuth';
import { getPairedStore, PairedStoreInfo } from '../lib/devicePairing';
import { discoverLocalHubs, DiscoveredHub } from '../lib/discovery';
import { setServerUrl, getSavedServerUrl, normalizeServerUrl, testServerUrl } from '../lib/serverUrl';
import { PinPad } from '../components/PinPad';
import { QRScannerModal } from '../components/QRScannerModal';
import { LanguageToggle } from '../components/LanguageCard';
import { CanvasField } from '../components/ui/Surface';

export default function Login() {
  const { user, login, loginWithPin, setupRequired, store } = useAuth();
  const t = useT();
  const navigate = useNavigate();

  // Mode: 'staff_select' | 'pin_entry' | 'password'
  const [mode, setMode] = useState<'staff_select' | 'pin_entry' | 'password'>('staff_select');
  const [selectedStaff, setSelectedStaff] = useState<OfflineUser | null>(null);

  // Staff list
  const [staff, setStaff] = useState<OfflineUser[]>(() => getCachedStaffList());
  const [loadingStaff, setLoadingStaff] = useState(false);

  // Password fields
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);

  // State
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [scannerOpen, setScannerOpen] = useState(false);
  const [discoveredHub, setDiscoveredHub] = useState<DiscoveredHub | null>(null);
  const [isDiscovering, setIsDiscovering] = useState(false);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [manualServerUrl, setManualServerUrl] = useState(() => getSavedServerUrl() || '');
  const [manualState, setManualState] = useState<'idle' | 'testing' | 'ok' | 'fail'>('idle');

  // 1. Check for local LAN hub discovery
  const runDiscovery = async () => {
    setIsDiscovering(true);
    try {
      const hubs = await discoverLocalHubs();
      if (hubs.length > 0) {
        setDiscoveredHub(hubs[0]);
        setServerUrl(hubs[0].url);
        fetchStaff();
      }
    } catch {}
    setIsDiscovering(false);
  };

  // 2. Fetch staff list from hub or local cache
  const fetchStaff = async () => {
    setLoadingStaff(true);
    try {
      const res = await api.get<{ staff: OfflineUser[] }>('/devices/staff-list', { timeout: 3000 });
      if (res?.staff?.length) {
        setStaff(res.staff);
        await cacheStaffList(res.staff);
      }
    } catch {
      // Offline fallback: load from device cache
      const cached = getCachedStaffList();
      if (cached.length) setStaff(cached);
    } finally {
      setLoadingStaff(false);
    }
  };

  useEffect(() => {
    runDiscovery();
    fetchStaff();
  }, []);

  // If already logged in, redirect (MUST be after all hooks)
  if (user) return <Navigate to={user.role === 'seller' ? '/pos' : '/admin'} replace />;

  // Handle PIN submission
  const handlePinSubmit = async (pin: string) => {
    if (!selectedStaff) return;
    setError(null);
    setLoading(true);
    try {
      await loginWithPin(selectedStaff.id, pin);
      navigate('/', { replace: true });
    } catch (err: any) {
      setError(err instanceof ApiError ? err.message : 'Incorrect PIN');
    } finally {
      setLoading(false);
    }
  };

  // Handle password submission
  const handlePasswordSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      await login(email, password);
      navigate('/', { replace: true });
    } catch (err: any) {
      setError(err instanceof ApiError ? err.message : t('auth.genericError'));
    } finally {
      setLoading(false);
    }
  };

  const handleManualSave = async () => {
    const base = normalizeServerUrl(manualServerUrl);
    if (!base) {
      setManualState('fail');
      return;
    }
    setManualState('testing');
    const ok = await testServerUrl(base);
    if (!ok) {
      setManualState('fail');
      return;
    }
    setServerUrl(base);
    setManualState('ok');
    fetchStaff();
  };

  return (
    <CanvasField className="flex items-center justify-center min-h-screen px-4 py-8">
      <div className="w-full max-w-md bg-surface-card dark:bg-ink-950 border border-ink-200/80 dark:border-ink-800 rounded-3xl p-6 sm:p-8 shadow-2xl animate-fade-in relative">
        {/* Top Language Toggle */}
        <div className="absolute top-6 right-6">
          <LanguageToggle />
        </div>

        {/* Store Brand Header */}
        <div className="flex flex-col items-center text-center mb-6">
          <div className="w-16 h-16 rounded-3xl bg-gradient-to-br from-royal-500 to-royal-700 shadow-royal-glow flex items-center justify-center mb-3">
            <Store className="text-white" size={28} strokeWidth={2.2} />
          </div>
          <h1 className="font-display font-extrabold text-2xl text-ink-900 dark:text-ink-50">
            {store?.name || discoveredHub?.store_name || 'MAGIDA'}
          </h1>
          <p className="text-xs text-ink-400 mt-0.5">Offline-First Supermarket System</p>
        </div>

        {/* Setup Wizard Banner for fresh installs */}
        {setupRequired && (
          <div className="mb-6 p-4 rounded-2xl bg-royal-50 dark:bg-royal-950/60 border border-royal-200 dark:border-royal-800 text-center animate-scale-in">
            <Sparkles className="mx-auto text-royal-600 dark:text-royal-400 mb-1.5" size={24} />
            <h2 className="text-sm font-bold text-ink-900 dark:text-ink-50">Welcome to Magida!</h2>
            <p className="text-xs text-ink-500 mt-1 mb-3">
              No store is configured yet. Set up your store in 1 minute.
            </p>
            <button
              type="button"
              onClick={() => navigate('/setup')}
              className="btn-primary w-full py-2.5 text-xs font-semibold rounded-xl flex items-center justify-center gap-1.5 shadow-royal-glow"
            >
              Start Setup Wizard <ArrowRight size={14} />
            </button>
          </div>
        )}

        {/* Local Discovery Status Banner */}
        {discoveredHub && (
          <div className="mb-5 px-3 py-1.5 rounded-full bg-emerald-50 dark:bg-emerald-950/50 border border-emerald-200 dark:border-emerald-800/60 flex items-center justify-center gap-2 text-xs font-medium text-emerald-700 dark:text-emerald-300">
            <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse" />
            <span>Store Connected ({discoveredHub.store_name})</span>
          </div>
        )}

        {/* MODE 1: CASHIER / STAFF SELECT */}
        {mode === 'staff_select' && (
          <div className="space-y-4 animate-scale-in">
            <div className="text-center">
              <h2 className="text-sm font-bold text-ink-700 dark:text-ink-200 uppercase tracking-wider">
                Select Your Account
              </h2>
              <p className="text-xs text-ink-400 mt-0.5">Tap your profile to enter your PIN</p>
            </div>

            {loadingStaff && staff.length === 0 ? (
              <div className="py-8 flex flex-col items-center justify-center">
                <Loader2 size={24} className="animate-spin text-royal-600 mb-2" />
                <span className="text-xs text-ink-400">Loading cashiers...</span>
              </div>
            ) : staff.length > 0 ? (
              <div className="grid grid-cols-2 gap-3 max-h-72 overflow-y-auto pr-1">
                {staff.map((member) => (
                  <button
                    key={member.id}
                    type="button"
                    onClick={() => {
                      setSelectedStaff(member);
                      setMode('pin_entry');
                      setError(null);
                    }}
                    className="p-3.5 rounded-2xl bg-surface dark:bg-ink-900 border border-ink-200/80 dark:border-ink-800
                               hover:border-royal-400 dark:hover:border-royal-500 hover:shadow-md active:scale-95 transition-all
                               flex flex-col items-center text-center group"
                  >
                    <div className="w-12 h-12 rounded-full bg-gradient-to-br from-royal-100 to-royal-200 dark:from-royal-950 dark:to-royal-900 text-royal-700 dark:text-royal-300 font-bold text-base flex items-center justify-center mb-2 group-hover:scale-105 transition-transform">
                      {member.name.slice(0, 2).toUpperCase()}
                    </div>
                    <span className="text-xs font-bold text-ink-900 dark:text-ink-50 line-clamp-1">
                      {member.name}
                    </span>
                    <span className="text-[10px] font-medium text-ink-400 capitalize mt-0.5">
                      {member.role}
                    </span>
                  </button>
                ))}
              </div>
            ) : (
              <div className="py-6 text-center text-xs text-ink-400">
                No cashiers found. Please sign in with administrator password.
              </div>
            )}

            {/* Bottom Actions */}
            <div className="pt-3 border-t border-ink-100 dark:border-ink-800/80 flex flex-col gap-2">
              <button
                type="button"
                onClick={() => setMode('password')}
                className="btn-secondary w-full py-2.5 text-xs font-medium rounded-xl flex items-center justify-center gap-1.5"
              >
                <Lock size={13} /> Sign in with Password / Email
              </button>

              <button
                type="button"
                onClick={() => setScannerOpen(true)}
                className="text-xs text-royal-600 dark:text-royal-400 font-semibold py-2 flex items-center justify-center gap-1.5 hover:underline"
              >
                <QrCode size={14} /> Connect to Store (Scan QR / Code)
              </button>
            </div>
          </div>
        )}

        {/* MODE 2: PIN ENTRY */}
        {mode === 'pin_entry' && selectedStaff && (
          <div className="animate-scale-in">
            <PinPad
              title={selectedStaff.name}
              subtitle={`Enter 4-digit PIN (${selectedStaff.role})`}
              onComplete={handlePinSubmit}
              onCancel={() => {
                setMode('staff_select');
                setError(null);
              }}
              loading={loading}
              error={error}
            />
          </div>
        )}

        {/* MODE 3: EMAIL / PASSWORD SIGN IN */}
        {mode === 'password' && (
          <form onSubmit={handlePasswordSubmit} className="space-y-4 animate-scale-in">
            <div>
              <h2 className="text-sm font-bold text-ink-900 dark:text-ink-50 text-center mb-1">
                Administrator Sign In
              </h2>
              <p className="text-xs text-ink-400 text-center mb-3">Enter your store email and password</p>
            </div>

            {error && (
              <div className="p-3 rounded-xl bg-danger/10 text-danger text-xs font-medium flex items-center gap-2 animate-shake">
                <AlertCircle size={15} className="shrink-0" />
                <span>{error}</span>
              </div>
            )}

            <div>
              <label className="block text-xs font-semibold text-ink-700 dark:text-ink-300 mb-1">
                Email or Username
              </label>
              <input
                type="text"
                required
                autoFocus
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="admin@store.com"
                className="input"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-ink-700 dark:text-ink-300 mb-1">
                Password
              </label>
              <div className="relative">
                <input
                  type={showPassword ? 'text' : 'password'}
                  required
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="••••••••"
                  className="input pr-10"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword(!showPassword)}
                  className="absolute right-3 top-1/2 -translate-y-1/2 text-ink-400 hover:text-ink-600"
                >
                  {showPassword ? <EyeOff size={16} /> : <Eye size={16} />}
                </button>
              </div>
            </div>

            <button
              type="submit"
              disabled={loading}
              className="btn-primary w-full py-3.5 rounded-xl text-sm font-semibold flex items-center justify-center gap-2 shadow-royal-glow"
            >
              {loading && <Loader2 size={16} className="animate-spin" />}
              Sign In
            </button>

            <button
              type="button"
              onClick={() => {
                setMode('staff_select');
                setError(null);
              }}
              className="w-full text-xs text-ink-500 font-medium py-2 text-center hover:text-ink-800"
            >
              Back to Cashier Selection
            </button>
          </form>
        )}

        {/* Discreet Diagnostics Link */}
        <div className="text-center mt-5 pt-3 border-t border-ink-100 dark:border-ink-800/80">
          <button
            type="button"
            onClick={() => setShowAdvanced(!showAdvanced)}
            className="text-[11px] font-medium text-ink-400 hover:text-royal-600 flex items-center justify-center gap-1 mx-auto"
          >
            <Server size={12} /> {showAdvanced ? 'Hide Network Settings' : 'Advanced Network Settings'}
          </button>
        </div>

        {/* Advanced Network Diagnostics Panel */}
        {showAdvanced && (
          <div className="mt-3 p-4 rounded-2xl bg-ink-50 dark:bg-ink-900/80 border border-ink-200 dark:border-ink-800 space-y-3 animate-fade-in">
            <div className="flex items-center justify-between text-xs">
              <span className="font-semibold text-ink-600 dark:text-ink-300">Store Hub URL</span>
              <button onClick={runDiscovery} className="text-royal-600 text-[11px] flex items-center gap-1 font-semibold">
                <RefreshCw size={11} className={isDiscovering ? 'animate-spin' : ''} /> Rescan LAN
              </button>
            </div>
            <input
              type="text"
              value={manualServerUrl}
              onChange={(e) => {
                setManualServerUrl(e.target.value);
                setManualState('idle');
              }}
              placeholder="e.g. 192.168.1.50:4000"
              className="input text-xs py-1.5 font-mono"
            />
            <div className="flex gap-2">
              <button
                type="button"
                onClick={handleManualSave}
                disabled={manualState === 'testing'}
                className="btn-secondary text-xs flex-1 py-1.5 rounded-lg"
              >
                {manualState === 'testing' ? 'Testing...' : 'Save & Test'}
              </button>
            </div>
            {manualState === 'ok' && <p className="text-[11px] text-success font-medium">✓ Connection successful</p>}
            {manualState === 'fail' && <p className="text-[11px] text-danger font-medium">✗ Could not reach server</p>}
          </div>
        )}
      </div>

      {/* QR Scanner Modal */}
      <QRScannerModal
        isOpen={scannerOpen}
        onClose={() => setScannerOpen(false)}
        onSuccess={(paired) => {
          fetchStaff();
        }}
      />
    </CanvasField>
  );
}
