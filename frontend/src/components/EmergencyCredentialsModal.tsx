import React, { useState } from 'react';
import { X, KeyRound, ShieldAlert, Copy, Check, Lock, UserCheck } from 'lucide-react';
import { PRESET_STAFF_ACCOUNTS } from '../lib/offlineAuth';

interface Props {
  isOpen: boolean;
  onClose: () => void;
}

export function EmergencyCredentialsModal({ isOpen, onClose }: Props) {
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  if (!isOpen) return null;

  const handleCopy = (text: string, key: string) => {
    navigator.clipboard.writeText(text);
    setCopiedKey(key);
    setTimeout(() => setCopiedKey(null), 2000);
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-stone-900/60 backdrop-blur-xs animate-fade-in">
      <div className="w-full max-w-lg card p-6 space-y-4 max-h-[90vh] flex flex-col relative animate-scale-in">
        {/* Header */}
        <div className="flex items-center justify-between pb-3 border-b border-stone-200/60 dark:border-stone-800">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-2xl bg-amber-500/10 text-amber-600 dark:text-amber-400 flex items-center justify-center">
              <KeyRound size={18} />
            </div>
            <div>
              <h3 className="section-title text-base">Emergency Login Credentials</h3>
              <p className="meta-label">Default Preset Accounts (1 Admin, 2 Managers, 5 Sellers)</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-full text-stone-400 hover:text-stone-700 dark:hover:text-stone-200 transition"
          >
            <X size={18} />
          </button>
        </div>

        {/* Notice */}
        <div className="p-3 rounded-2xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200/60 dark:border-amber-800/40 flex items-start gap-2.5 text-xs text-amber-800 dark:text-amber-300">
          <ShieldAlert size={16} className="shrink-0 mt-0.5" />
          <span>
            Use these pre-configured emergency accounts to sign in if you lose a password or experience network issues.
          </span>
        </div>

        {/* Accounts List */}
        <div className="flex-1 overflow-y-auto space-y-2.5 pr-1 text-xs">
          {PRESET_STAFF_ACCOUNTS.map((acc, idx) => {
            const isCopyPin = copiedKey === `pin-${idx}`;
            const isCopyPass = copiedKey === `pass-${idx}`;

            return (
              <div
                key={idx}
                className="inset-well p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2 rounded-xl"
              >
                <div className="space-y-0.5">
                  <div className="flex items-center gap-2">
                    <span className="font-bold text-ink-900 dark:text-ink-50">{acc.name}</span>
                    <span
                      className={`badge text-[10px] uppercase font-bold px-2 py-0.5 rounded-full ${
                        acc.role === 'admin'
                          ? 'bg-rose-500/10 text-rose-600 dark:text-rose-400 border border-rose-500/20'
                          : acc.role === 'manager'
                          ? 'bg-purple-500/10 text-purple-600 dark:text-purple-400 border border-purple-500/20'
                          : 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border border-emerald-500/20'
                      }`}
                    >
                      {acc.role}
                    </span>
                  </div>
                  <div className="text-[11px] text-stone-500 dark:text-stone-400 font-mono">
                    Email: <span className="text-stone-800 dark:text-stone-200">{acc.email}</span>
                  </div>
                </div>

                <div className="flex items-center gap-3 self-end sm:self-auto font-mono text-[11px]">
                  <div className="flex items-center gap-1 bg-stone-100 dark:bg-stone-800 px-2 py-1 rounded-lg">
                    <span className="text-stone-400">PIN:</span>
                    <span className="font-bold text-stone-900 dark:text-stone-100">{acc.pin}</span>
                    <button
                      type="button"
                      onClick={() => handleCopy(acc.pin, `pin-${idx}`)}
                      className="ml-1 text-stone-400 hover:text-stone-700 dark:hover:text-stone-200"
                      title="Copy PIN"
                    >
                      {isCopyPin ? <Check size={12} className="text-emerald-500" /> : <Copy size={12} />}
                    </button>
                  </div>

                  <div className="flex items-center gap-1 bg-stone-100 dark:bg-stone-800 px-2 py-1 rounded-lg">
                    <span className="text-stone-400">Pass:</span>
                    <span className="font-bold text-stone-900 dark:text-stone-100">{acc.password}</span>
                    <button
                      type="button"
                      onClick={() => handleCopy(acc.password, `pass-${idx}`)}
                      className="ml-1 text-stone-400 hover:text-stone-700 dark:hover:text-stone-200"
                      title="Copy Password"
                    >
                      {isCopyPass ? <Check size={12} className="text-emerald-500" /> : <Copy size={12} />}
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>

        {/* Footer */}
        <div className="pt-3 border-t border-stone-200/60 dark:border-stone-800 flex justify-end">
          <button type="button" onClick={onClose} className="pill-action text-xs !py-2 !px-5">
            Close
          </button>
        </div>
      </div>
    </div>
  );
}
