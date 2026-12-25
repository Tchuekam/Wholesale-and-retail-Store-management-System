/**
 * MAGIDA Server-Side Authenticated Secret Encryption (AES-256-GCM + HKDF-SHA256)
 *
 * Encrypts sensitive third-party credentials (BYOK AI provider API keys,
 * payment gateway API keys, webhook secrets, sensitive confirmation args)
 * at rest in PostgreSQL so database dumps, read-only SQL exposure, or
 * backups never reveal raw secrets.
 *
 * Key Derivation:
 *   - Uses `AI_CREDENTIALS_ENCRYPTION_KEY` or `CREDENTIALS_ENCRYPTION_KEY` when
 *     explicitly configured in the environment, falling back to `JWT_SECRET`.
 *   - Derives purpose-isolated 256-bit keys via HKDF-SHA256 (`crypto.hkdfSync`)
 *     so different credential domains never share raw key material.
 *
 * Envelope Format:
 *   `enc:v1:<iv_base64url>:<authTag_base64url>:<ciphertext_base64url>`
 *
 * Security Guarantees:
 *   - Random 96-bit IV per encryption call (never reused).
 *   - Optional AAD (Associated Authenticated Data) binds ciphertext to its
 *     tenant/purpose (`store:<id>:provider:<name>`) so ciphertext copied
 *     between rows or stores fails authentication.
 *   - Never logs or includes raw secret material in thrown errors.
 */

'use strict';

const crypto = require('crypto');
const { JWT_SECRET } = require('../middleware/auth');

const ENVELOPE_PREFIX = 'enc:v1:';
const KEY_SALT = Buffer.from('magida-at-rest-secret-encryption-v1', 'utf8');

function getMasterSecret(purpose = 'ai_credentials') {
  if (purpose === 'ai_credentials' && process.env.AI_CREDENTIALS_ENCRYPTION_KEY?.trim()) {
    return process.env.AI_CREDENTIALS_ENCRYPTION_KEY.trim();
  }
  if (process.env.CREDENTIALS_ENCRYPTION_KEY?.trim()) {
    return process.env.CREDENTIALS_ENCRYPTION_KEY.trim();
  }
  return process.env.JWT_SECRET?.trim() || JWT_SECRET;
}

function deriveKey(purpose = 'ai_credentials') {
  const master = getMasterSecret(purpose);
  return Buffer.from(
    crypto.hkdfSync(
      'sha256',
      Buffer.from(String(master), 'utf8'),
      KEY_SALT,
      Buffer.from(`magida:${purpose}:aes-256-gcm`, 'utf8'),
      32
    )
  );
}

function isEncryptedSecret(value) {
  return typeof value === 'string' && value.startsWith(ENVELOPE_PREFIX);
}

/**
 * Encrypt a plaintext secret using AES-256-GCM.
 */
function encryptSecret(plaintext, { purpose = 'ai_credentials', aad = '' } = {}) {
  const raw = String(plaintext ?? '');
  if (!raw) return null;
  const key = deriveKey(purpose);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  if (aad) {
    cipher.setAAD(Buffer.from(String(aad), 'utf8'));
  }
  const encrypted = Buffer.concat([cipher.update(raw, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${ENVELOPE_PREFIX}${iv.toString('base64url')}:${tag.toString('base64url')}:${encrypted.toString('base64url')}`;
}

/**
 * Decrypt an AES-256-GCM envelope.
 * For safe rolling upgrades of legacy unencrypted DB rows, when `allowLegacyPlaintext`
 * is true (default) and the stored value does NOT have the `enc:v1:` prefix, returns
 * the raw string as-is without crashing existing installations.
 */
function decryptSecret(stored, { purpose = 'ai_credentials', aad = '', allowLegacyPlaintext = true } = {}) {
  if (typeof stored !== 'string' || !stored.trim()) return null;
  const trimmed = stored.trim();
  if (!isEncryptedSecret(trimmed)) {
    return allowLegacyPlaintext ? trimmed : null;
  }
  const parts = trimmed.slice(ENVELOPE_PREFIX.length).split(':');
  if (parts.length !== 3) {
    throw new Error('Stored credential envelope is malformed');
  }
  const [ivB64, tagB64, dataB64] = parts;
  const iv = Buffer.from(ivB64, 'base64url');
  const tag = Buffer.from(tagB64, 'base64url');
  const ciphertext = Buffer.from(dataB64, 'base64url');
  if (iv.length !== 12 || tag.length !== 16) {
    throw new Error('Stored credential envelope has invalid parameters');
  }
  const key = deriveKey(purpose);
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  if (aad) {
    decipher.setAAD(Buffer.from(String(aad), 'utf8'));
  }
  decipher.setAuthTag(tag);
  const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  return decrypted.toString('utf8');
}

/**
 * Produce a safe display hint (never exposes full secret).
 */
function maskSecret(raw) {
  const clean = String(raw || '').trim();
  if (!clean) return null;
  if (clean.length <= 10) return '••••••••';
  const prefix = clean.slice(0, Math.min(6, Math.max(3, clean.indexOf('-') > 0 && clean.indexOf('-') <= 7 ? clean.indexOf('-') + 1 : 5)));
  return `${prefix}••••${clean.slice(-4)}`;
}

/**
 * Deterministic non-reversible fingerprint (for cooldown keying without exposing raw key).
 */
function fingerprintSecret(raw) {
  return crypto.createHash('sha256').update(String(raw || ''), 'utf8').digest('hex').slice(0, 16);
}

/**
 * Scrub accidental API key substrings from error or log messages before surfacing.
 */
function redactSecretsFromText(text) {
  return String(text || '')
    .replace(/\b(sk-(?:proj-|ant-|or-v1-)?[A-Za-z0-9_\-]{12,})/g, '[REDACTED_KEY]')
    .replace(/\b(AIza[0-9A-Za-z_\-]{16,})/g, '[REDACTED_KEY]')
    .replace(/\b(gsk_[A-Za-z0-9_\-]{16,})/g, '[REDACTED_KEY]')
    .replace(/\b(csk-[A-Za-z0-9_\-]{16,})/g, '[REDACTED_KEY]')
    .replace(/\b(gh[pousr]_[A-Za-z0-9_\-]{16,})/g, '[REDACTED_KEY]')
    .replace(/\b(mp_(?:live|sandbox)_[A-Za-z0-9_\-]{12,})/g, '[REDACTED_KEY]')
    .replace(/\b(whsec_[A-Za-z0-9_\-]{12,})/g, '[REDACTED_SECRET]');
}

module.exports = {
  ENVELOPE_PREFIX,
  isEncryptedSecret,
  encryptSecret,
  decryptSecret,
  maskSecret,
  fingerprintSecret,
  redactSecretsFromText,
};
