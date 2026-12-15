import React, { useState } from 'react';
import { KeyRound, Lock, Mail, Radio, Server, ArrowRight, AlertTriangle } from 'lucide-react';
import { ccApi, getDefaultHubUrl, saveHubUrl, saveStoredToken } from '../lib/api';
import type { AdminIdentity } from '../types';

export function LoginView({
  onSuccess,
}: {
  onSuccess: (admin: AdminIdentity, hubUrl: string) => void;
}) {
  const [hubUrl, setHubUrl] = useState(getDefaultHubUrl());
  const [mode, setMode] = useState<'password' | 'key'>('password');
  const [email, setEmail] = useState('owner@magida.app');
  const [password, setPassword] = useState('');
  const [accessKey, setAccessKey] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    const cleanHub = saveHubUrl(hubUrl);
    if (!cleanHub || !/^https?:\/\//i.test(cleanHub)) {
      setError('Enter a valid Hub URL starting with http:// or https://');
      return;
    }

    setLoading(true);
    setError(null);
    try {
      const res = await ccApi.login(
        mode === 'key' ? { access_key: accessKey } : { email, password },
        cleanHub
      );
      saveStoredToken(res.token);
      onSuccess(res.admin, cleanHub);
    } catch (err: any) {
      setError(err?.message || 'Unable to sign in');
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="min-h-screen bg-canvas dark:bg-stone-950 flex flex-col items-center justify-center p-4 sm:p-6">
      <div className="w-full max-w-md space-y-6 animate-pop-in">
        {/* Brand Header */}
        <div className="flex flex-col items-center text-center space-y-3">
          <div className="w-14 h-14 rounded-3xl bg-stone-900 dark:bg-stone-100 text-white dark:text-stone-900 flex items-center justify-center shadow-float">
            <Radio size={26} strokeWidth={2.2} />
          </div>
          <div>
            <div className="inline-flex items-center gap-2 mb-1">
              <span className="badge-neutral font-mono text-[10px] uppercase tracking-widest">
                Owner Command Center
              </span>
            </div>
            <h1 className="page-title">MAGIDA Control</h1>
            <p className="text-xs text-stone-400 mt-1">
              Monitor every registered store, Web &amp; Mobile user, and live till in one place.
            </p>
          </div>
        </div>

        {/* Sign-in Card */}
        <form onSubmit={handleSubmit} className="card p-6 sm:p-7 space-y-5">
          {/* Auth Method Pill Switcher */}
          <div className="flex p-1 rounded-full bg-stone-100 dark:bg-stone-950 border border-stone-200/60 dark:border-stone-800">
            <button
              type="button"
              onClick={() => setMode('password')}
              className={`flex-1 py-2 rounded-full text-xs font-semibold transition ${
                mode === 'password'
                  ? 'bg-white dark:bg-stone-800 text-ink-900 dark:text-ink-50 shadow-xs'
                  : 'text-stone-500 hover:text-ink-900 dark:hover:text-ink-100'
              }`}
            >
              Email &amp; Password
            </button>
            <button
              type="button"
              onClick={() => setMode('key')}
              className={`flex-1 py-2 rounded-full text-xs font-semibold transition ${
                mode === 'key'
                  ? 'bg-white dark:bg-stone-800 text-ink-900 dark:text-ink-50 shadow-xs'
                  : 'text-stone-500 hover:text-ink-900 dark:hover:text-ink-100'
              }`}
            >
              Master Access Key
            </button>
          </div>

          {error && (
            <div className="p-3.5 rounded-2xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200/70 dark:border-rose-800/50 text-rose-700 dark:text-rose-300 text-xs font-medium flex items-start gap-2">
              <AlertTriangle size={15} className="shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          )}

          <div className="space-y-4">
            <div>
              <label className="label flex items-center gap-1.5">
                <Server size={12} className="text-stone-400" />
                Hub Server URL
              </label>
              <input
                type="url"
                value={hubUrl}
                onChange={(e) => setHubUrl(e.target.value)}
                placeholder="https://your-hub.up.railway.app"
                className="input font-mono text-xs"
                required
              />
            </div>

            {mode === 'password' ? (
              <>
                <div>
                  <label className="label flex items-center gap-1.5">
                    <Mail size={12} className="text-stone-400" />
                    Platform Owner Email
                  </label>
                  <input
                    type="email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="owner@magida.app"
                    className="input"
                    required
                  />
                </div>

                <div>
                  <label className="label flex items-center gap-1.5">
                    <Lock size={12} className="text-stone-400" />
                    Password
                  </label>
                  <input
                    type="password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="Enter your password"
                    className="input"
                    required
                  />
                </div>
              </>
            ) : (
              <div>
                <label className="label flex items-center gap-1.5">
                  <KeyRound size={12} className="text-stone-400" />
                  Master Access Key
                </label>
                <input
                  type="password"
                  value={accessKey}
                  onChange={(e) => setAccessKey(e.target.value)}
                  placeholder="Paste SUPER_ADMIN_KEY"
                  className="input font-mono"
                  required
                />
              </div>
            )}
          </div>

          <button type="submit" disabled={loading} className="btn-primary w-full py-3">
            <span>{loading ? 'Authenticating...' : 'Open Command Center'}</span>
            <ArrowRight size={15} />
          </button>
        </form>

        <p className="text-center text-[11px] text-stone-400">
          Session token is stored only for this browser tab. Protected by Magida JWT &amp; audit logging.
        </p>
      </div>
    </div>
  );
}
