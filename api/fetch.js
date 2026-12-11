// GET /api/fetch?url=...[&start=&end=]
// Downloads one file for the browser (websites usually block direct cross-site downloads).
// Files over the 4.5 MB Vercel limit are fetched in byte ranges (start/end).
import { UA, send, query, checkKey, safeUrl } from '../lib/guard.js';

export const config = { maxDuration: 60 };

const LIMIT = 4_000_000;

export default async function handler(req, res) {
  if (!checkKey(req, res)) return;
  const q = query(req);
  try {
    let url = (await safeUrl(q.get('url'))).href;
    const start = q.get('start'), end = q.get('end');
    const headers = { 'user-agent': UA, accept: q.get('accept') || '*/*', 'accept-language': 'en-US,en;q=0.9' };
    if (start !== null) headers.range = `bytes=${Number(start)}-${Number(end)}`;

    let r;
    for (let hop = 0; hop < 6; hop++) { // follow redirects, re-checking every hop
      r = await fetch(url, { headers, redirect: 'manual', signal: AbortSignal.timeout(30000) });
      const loc = r.headers.get('location');
      if (r.status >= 300 && r.status < 400 && loc) { url = (await safeUrl(new URL(loc, url).href)).href; continue; }
      break;
    }
    const type = r.headers.get('content-type') || '';
    const info = {
      'access-control-expose-headers': 'x-final-url, x-content-type, x-total-size',
      'x-final-url': url, 'x-content-type': type,
    };
    if (!r.ok) {
      r.body?.cancel();
      return send(res, 502, { error: `HTTP ${r.status}` }, info);
    }
    const length = Number(r.headers.get('content-length') || 0);
    const ranges = r.headers.get('accept-ranges') === 'bytes';
    if (start === null && length > LIMIT) {
      r.body?.cancel();
      return send(res, 413, { error: 'too large', size: length, ranges, type }, info);
    }
    const chunks = [];
    let total = 0;
    for await (const c of r.body) {
      total += c.length;
      if (total > LIMIT + 200_000) return send(res, 413, { error: 'too large', size: length || null, ranges, type }, info);
      chunks.push(c);
    }
    const range = r.headers.get('content-range');
    if (range) info['x-total-size'] = range.split('/')[1];
    // Served as a download, never rendered, so fetched pages can't run on this site's domain.
    send(res, 200, Buffer.concat(chunks), {
      ...info,
      'content-type': 'application/octet-stream',
      'content-disposition': 'attachment',
      'content-security-policy': "sandbox; default-src 'none'",
      'x-content-type-options': 'nosniff',
      'cache-control': 'no-store',
    });
  } catch (e) {
    send(res, e.status || 502, { error: String(e.message || e) });
  }
}
