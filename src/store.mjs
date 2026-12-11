// One place that opens storage, so tests can swap Netlify Blobs for a local folder.
//
// On Netlify: a site-wide Netlify Blobs store with strong consistency.
// Locally (GB_LOCAL_STORE=/some/dir): JSON files in that folder, same methods.

import { mkdir, readFile, writeFile, rm, rename } from 'node:fs/promises';
import { join } from 'node:path';

export const STORE_NAME = process.env.GB_STORE || 'gym-board';

function localStore(dir) {
  const file = (key) => join(dir, encodeURIComponent(key) + '.json');
  // Write to a temp file, then rename, so a read never sees a half-written file.
  const put = async (key, text) => {
    const tmp = file(key) + '.' + process.pid + '.' + Math.random().toString(36).slice(2) + '.tmp';
    await writeFile(tmp, text);
    await rename(tmp, file(key));
  };
  return {
    async get(key, opts = {}) {
      try {
        const text = await readFile(file(key), 'utf8');
        return opts.type === 'json' ? JSON.parse(text) : text;
      } catch (e) {
        if (e.code === 'ENOENT') return null;
        throw e;
      }
    },
    async setJSON(key, value, opts = {}) {
      await mkdir(dir, { recursive: true });
      // GB_LOCAL_STORE_PLAIN=1 behaves like @netlify/blobs 8.x: no create-only
      // writes and no return value. Tests run both ways, because the Dec 10
      // lockout came from a test store that was kinder than the real one.
      if (process.env.GB_LOCAL_STORE_PLAIN) {
        await put(key, JSON.stringify(value));
        return undefined;
      }
      if (opts.onlyIfNew) {
        try {
          await writeFile(file(key), JSON.stringify(value), { flag: 'wx' });
          return { modified: true };
        } catch (e) {
          if (e.code === 'EEXIST') return { modified: false };
          throw e;
        }
      }
      await put(key, JSON.stringify(value));
      return { modified: true };
    },
    async delete(key) {
      await rm(file(key), { force: true });
    },
  };
}

export async function openStore() {
  if (process.env.GB_LOCAL_STORE) return localStore(process.env.GB_LOCAL_STORE);
  const { getStore } = await import('@netlify/blobs');
  return getStore({ name: STORE_NAME, consistency: 'strong' });
}

export function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
  });
}
