import React from 'react';
import { Navigate } from 'react-router-dom';
import { Loader2 } from 'lucide-react';
import { useAuth, type Role } from '../lib/auth';

/** Where each role lands when it has no business on the route it asked for. */
export function homeFor(role: Role | undefined): string {
  return role === 'seller' ? '/pos' : '/admin';
}

export function ProtectedRoute({
  children,
  roles,
}: {
  children: React.ReactNode;
  /** Roles allowed here. Omit to allow any signed-in user. */
  roles?: Role[];
}) {
  const { user, loading } = useAuth();

  if (loading) {
    return (
      <div className="min-h-dvh flex flex-col items-center justify-center gap-3 bg-paper text-ink/40">
        <Loader2 size={22} className="animate-spin" />
        <span className="text-sm">Loading…</span>
      </div>
    );
  }

  if (!user) return <Navigate to="/login" replace />;
  if (roles && !roles.includes(user.role)) return <Navigate to={homeFor(user.role)} replace />;

  return <>{children}</>;
}
