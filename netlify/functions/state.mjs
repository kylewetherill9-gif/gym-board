// GET /api/state -> { rev, state, updatedAt }
// PUT /api/state { rev, state } -> { rev, updatedAt }   409 + newer doc if rev is stale
//
// Same sync rule as Kitchen Board: every save names the revision it was based
// on, and a stale save gets the newer board back instead of overwriting it.
// The phone then merges its unsent sets into that board and saves again.
// Every request needs the token that a correct PIN earned.

import { openStore, json } from '../../src/store.mjs';
import { isAuthorized } from '../../src/auth-lib.mjs';

const KEY = 'current';
const MAX_BYTES = 2_000_000;

export default async function handler(req) {
  const store = await openStore();
  if (!(await isAuthorized(req, store))) return json({ error: 'PIN needed' }, 401);

  if (req.method === 'GET') {
    const doc = await store.get(KEY, { type: 'json' });
    return json(doc || { rev: 0, state: null, updatedAt: null });
  }

  if (req.method === 'PUT') {
    let body;
    try {
      body = await req.json();
    } catch {
      return json({ error: 'invalid JSON' }, 400);
    }
    if (!body || typeof body.state !== 'object' || body.state === null) {
      return json({ error: 'state required' }, 400);
    }
    if (JSON.stringify(body.state).length > MAX_BYTES) return json({ error: 'state too large' }, 413);

    const current = await store.get(KEY, { type: 'json' });
    const currentRev = current?.rev ?? 0;
    if (Number(body.rev ?? 0) !== currentRev) {
      return json({ ...current, conflict: true }, 409);
    }

    const doc = { rev: currentRev + 1, state: body.state, updatedAt: new Date().toISOString() };
    await store.setJSON(KEY, doc);
    // One snapshot per day, so a bad save can never wipe the training history.
    await store.setJSON(`history/${doc.updatedAt.slice(0, 10)}`, doc);
    return json({ rev: doc.rev, updatedAt: doc.updatedAt });
  }

  return json({ error: 'method not allowed' }, 405);
}

export const config = { path: '/api/state' };
