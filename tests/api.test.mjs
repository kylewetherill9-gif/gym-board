// API tests against a throwaway folder store: PIN setup, lockout, auth on
// /api/state, and the revision check that protects logged sets.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.GB_LOCAL_STORE = mkdtempSync(join(tmpdir(), 'gb-'));
const { default: auth } = await import('../netlify/functions/auth.mjs');
const { default: state } = await import('../netlify/functions/state.mjs');

const call = async (fn, method, body, token) => {
  const headers = { 'content-type': 'application/json' };
  if (token) headers.authorization = `Bearer ${token}`;
  const r = await fn(new Request('http://x/api', { method, headers, body: body ? JSON.stringify(body) : undefined }));
  return { status: r.status, body: await r.json() };
};

let token;

test('no PIN yet, then setup issues a token', async () => {
  assert.deepEqual((await call(auth, 'GET')).body, { pinSet: false });
  assert.equal((await call(auth, 'POST', { mode: 'setup', pin: '12a4' })).status, 400);
  const r = await call(auth, 'POST', { mode: 'setup', pin: '2468' });
  assert.equal(r.status, 200);
  assert.match(r.body.token, /^[a-f0-9]{64}$/);
  token = r.body.token;
  assert.deepEqual((await call(auth, 'GET')).body, { pinSet: true });
});

test('a second setup cannot overwrite the PIN', async () => {
  const r = await call(auth, 'POST', { mode: 'setup', pin: '0000' });
  assert.equal(r.status, 409);
});

test('state needs a valid token', async () => {
  assert.equal((await call(state, 'GET')).status, 401);
  assert.equal((await call(state, 'GET', null, 'f'.repeat(64))).status, 401);
  const r = await call(state, 'GET', null, token);
  assert.equal(r.status, 200);
  assert.equal(r.body.rev, 0);
});

test('stale revision gets 409 with the newer board', async () => {
  const s1 = { sets: { a: { id: 'a', reps: 10 } } };
  assert.equal((await call(state, 'PUT', { rev: 0, state: s1 }, token)).body.rev, 1);
  const stale = await call(state, 'PUT', { rev: 0, state: { sets: {} } }, token);
  assert.equal(stale.status, 409);
  assert.equal(stale.body.rev, 1);
  assert.deepEqual(stale.body.state, s1);
  assert.equal((await call(state, 'PUT', { rev: 1, state: s1 }, token)).body.rev, 2);
});

test('correct PIN on a second phone gets its own token', async () => {
  const r = await call(auth, 'POST', { mode: 'login', pin: '2468' });
  assert.equal(r.status, 200);
  assert.notEqual(r.body.token, token);
  assert.equal((await call(state, 'GET', null, r.body.token)).status, 200);
});

test('five wrong PINs lock logins, even with the right PIN', async () => {
  for (let i = 1; i <= 4; i++) {
    const r = await call(auth, 'POST', { mode: 'login', pin: '1111' });
    assert.equal(r.status, 401);
    assert.equal(r.body.triesLeft, 5 - i);
  }
  const fifth = await call(auth, 'POST', { mode: 'login', pin: '1111' });
  assert.equal(fifth.status, 401);
  assert.equal(fifth.body.triesLeft, 0);
  const locked = await call(auth, 'POST', { mode: 'login', pin: '2468' });
  assert.equal(locked.status, 429);
  // Tokens already issued keep working during a lockout.
  assert.equal((await call(state, 'GET', null, token)).status, 200);
});
