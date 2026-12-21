import type { TranslationKey } from './i18n';

/** Translation key for a staff role, as shown next to a person's name. */
export function roleLabelKey(role: string | null | undefined): TranslationKey {
  if (role === 'admin') return 'staff.roleOwner';
  if (role === 'manager') return 'staff.roleManager';
  return 'staff.roleSeller';
}

/**
 * Staff added without an email get a generated `…@store.local` address so each
 * account stays unique. Nobody can write to it, so it is never shown as theirs.
 */
export function visibleEmail(email: string | null | undefined): string | null {
  const value = email?.trim();
  if (!value || /@store\.local$/i.test(value)) return null;
  return value;
}
