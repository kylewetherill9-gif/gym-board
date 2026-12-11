// PIN lock for a one-person app.
//
// The PIN is never stored: only a salted scrypt hash. A correct PIN earns the
// phone a random token, kept in its localStorage; only the token's SHA-256 is
// stored here. Five wrong PINs in a row lock logins for 15 minutes, which is
// what actually protects a 4-digit PIN.

import { randomBytes, scryptSync, createHash, timingSafeEqual } from 'node:crypto';

export const AUTH_KEY = 'auth';
export const MAX_FAILS = 5;
export const LOCK_MS = 15 * 60 * 1000;
const MAX_TOKENS = 10;

export const validPin = (pin) => typeof pin === 'string' && /^\d{4}$/.test(pin);

export function hashPin(pin, salt) {
  return scryptSync(pin, salt, 32).toString('hex');
}

export function pinMatches(pin, auth) {
  const a = Buffer.from(hashPin(pin, auth.salt), 'hex');
  const b = Buffer.from(auth.pinHash, 'hex');
  return a.length === b.length && timingSafeEqual(a, b);
}

const sha = (s) => createHash('sha256').update(s).digest('hex');

export function newAuth(pin) {
  const salt = randomBytes(16).toString('hex');
  return { pinHash: hashPin(pin, salt), salt, tokens: [], fails: 0, lockedUntil: 0 };
}

// Adds a token to the auth doc and returns the raw token for the phone.
export function issueToken(auth) {
  const token = randomBytes(32).toString('hex');
  auth.tokens = [...(auth.tokens || []), { h: sha(token), at: Date.now() }].slice(-MAX_TOKENS);
  return token;
}

export function bearer(req) {
  const h = req.headers.get('authorization') || '';
  const m = /^Bearer ([a-f0-9]{64})$/.exec(h);
  return m ? m[1] : null;
}

// PIN reset without touching Netlify Blobs by hand: change PIN_RESET below
// (or set the Netlify env var GB_PIN_RESET, which wins) and deploy. The first
// request after that clears the old PIN and every phone's token; the next
// visit sets a new PIN. Workout data is not touched. One value resets once.
// Only someone who can push to the repo or edit the Netlify site can do this.
export const PIN_RESET = '2026-12-10';
const resetValue = () => process.env.GB_PIN_RESET || PIN_RESET;

export async function loadAuth(store) {
  const auth = await store.get(AUTH_KEY, { type: 'json' });
  if (!auth) return null;
  if (resetValue() && auth.resetNonce !== resetValue()) {
    await store.delete(AUTH_KEY);
    return null;
  }
  return auth;
}

export function stampReset(auth) {
  if (resetValue()) auth.resetNonce = resetValue();
  return auth;
}

export async function isAuthorized(req, store) {
  const token = bearer(req);
  if (!token) return false;
  const auth = await loadAuth(store);
  if (!auth) return false;
  const h = sha(token);
  return (auth.tokens || []).some((t) => t.h === h);
}
