import React from 'react';
import { Navigate, useLocation } from 'react-router-dom';
import { Loader2 } from 'lucide-react';
import { useAuth, type Role } from '../lib/auth';
import { useT } from '../lib/i18n';
import { canAccess, homeForRole } from '../lib/session';

/** Where each role lands when it has no business on the route it asked for. */
export function homeFor(role: Role | undefined): string {
  return homeForRole(role);
}

export function ProtectedRoute({
  children,
  roles,
}: {
  children: React.ReactNode;
  /** Roles allowed here. Omit to allow any signed-in user. */
  roles?: Role[];
}) {
  const { user, loading, entryScreen } = useAuth();
  const t = useT();
  const location = useLocation();

  if (loading) {
    return (
      <div className="min-h-dvh flex flex-col items-center justify-center gap-3 bg-paper text-ink/40">
        <Loader2 size={20} className="animate-spin" />
        <span className="text-sm">{t('common.loading')}</span>
      </div>
    );
  }

  // No session is a hard deny. The previous version read `user?.role || 'admin'`,
  // so a signed-out device satisfied `roles={['admin','manager']}` and rendered
  // the whole hub — which is also why Back after sign-out appeared to restore
  // the session. Absence of a user now sends the device to its entry screen.
  if (!user) return <Navigate to={entryScreen} replace state={{ from: location.pathname }} />;

  if (!canAccess(user, roles)) return <Navigate to={homeFor(user.role)} replace />;

  return <>{children}</>;
}
