// Talks to the /api functions and downloads files (directly when the site allows it,
// otherwise through /api/fetch, in 3.5 MB pieces for big files).

export class AuthError extends Error {}

let KEY = '';
try { KEY = localStorage.getItem('sc-access-key') || ''; } catch { /* storage blocked */ }
export function setKey(k) { KEY = k; try { localStorage.setItem('sc-access-key', k); } catch { /* ignore */ } }

const MAX_FILE = 300 * 1024 * 1024;
const CHUNK = 3_500_000;

export async function api(name, params, signal) {
  const r = await fetch(`/api/${name}?${new URLSearchParams(params)}`, { headers: KEY ? { 'x-access-key': KEY } : {}, signal });
  if (r.status === 401) throw new AuthError('Access key required');
  return r;
}

async function readError(r) {
  try { const j = await r.json(); return j; } catch { return { error: `HTTP ${r.status}` }; }
}

export async function renderPage(url, mode, signal) {
  const r = await api('render', { url, mode }, signal);
  if (!r.ok) throw new Error((await readError(r)).error || `Render failed (HTTP ${r.status})`);
  return r.json();
}

// Returns { bytes: Uint8Array, type, finalUrl }
export async function fetchAsset(url, { direct = true, accept, signal } = {}) {
  if (direct) {
    try {
      const r = await fetch(url, { mode: 'cors', credentials: 'omit', redirect: 'follow', signal: signal || AbortSignal.timeout(20000) });
      if (r.ok) return { bytes: new Uint8Array(await r.arrayBuffer()), type: r.headers.get('content-type') || '', finalUrl: r.url || url };
    } catch (e) { if (e instanceof AuthError) throw e; /* CORS blocked: use the proxy */ }
  }
  const params = { url };
  if (accept) params.accept = accept;
  const r = await api('fetch', params, signal);
  const meta = { type: r.headers.get('x-content-type') || '', finalUrl: r.headers.get('x-final-url') || url };
  if (r.ok) return { bytes: new Uint8Array(await r.arrayBuffer()), ...meta };
  const j = await readError(r);
  if (r.status === 413 && j.ranges && j.size && j.size <= MAX_FILE) {
    const out = new Uint8Array(j.size);
    for (let start = 0; start < j.size; start += CHUNK) {
      const end = Math.min(j.size, start + CHUNK) - 1;
      const c = await api('fetch', { url, start, end }, signal);
      if (!c.ok) throw new Error((await readError(c)).error || 'Download failed');
      out.set(new Uint8Array(await c.arrayBuffer()), start);
    }
    return { bytes: out, type: j.type || meta.type, finalUrl: meta.finalUrl };
  }
  if (r.status === 413) throw new Error(`File too large (${Math.round((j.size || 0) / 1048576)} MB) and the server doesn't allow partial downloads`);
  throw new Error(j.error || `HTTP ${r.status}`);
}

export function decodeText(bytes, type = '') {
  const cs = (/charset=([\w-]+)/i.exec(type) || [])[1];
  try { return new TextDecoder(cs || 'utf-8').decode(bytes); } catch { return new TextDecoder().decode(bytes); }
}
