// GET  /api/auth                     -> { pinSet }
// POST /api/auth { mode:"setup", pin } -> { token }   only while no PIN exists
// POST /api/auth { mode:"login", pin } -> { token }   401 wrong PIN, 429 locked

import { openStore, json } from '../../src/store.mjs';
import { AUTH_KEY, MAX_FAILS, LOCK_MS, validPin, newAuth, pinMatches, issueToken, loadAuth, stampReset } from '../../src/auth-lib.mjs';

const PIN_TAKEN = { error: 'A PIN is already set. Enter it instead.', pinSet: true };

export default async function handler(req) {
  const store = await openStore();

  if (req.method === 'GET') {
    return json({ pinSet: !!(await loadAuth(store)) });
  }

  if (req.method !== 'POST') return json({ error: 'method not allowed' }, 405);

  let body;
  try {
    body = await req.json();
  } catch {
    return json({ error: 'invalid JSON' }, 400);
  }
  const pin = body?.pin;
  if (!validPin(pin)) return json({ error: 'PIN must be 4 digits' }, 400);

  if (body.mode === 'setup') {
    // Two locks on "first phone sets the PIN, nobody overwrites it": check
    // first, then a create-only write that the store itself refuses if
    // another request got there in between.
    if (await loadAuth(store)) return json(PIN_TAKEN, 409);
    const auth = stampReset(newAuth(pin));
    const token = issueToken(auth);
    const res = await store.setJSON(AUTH_KEY, auth, { onlyIfNew: true });
    if (res && res.modified === false) return json(PIN_TAKEN, 409);
    return json({ token });
  }

  if (body.mode === 'login') {
    const auth = await loadAuth(store);
    if (!auth) return json({ error: 'No PIN yet. Set one first.', pinSet: false }, 404);

    const now = Date.now();
    if (auth.lockedUntil && auth.lockedUntil > now) {
      const mins = Math.ceil((auth.lockedUntil - now) / 60000);
      return json({ error: `Too many wrong PINs. Try again in ${mins} min.`, retryAfterMin: mins }, 429);
    }

    if (!pinMatches(pin, auth)) {
      auth.fails = (auth.fails || 0) + 1;
      let msg = 'Wrong PIN.';
      if (auth.fails >= MAX_FAILS) {
        auth.lockedUntil = now + LOCK_MS;
        auth.fails = 0;
        msg = 'Too many wrong PINs. Locked for 15 min.';
      }
      await store.setJSON(AUTH_KEY, auth);
      return json({ error: msg, triesLeft: auth.lockedUntil > now ? 0 : MAX_FAILS - auth.fails }, 401);
    }

    auth.fails = 0;
    auth.lockedUntil = 0;
    const token = issueToken(auth);
    await store.setJSON(AUTH_KEY, auth);
    return json({ token });
  }

  return json({ error: 'mode must be setup or login' }, 400);
}

export const config = { path: '/api/auth' };
