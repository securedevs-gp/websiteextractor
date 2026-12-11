import dns from 'node:dns/promises';
import net from 'node:net';

export const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36';

export class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

export function send(res, status, body, headers = {}) {
  const data = typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body);
  res.statusCode = status;
  if (!headers['content-type']) res.setHeader('content-type', 'application/json; charset=utf-8');
  for (const [k, v] of Object.entries(headers)) res.setHeader(k, v);
  res.end(data);
}

export function query(req) {
  return new URL(req.url, 'http://local').searchParams;
}

// Optional password: set ACCESS_KEY in Vercel so strangers can't use your deployment.
export function checkKey(req, res) {
  const key = process.env.ACCESS_KEY;
  if (!key) return true;
  if (req.headers['x-access-key'] === key) return true;
  send(res, 401, { error: 'Access key required' });
  return false;
}

function isPrivate(ip) {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    return a === 0 || a === 10 || a === 127 || a >= 224 || (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127);
  }
  const x = ip.toLowerCase();
  if (x.startsWith('::ffff:')) return isPrivate(x.slice(7));
  return x === '::' || x === '::1' || x.startsWith('fc') || x.startsWith('fd') || x.startsWith('fe80');
}

// Blocks requests to internal networks (SSRF protection).
export async function safeUrl(raw) {
  let u;
  try { u = new URL(String(raw || '').trim()); } catch { throw new HttpError(400, 'Invalid URL'); }
  if (!/^https?:$/.test(u.protocol)) throw new HttpError(400, 'Only http and https links are supported');
  if (process.env.ALLOW_PRIVATE === '1') return u;
  const host = u.hostname.replace(/^\[|\]$/g, '');
  const addrs = net.isIP(host) ? [{ address: host }] : await dns.lookup(host, { all: true }).catch(() => {
    throw new HttpError(400, `Could not find ${host}`);
  });
  if (addrs.some(a => isPrivate(a.address))) throw new HttpError(400, 'Private network addresses are not allowed');
  return u;
}
