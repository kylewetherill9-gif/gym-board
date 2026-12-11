// The Dec 10 lockout: @netlify/blobs 8.x ignored create-only writes, so PIN
// setup crashed after saving and any later "setup" could overwrite the PIN.
// These run with a store that behaves like that old library
// (GB_LOCAL_STORE_PLAIN=1), plus the GB_PIN_RESET recovery path.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.GB_LOCAL_STORE = mkdtempSync(join(tmpdir(), 'gb-reset-'));
const { default: auth } = await import('../netlify/functions/auth.mjs');
const { default: state } = await import('../netlify/functions/state.mjs');

const call = async (fn, method, body, token) => {
  const headers = { 'content-type': 'application/json' };
  if (token) headers.authorization = `Bearer ${token}`;
  const r = await fn(new Request('http://x/api', { method, headers, body: body ? JSON.stringify(body) : undefined }));
  return { status: r.status, body: await r.json() };
};

test('old-style store: setup returns a token instead of crashing', async () => {
  process.env.GB_LOCAL_STORE_PLAIN = '1';
  const r = await call(auth, 'POST', { mode: 'setup', pin: '7538' });
  assert.equal(r.status, 200);
  assert.match(r.body.token, /^[a-f0-9]{64}$/);
});

test('old-style store: a second setup cannot overwrite the PIN', async () => {
  const r = await call(auth, 'POST', { mode: 'setup', pin: '0000' });
  assert.equal(r.status, 409);
  assert.equal((await call(auth, 'POST', { mode: 'login', pin: '0000' })).status, 401);
  assert.equal((await call(auth, 'POST', { mode: 'login', pin: '7538' })).status, 200);
  delete process.env.GB_LOCAL_STORE_PLAIN;
});

test('GB_PIN_RESET clears the PIN and old tokens once', async () => {
  const old = (await call(auth, 'POST', { mode: 'login', pin: '7538' })).body.token;
  assert.equal((await call(state, 'GET', null, old)).status, 200);

  process.env.GB_PIN_RESET = 'dec10';
  assert.equal((await call(state, 'GET', null, old)).status, 401, 'old token stops working');
  assert.deepEqual((await call(auth, 'GET')).body, { pinSet: false });

  const fresh = await call(auth, 'POST', { mode: 'setup', pin: '4826' });
  assert.equal(fresh.status, 200);
  // Same reset value stays set: it must not wipe the new PIN again.
  assert.deepEqual((await call(auth, 'GET')).body, { pinSet: true });
  assert.equal((await call(state, 'GET', null, fresh.body.token)).status, 200);
  assert.equal((await call(auth, 'POST', { mode: 'setup', pin: '1111' })).status, 409);
});

test('workout data survives a PIN reset', async () => {
  const t = (await call(auth, 'POST', { mode: 'login', pin: '4826' })).body.token;
  assert.ok(t, 'still logged in under the same reset value');
  const cur = await call(state, 'GET', null, t);
  await call(state, 'PUT', { rev: cur.body.rev, state: { sets: { s1: { id: 's1', reps: 10 } } } }, t);
  process.env.GB_PIN_RESET = 'second-reset';
  assert.deepEqual((await call(auth, 'GET')).body, { pinSet: false });
  const t2 = (await call(auth, 'POST', { mode: 'setup', pin: '9999' })).body.token;
  const after = await call(state, 'GET', null, t2);
  assert.deepEqual(after.body.state.sets.s1, { id: 's1', reps: 10 });
  delete process.env.GB_PIN_RESET;
});

test('the reset value in code clears a PIN saved by the old build', async () => {
  // A PIN saved before this fix has no resetNonce, like the live one on Dec 10.
  const { openStore } = await import('../src/store.mjs');
  const store = await openStore();
  const a = JSON.parse(await store.get('auth'));
  delete a.resetNonce;
  await store.setJSON('auth', a);
  assert.deepEqual((await call(auth, 'GET')).body, { pinSet: false });
  const r = await call(auth, 'POST', { mode: 'setup', pin: '7538' });
  assert.equal(r.status, 200);
  assert.deepEqual((await call(auth, 'GET')).body, { pinSet: true }, 'and it resets only once');
  assert.equal((await call(auth, 'POST', { mode: 'login', pin: '7538' })).status, 200);
});
