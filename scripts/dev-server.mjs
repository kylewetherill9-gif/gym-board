// Local test server: serves public/ and runs the two functions against a
// folder store instead of Netlify Blobs. Not used on Netlify.
//   GB_LOCAL_STORE=.local-store node scripts/dev-server.mjs   (port 8788)

import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';

process.env.GB_LOCAL_STORE = process.env.GB_LOCAL_STORE || '.local-store';
const { default: auth } = await import('../netlify/functions/auth.mjs');
const { default: state } = await import('../netlify/functions/state.mjs');
const ROUTES = { '/api/auth': auth, '/api/state': state };
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };
const PORT = Number(process.env.PORT || 8788);

http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://localhost:${PORT}`);
  const fn = ROUTES[url.pathname];
  if (fn) {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = chunks.length ? Buffer.concat(chunks) : undefined;
    const r = await fn(new Request(url, { method: req.method, headers: req.headers, body: ['GET', 'HEAD'].includes(req.method) ? undefined : body }));
    res.writeHead(r.status, Object.fromEntries(r.headers));
    res.end(Buffer.from(await r.arrayBuffer()));
    return;
  }
  const path = normalize(url.pathname === '/' ? '/index.html' : url.pathname).replace(/^(\.\.[/\\])+/, '');
  try {
    const data = await readFile(join('public', path));
    res.writeHead(200, { 'content-type': TYPES[extname(path)] || 'application/octet-stream' });
    res.end(data);
  } catch {
    res.writeHead(404).end('not found');
  }
}).listen(PORT, () => console.log(`gym-board dev on http://localhost:${PORT}`));
