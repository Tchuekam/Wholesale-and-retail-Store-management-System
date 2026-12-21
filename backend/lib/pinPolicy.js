/**
 * What a PIN may be, for every route that sets one.
 *
 * Managers and admins sign in with their PIN, so a PIN anyone would try first
 * (0000, 1234) is no protection at all. The client checks the same rule
 * (frontend/src/lib/adminPin.ts validatePin) so people see it before they
 * submit; this is the check that counts.
 *
 * Only setting a PIN is checked. A PIN already in use keeps working at sign-in.
 */
const PIN_PATTERN = /^\d{4,8}$/;

/** Why `pin` is not acceptable, or null when it is. */
function pinProblem(pin) {
  const value = String(pin ?? '').trim();
  if (!PIN_PATTERN.test(value)) return 'A PIN must be 4 to 8 digits.';
  if (/^(\d)\1+$/.test(value)) {
    return 'This PIN is too easy to guess. Avoid repeated digits (0000) and runs (1234).';
  }
  const digits = value.split('').map(Number);
  const ascending = digits.every((d, i) => i === 0 || d === digits[i - 1] + 1);
  const descending = digits.every((d, i) => i === 0 || d === digits[i - 1] - 1);
  if (ascending || descending) {
    return 'This PIN is too easy to guess. Avoid repeated digits (0000) and runs (1234).';
  }
  return null;
}

module.exports = { PIN_PATTERN, pinProblem };
