// Crawls a site in the browser, downloads every page and file, and builds the ZIP.
//
// While crawling, every reference to a file or page is replaced with a token
// (__SC_A12__ for asset 12, __SC_P3__ for link 3). When the ZIP is built, each token
// becomes the right relative path for the file it sits in, so the same HTML/CSS can be
// written to the working clone and to the editable copy.
import { extractKeyframes, extractAnimatedRules, isAnimDecl, detectLibraries, recordedCss } from './animations.js';
import { fetchAsset, renderPage, decodeText, AuthError } from './net.js';

const IMG_EXT = /\.(png|jpe?g|gif|webp|avif|svg|ico|bmp|apng|jxl|tiff?)$/i;
const FONT_EXT = /\.(woff2?|ttf|otf|eot)$/i;
const MEDIA_EXT = /\.(mp4|webm|ogg|ogv|mov|m4v|mp3|wav|m4a|aac|flac)$/i;
const ANIM_EXT = /\.(lottie|riv)$/i;
const NOT_PAGE = /\.(png|jpe?g|gif|webp|avif|svg|ico|bmp|pdf|zip|rar|7z|gz|tar|mp4|webm|mov|m4v|mp3|wav|woff2?|ttf|otf|eot|css|js|mjs|json|xml|txt|csv|xlsx?|docx?|pptx?|dmg|exe|apk|riv|lottie)$/i;
const CT_EXT = {
  'image/jpeg': '.jpg', 'image/png': '.png', 'image/gif': '.gif', 'image/webp': '.webp', 'image/avif': '.avif',
  'image/svg+xml': '.svg', 'image/x-icon': '.ico', 'image/vnd.microsoft.icon': '.ico', 'font/woff': '.woff',
  'font/woff2': '.woff2', 'font/ttf': '.ttf', 'font/otf': '.otf', 'application/font-woff': '.woff',
  'application/font-woff2': '.woff2', 'text/css': '.css', 'application/javascript': '.js', 'text/javascript': '.js',
  'application/json': '.json', 'video/mp4': '.mp4', 'video/webm': '.webm', 'audio/mpeg': '.mp3', 'application/pdf': '.pdf',
  'application/manifest+json': '.webmanifest', 'application/wasm': '.wasm',
};
const IMPORT_RE = /@import\s+(?:url\(\s*)?(['"]?)([^'")\s;]+)\1\s*\)?([^;]*);/gi;
const URL_RE = /url\(\s*(['"]?)(.*?)\1\s*\)/gis;
const TOKEN_RE = /__SC_([AP])(\d+)__/g;

const sleep = ms => new Promise(r => setTimeout(r, ms));
export const fnv = s => {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return (h >>> 0).toString(16).padStart(8, '0');
};
const clean = s => (s.replace(/[^A-Za-z0-9._@~-]+/g, '_').replace(/^\.+/, '_').slice(0, 100)) || '_';
const splitHash = u => { const i = u.indexOf('#'); return i < 0 ? [u, ''] : [u.slice(0, i), u.slice(i)]; };
const abs = (u, base) => { try { return new URL(u.trim(), base).href; } catch { return null; } };
const safeDecode = s => { try { return decodeURIComponent(s); } catch { return s; } };

export function relPath(from, to) {
  const a = from.split('/'); a.pop();
  const b = to.split('/');
  let i = 0;
  while (i < a.length && i < b.length - 1 && a[i] === b[i]) i++;
  return '../'.repeat(a.length - i) + b.slice(i).join('/');
}

export function parseSrcset(value) {
  const out = []; let i = 0; const n = value.length;
  while (i < n) {
    while (i < n && (/\s/.test(value[i]) || value[i] === ',')) i++;
    if (i >= n) break;
    let j = i;
    while (j < n && !/\s/.test(value[j])) j++;
    let url = value.slice(i, j), desc = '';
    if (url.endsWith(',')) { url = url.replace(/,+$/, ''); i = j; } else {
      let k = j;
      while (k < n && value[k] !== ',') k++;
      desc = value.slice(j, k).trim(); i = k + 1;
    }
    if (url) out.push([url, desc]);
  }
  return out;
}

function kindFor(url, type, hint) {
  const p = new URL(url).pathname;
  type = (type || '').split(';')[0].trim().toLowerCase();
  if (hint === 'css' && !type.startsWith('image/')) return 'css';
  if (hint === 'js' && !type.startsWith('image/') && !type.startsWith('text/html')) return 'js';
  if (ANIM_EXT.test(p)) return 'animation';
  if (FONT_EXT.test(p) || type.startsWith('font/') || type.includes('font')) return 'font';
  if (IMG_EXT.test(p) || type.startsWith('image/')) return 'image';
  if (MEDIA_EXT.test(p) || /^(video|audio)\//.test(type)) return 'media';
  if (/\.css$/i.test(p) || type === 'text/css') return 'css';
  if (/\.(m?js|cjs)$/i.test(p) || type.includes('javascript')) return 'js';
  if (/\.json$/i.test(p) || type.includes('json')) return 'json';
  return hint || 'other';
}

function limiter(n) {
  let active = 0; const q = [];
  const next = () => {
    if (active >= n || !q.length) return;
    active++;
    const { fn, res, rej } = q.shift();
    fn().then(res, rej).finally(() => { active--; next(); });
  };
  return fn => new Promise((res, rej) => { q.push({ fn, res, rej }); next(); });
}

const describe = el => el.tagName.toLowerCase() + [...el.classList].slice(0, 3).map(c => '.' + c).join('');

export class Cloner {
  constructor(opts, ui) {
    this.o = { maxPages: 50, render: true, recordAll: false, sitemap: true, ...opts };
    this.ui = { log() {}, progress() {}, page() {}, ...ui };
    this.start = new URL(opts.url);
    this.site = this.start.host.replace(/^www\./, '').toLowerCase();
    this.assets = []; this.byUrl = new Map(); this.usedPaths = new Set();
    this.pages = []; this.pageByKey = new Map(); this.usedPagePaths = new Set();
    this.links = []; this.linkIds = new Map();
    this.queue = []; this.queued = new Set(); this.active = 0; this.started = 0;
    this.cssSources = []; this.hay = []; this.failed = []; this.inlineRules = [];
    this.bytes = 0; this.svgCount = 0; this.stopped = false; this.authError = null;
    this.pending = new Set(); this.dl = limiter(6);
  }

  stop() { this.stopped = true; }

  stats() {
    return {
      pages: this.pages.length, queued: Math.min(this.queue.length, Math.max(0, this.o.maxPages - this.started)),
      assets: this.assets.filter(a => a.status === 'ok').length, downloading: this.pending.size,
      failed: this.failed.length, bytes: this.bytes,
    };
  }

  sameSite(u) { return u.host.replace(/^www\./, '').toLowerCase() === this.site; }
  pageKey(u) {
    const p = u.pathname.replace(/\/index\.html?$/i, '/').replace(/\/+$/, '') || '/';
    return p + u.search;
  }

  // ---------------------------------------------------------------- crawl
  async run() {
    const t0 = Date.now();
    this.enqueue(this.start.href);
    if (this.o.maxPages > 1 && this.o.sitemap) await this.loadSitemap();
    const workers = this.o.render ? 2 : 4;
    await Promise.all(Array.from({ length: workers }, () => this.worker()));
    if (this.authError) throw this.authError;
    this.ui.log('Finishing downloads…');
    while (this.pending.size && !this.authError) await Promise.allSettled([...this.pending]);
    if (this.authError) throw this.authError;
    this.seconds = Math.round((Date.now() - t0) / 1000);
    this.ui.log(`Done: ${this.pages.length} pages, ${this.stats().assets} files in ${this.seconds}s.`);
    return this.summary();
  }

  enqueue(url) {
    let u;
    try { u = new URL(url); } catch { return; }
    if (!/^https?:$/.test(u.protocol) || !this.sameSite(u) || NOT_PAGE.test(u.pathname)) return;
    u.hash = '';
    const key = this.pageKey(u);
    if (this.queued.has(key) || this.queued.size > this.o.maxPages * 4) return;
    this.queued.add(key);
    this.queue.push(u.href);
  }

  async loadSitemap() {
    const todo = [new URL('/sitemap.xml', this.start).href];
    try {
      const r = await fetchAsset(new URL('/robots.txt', this.start).href, { direct: false });
      for (const m of decodeText(r.bytes).matchAll(/^\s*sitemap:\s*(\S+)/gim)) todo.unshift(m[1]);
    } catch { /* no robots.txt */ }
    const seen = new Set();
    let found = 0;
    while (todo.length && seen.size < 8) {
      const sm = todo.shift();
      if (seen.has(sm)) continue;
      seen.add(sm);
      try {
        const xml = decodeText((await fetchAsset(sm, { direct: false })).bytes);
        const locs = [...xml.matchAll(/<loc>\s*(?:<!\[CDATA\[)?\s*([^<\s\]]+)/gi)].map(m => m[1].replace(/&amp;/g, '&'));
        if (/<sitemapindex/i.test(xml)) todo.push(...locs);
        else for (const l of locs) { this.enqueue(l); found++; }
      } catch { /* no sitemap */ }
    }
    if (found) this.ui.log(`Sitemap lists ${found} pages.`);
  }

  async worker() {
    while (!this.stopped) {
      if (this.started >= this.o.maxPages) return;
      const url = this.queue.shift();
      if (!url) { if (this.active === 0) return; await sleep(250); continue; }
      const idx = this.started++;
      this.active++;
      try { await this.clonePage(url, idx); } catch (e) {
        if (e instanceof AuthError) { this.authError = e; this.stopped = true; }
        else { this.failed.push({ url, error: 'Page: ' + e.message }); this.ui.log(`✗ ${url}: ${e.message}`); }
      } finally { this.active--; this.ui.progress(this.stats()); }
    }
  }

  async clonePage(url, idx) {
    let html = null, finalUrl = url, rendered = null;
    if (this.o.render) {
      const mode = idx === 0 || this.o.recordAll ? 'full' : 'quick';
      this.ui.log(`Rendering ${url}${mode === 'full' ? ' (recording scroll and hover effects)' : ''}…`);
      try {
        rendered = await renderPage(url, mode);
        html = rendered.html; finalUrl = rendered.finalUrl || url;
      } catch (e) {
        if (e instanceof AuthError) throw e;
        this.ui.log(`  Browser render failed (${e.message}). Using the plain HTML instead.`);
      }
    }
    if (html == null) {
      if (!this.o.render) this.ui.log(`Fetching ${url}…`);
      const r = await fetchAsset(url, { direct: false, accept: 'text/html,application/xhtml+xml,*/*;q=0.8' });
      if (r.type && !/html|xml/i.test(r.type)) throw new Error(`not a web page (${r.type})`);
      html = decodeText(r.bytes, r.type); finalUrl = r.finalUrl || url;
    }
    const fu = new URL(finalUrl);
    if (!this.sameSite(fu)) throw new Error(`redirects to another site (${fu.host})`);
    const key = this.pageKey(fu);
    if (this.pageByKey.has(key)) return; // two links that redirect to the same page
    let path = this.pagePath(fu);
    const page = { id: this.pages.length, order: idx, url: finalUrl, path, title: rendered?.title || '', anim: rendered?.animations || null,
      screenshot: rendered?.screenshot || null, rendered: !!rendered };
    this.pages.push(page);
    this.pageByKey.set(key, page);
    this.pageByKey.set(this.pageKey(new URL(url)), page);
    page.html = this.processHtml(html, finalUrl, page);
    if (rendered) {
      this.addNetwork(rendered.network || []);
      if (rendered.cssom) {
        this.cssSources.push({ label: `${path} (CSS added by JavaScript)`, text: rendered.cssom });
        page.cssom = this.processCss(rendered.cssom, finalUrl);
      }
    }
    this.ui.page(page);
  }

  pagePath(u) {
    const segs = safeDecode(u.pathname).split('/').filter(Boolean).map(clean);
    let file = 'index.html';
    if (segs.length && /\.html?$/i.test(segs[segs.length - 1])) file = segs.pop();
    if (u.search) {
      const q = 'q-' + fnv(u.search);
      if (file === 'index.html') segs.push(q); else file = file.replace(/(\.html?)$/i, `-${q}$1`);
    }
    let p = [...segs, file].join('/');
    if (/^(assets|editable|animations|screenshots)\//.test(p)) p = '_pages/' + p;
    while (this.usedPagePaths.has(p)) p = p.replace(/(\/)?index\.html$|(\.html?)$/i, m => `-2${m}`);
    this.usedPagePaths.add(p);
    return p;
  }

  // ------------------------------------------------------------- tokens
  assetToken(url, hint) {
    const [u, frag] = splitHash(url);
    let e = this.byUrl.get(u);
    if (!e) {
      e = { id: this.assets.length, url: u, hint, status: 'pending' };
      this.assets.push(e);
      this.byUrl.set(u, e);
      const p = this.dl(() => this.download(e)).finally(() => this.pending.delete(p));
      this.pending.add(p);
    }
    return `__SC_A${e.id}__${frag}`;
  }

  pageToken(url) {
    const [u, frag] = splitHash(url);
    const key = this.pageKey(new URL(u));
    let id = this.linkIds.get(key);
    if (id == null) { id = this.links.length; this.links.push({ url: u, key }); this.linkIds.set(key, id); }
    return `__SC_P${id}__${frag}`;
  }

  // ---------------------------------------------------------- downloads
  async download(e) {
    if (this.authError) { e.status = 'skipped'; return; }
    try {
      const r = await fetchAsset(e.url);
      let kind = kindFor(e.url, r.type, e.hint);
      if (['image', 'font', 'media'].includes(kind) && /text\/html/i.test(r.type)) throw new Error('got a web page instead of a file');
      if (kind === 'json') {
        try { const j = JSON.parse(decodeText(r.bytes)); if (j && j.v && Array.isArray(j.layers)) kind = 'animation'; } catch { /* not JSON */ }
      }
      e.kind = kind; e.type = r.type; e.size = r.bytes.length; this.bytes += e.size;
      e.path = this.assetPath(e.url, r.type, kind);
      const base = r.finalUrl || e.url;
      if (kind === 'css') {
        const text = decodeText(r.bytes, r.type);
        this.cssSources.push({ label: e.url, text });
        this.hay.push({ label: e.url, text: e.url + '\n' + text.slice(0, 300000) });
        e.text = this.processCss(text, base);
      } else if (kind === 'js') {
        e.text = decodeText(r.bytes, r.type);
        this.hay.push({ label: e.url, text: e.url + '\n' + e.text.slice(0, 1500000) });
        this.scanJs(e.text, base);
      } else e.data = r.bytes;
      e.status = 'ok';
    } catch (err) {
      if (err instanceof AuthError) { this.authError = err; this.stopped = true; }
      e.status = 'failed'; e.error = err.message;
      this.failed.push({ url: e.url, error: err.message });
    }
    this.ui.progress(this.stats());
  }

  assetPath(url, type, kind) {
    const u = new URL(url);
    const segs = safeDecode(u.pathname).split('/').filter(Boolean).map(clean);
    let name = segs.pop() || 'index';
    if (!/\.[A-Za-z0-9]{1,6}$/.test(name)) {
      name += CT_EXT[(type || '').split(';')[0].trim().toLowerCase()] || ({ css: '.css', js: '.js', image: '.img' }[kind] || '');
    }
    let p = ['assets', clean(u.host), ...segs, name].join('/');
    if (this.usedPaths.has(p)) p = p.replace(/(\.[A-Za-z0-9]{1,6})?$/, m => `-${fnv(url)}${m}`);
    this.usedPaths.add(p);
    return p;
  }

  processCss(text, base) {
    text = text.replace(IMPORT_RE, (m, q, u, rest) => {
      const a = abs(u, base);
      return a ? `@import url("${this.assetToken(a, 'css')}")${rest};` : m;
    });
    return text.replace(URL_RE, (m, q, u) => {
      u = u.trim();
      if (!u || /^(data:|#|__SC_|about:|blob:)/i.test(u)) return m;
      const a = abs(u, base);
      return a && /^https?:/.test(a) ? `url("${this.assetToken(a)}")` : m;
    });
  }

  // Finds module chunks and animation files referenced from JavaScript.
  scanJs(text, base) {
    if (this.assets.length > 6000) return;
    const re = /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)(["'])(\.{1,2}\/[^"']+?\.m?js)\1/g;
    for (const m of text.matchAll(re)) { const a = abs(m[2], base); if (a) this.assetToken(a, 'js'); }
    for (const m of text.matchAll(/["'`]([^"'`\s]+?\.(?:lottie|riv))["'`]/g)) {
      const a = abs(m[1], base); if (a && /^https?:/.test(a)) this.assetToken(a, 'animation');
    }
  }

  addNetwork(list) {
    const hints = { image: 'image', font: 'font', media: 'media', stylesheet: 'css', script: 'js' };
    for (const n of list) {
      if (n.status >= 400 || !/^https?:/.test(n.url)) continue;
      if (hints[n.type]) this.assetToken(n.url, hints[n.type]);
      else if (/^(fetch|xhr|other)$/.test(n.type) && /\.(json|lottie|riv|m?js|wasm|glb|gltf|splinecode|hdr|webmanifest)(\?|$)/i.test(n.url)) this.assetToken(n.url, null);
    }
  }

  // --------------------------------------------------------------- HTML
  processHtml(html, pageUrl, page) {
    const doc = new DOMParser().parseFromString(html, 'text/html');
    let base = pageUrl;
    const baseEl = doc.querySelector('base[href]');
    if (baseEl) { base = abs(baseEl.getAttribute('href'), pageUrl) || pageUrl; baseEl.remove(); }
    const A = u => abs(u, base);
    const T = (u, hint) => { const a = A(u); return a && /^https?:/.test(a) ? this.assetToken(a, hint) : u; };
    this.hay.push({ label: page.url, text: html.slice(0, 2000000) });

    for (const link of doc.querySelectorAll('link[href]')) {
      const rel = (link.getAttribute('rel') || '').toLowerCase(), as = (link.getAttribute('as') || '').toLowerCase();
      const href = link.getAttribute('href');
      if (!href || /^(data:|blob:)/.test(href)) continue;
      let hint;
      if (/\bstylesheet\b/.test(rel) || (rel.includes('preload') && as === 'style')) hint = 'css';
      else if (rel.includes('modulepreload') || (/preload|prefetch/.test(rel) && as === 'script')) hint = 'js';
      else if (/icon/.test(rel) || (/preload|prefetch/.test(rel) && /^(image|font|video|audio|fetch)$/.test(as)))
        hint = { font: 'font', video: 'media', audio: 'media', fetch: 'other' }[as] || 'image';
      else if (rel.includes('manifest')) hint = 'other';
      if (hint) { link.setAttribute('href', T(href, hint)); link.removeAttribute('integrity'); }
      else { const a = A(href); if (a) link.setAttribute('href', a); }
    }

    doc.querySelectorAll('style').forEach((st, i) => {
      const t = st.textContent;
      if (!t.trim()) return;
      this.cssSources.push({ label: `${page.path} <style> #${i + 1}`, text: t });
      st.textContent = this.processCss(t, base);
    });
    for (const el of doc.querySelectorAll('[style]')) {
      const v = el.getAttribute('style');
      if (v.includes('url(')) el.setAttribute('style', this.processCss(v, base));
      const d = v.split(';').map(s => s.trim()).filter(isAnimDecl);
      if (d.length && this.inlineRules.length < 500) this.inlineRules.push({ selector: describe(el) + ' (inline style)', declarations: d, source: page.path });
    }

    const SINGLE = [['img', 'src', 'image'], ['img', 'data-src', 'image'], ['img', 'data-lazy-src', 'image'], ['img', 'data-original', 'image'],
      ['video', 'poster', 'image'], ['input', 'src', 'image'], ['image', 'href', 'image'], ['image', 'xlink:href', 'image'],
      ['use', 'href', 'image'], ['use', 'xlink:href', 'image'],
      ['source', 'src', null], ['video', 'src', 'media'], ['audio', 'src', 'media'], ['track', 'src', 'media'], ['embed', 'src', null],
      ['object', 'data', null], ['lottie-player', 'src', 'animation'], ['dotlottie-player', 'src', 'animation'],
      ['dotlottie-wc', 'src', 'animation'], ['rive-player', 'src', 'animation'], ['[data-animation-path]', 'data-animation-path', 'animation'],
      ['[data-src]', 'data-src', null], ['[data-bg]', 'data-bg', 'image'], ['[data-background-image]', 'data-background-image', 'image']];
    for (const [sel, attr, hint] of SINGLE) {
      for (const el of doc.querySelectorAll(sel)) {
        const v = el.getAttribute(attr);
        if (!v || /^(data:|blob:|#|__SC_)/.test(v)) continue;
        el.setAttribute(attr, T(v, hint));
      }
    }
    for (const el of doc.querySelectorAll('[srcset], [data-srcset]')) {
      for (const attr of ['srcset', 'data-srcset']) {
        const v = el.getAttribute(attr);
        if (!v) continue;
        el.setAttribute(attr, parseSrcset(v).map(([u, d]) => (u.startsWith('data:') ? u : T(u, 'image')) + (d ? ' ' + d : '')).join(', '));
      }
    }
    for (const m of doc.querySelectorAll('meta[content]')) {
      const k = (m.getAttribute('property') || m.getAttribute('name') || m.getAttribute('itemprop') || '').toLowerCase();
      if (/^(og:image(:url|:secure_url)?|twitter:image(:src)?|image|msapplication-tileimage)$/.test(k)) { const a = A(m.getAttribute('content')); if (a) this.assetToken(a, 'image'); }
    }
    for (const m of html.matchAll(/["'(]([^"'()\s]+?\.(?:lottie|riv)|[^"'()\s]*(?:lottie|anim)[^"'()\s]*\.json)(?:\?[^"'()\s]*)?["')]/gi)) {
      const a = A(m[1]); if (a && /^https?:/.test(a)) this.assetToken(a, 'animation');
    }
    for (const sc of doc.querySelectorAll('script')) {
      const src = sc.getAttribute('src');
      if (src) { this.hay.push({ label: 'script', text: A(src) || src }); sc.setAttribute('src', T(src, 'js')); sc.removeAttribute('integrity'); }
      else if (sc.textContent.trim()) { this.hay.push({ label: `${page.path} inline script`, text: sc.textContent.slice(0, 500000) }); this.scanJs(sc.textContent, base); }
    }
    for (const svg of doc.querySelectorAll('svg')) {
      if (svg.parentElement && svg.parentElement.closest('svg')) continue;
      if (this.svgCount >= 400) break;
      this.svgCount++;
      let markup = svg.outerHTML;
      if (!/xmlns=/.test(markup.slice(0, 300))) markup = markup.replace('<svg', '<svg xmlns="http://www.w3.org/2000/svg"');
      const data = new TextEncoder().encode(markup);
      this.assets.push({ id: this.assets.length, url: `inline <svg> on ${page.path}`, kind: 'image', status: 'ok', inline: true,
        path: `assets/inline-svg/svg-${this.svgCount}.svg`, data, size: data.length, type: 'image/svg+xml' });
    }
    for (const a of doc.querySelectorAll('a[href], area[href]')) {
      const h = a.getAttribute('href').trim();
      if (!h || /^(#|javascript:|mailto:|tel:|sms:|data:)/i.test(h)) continue;
      const full = A(h);
      if (!full || !/^https?:/.test(full)) continue;
      const u = new URL(full);
      if (!this.sameSite(u)) { a.setAttribute('href', full); continue; }
      if (NOT_PAGE.test(u.pathname)) { a.setAttribute('href', this.assetToken(full, null)); continue; }
      this.enqueue(full);
      a.setAttribute('href', this.pageToken(full));
    }
    for (const [sel, attr] of [['form', 'action'], ['iframe', 'src']]) {
      for (const el of doc.querySelectorAll(`${sel}[${attr}]`)) { const a = A(el.getAttribute(attr)); if (a) el.setAttribute(attr, a); }
    }
    const dt = doc.doctype ? `<!DOCTYPE ${doc.doctype.name}>` : '<!DOCTYPE html>';
    return dt + '\n' + doc.documentElement.outerHTML;
  }

  // ------------------------------------------------------------ output
  // Absolute links to files we downloaded -> tokens (catches URLs inside scripts and JSON too).
  tokenize(text) {
    return text.replace(/(["'(`=\s,])((?:https?:)?\/\/[^"'`()\s<>,\\]+)/g, (m, q, u) => {
      const [b, frag] = splitHash(u.startsWith('//') ? 'https:' + u : u);
      const e = this.byUrl.get(b) || this.byUrl.get(b.replace(/&amp;/g, '&'));
      return e && e.status === 'ok' ? `${q}__SC_A${e.id}__${frag}` : m;
    });
  }

  // root: use /assets/... paths (needed inside JavaScript, which resolves URLs against the page)
  resolve(text, from, { root = false, pagePrefix = '' } = {}) {
    return text.replace(TOKEN_RE, (m, t, id) => {
      if (t === 'A') {
        const e = this.assets[+id];
        if (!e || e.status !== 'ok') return e ? e.url : m;
        return root ? '/' + e.path : relPath(from, e.path);
      }
      const l = this.links[+id];
      const p = l && this.pageByKey.get(l.key);
      if (!p) return l ? l.url : m;
      return root ? '/' + pagePrefix + p.path : relPath(from, pagePrefix + p.path);
    });
  }

  slug(p) { return p.path.replace(/(^|\/)index\.html$/i, '').replace(/\.html?$/i, '').replace(/\//g, '_') || 'home'; }

  editable(p) {
    const doc = new DOMParser().parseFromString(p.html, 'text/html');
    doc.querySelectorAll('script').forEach(s => { if (!/ld\+json/i.test(s.getAttribute('type') || '')) s.remove(); });
    doc.querySelectorAll('link[rel~="modulepreload"], link[rel~="preload"][as="script"], link[rel~="prefetch"]').forEach(l => l.remove());
    const parts = [];
    for (const el of doc.querySelectorAll('link[rel~="stylesheet"], style')) {
      if (el.tagName === 'STYLE') parts.push(`/* <style> block */\n${el.textContent}`);
      else {
        const m = /__SC_A(\d+)__/.exec(el.getAttribute('href') || '');
        const e = m && this.assets[+m[1]];
        if (!(e && e.status === 'ok' && e.text != null)) continue;
        parts.push(`/* ${e.url} */\n${e.text}`);
      }
      el.remove();
    }
    if (p.cssom) parts.push(`/* CSS added by JavaScript */\n${p.cssom}`);
    const slug = this.slug(p);
    const pagePath = 'editable/' + p.path, cssPath = `editable/css/${slug}.css`, animPath = `editable/css/${slug}.animations.css`;
    const addCss = href => { const l = doc.createElement('link'); l.setAttribute('rel', 'stylesheet'); l.setAttribute('href', href); doc.head.append(l); };
    addCss(relPath(pagePath, cssPath));
    const anim = recordedCss(p.anim, `Animations recorded on ${p.url}`);
    if (anim) addCss(relPath(pagePath, animPath));
    let html = this.resolve(this.tokenize('<!DOCTYPE html>\n' + doc.documentElement.outerHTML), pagePath, { pagePrefix: 'editable/' });
    let css = this.resolve(this.tokenize(parts.join('\n\n')), cssPath);
    const B = globalThis.beautifier;
    if (B) {
      try { html = B.html(html, { indent_size: 2, wrap_line_length: 0, max_preserve_newlines: 1, indent_inner_html: false }); } catch { /* keep raw */ }
      try { css = B.css(css, { indent_size: 2 }); } catch { /* keep raw */ }
    }
    return { pagePath, html, cssPath, css, animPath, anim };
  }

  analysis() {
    if (this._analysis) return this._analysis;
    const keyframes = [], seen = new Set(), rules = [];
    for (const { label, text } of this.cssSources) {
      const { keyframes: kfs, rest } = extractKeyframes(text);
      for (const k of kfs) {
        const key = k.name + '|' + k.css.replace(/[\s;]+/g, '');
        if (!seen.has(key)) { seen.add(key); keyframes.push({ ...k, kind: 'css', source: label }); }
      }
      if (rules.length < 3000) for (const r of extractAnimatedRules(rest)) rules.push({ ...r, source: label });
    }
    rules.push(...this.inlineRules);
    const names = new Set(keyframes.map(k => k.name));
    for (const r of rules) {
      const used = new Set();
      for (const d of r.declarations) if (/^\s*(-webkit-)?animation(-name)?\s*:/i.test(d)) d.split(/[\s,:]+/).forEach(t => names.has(t) && used.add(t));
      r.uses = [...used];
    }
    const recorded = [], hover = [], scroll = [];
    for (const p of this.pages) {
      if (!p.anim) continue;
      const tag = x => ({ ...x, page: p.path });
      recorded.push(...(p.anim.framer || []).map(tag), ...(p.anim.js || []).map(tag), ...(p.anim.timed || []).map(tag));
      scroll.push(...(p.anim.scroll || []).map(tag));
      hover.push(...(p.anim.hover || []).map(tag));
    }
    this._analysis = { keyframes, rules, recorded, hover, scroll, libraries: detectLibraries(this.hay) };
    return this._analysis;
  }

  summary() {
    const ok = this.assets.filter(a => a.status === 'ok');
    const a = this.analysis();
    const count = k => ok.filter(x => x.kind === k).length;
    return {
      host: this.start.host, url: this.start.href, seconds: this.seconds, bytes: this.bytes,
      pages: [...this.pages].sort((a, b) => a.order - b.order).map(p => ({ path: p.path, url: p.url, title: p.title, rendered: p.rendered, screenshot: p.screenshot, slug: this.slug(p),
        animations: p.anim ? (p.anim.framer.length + p.anim.js.length + p.anim.timed.length + p.anim.scroll.length + p.anim.hover.length) : 0 })),
      files: ok.map(x => ({ path: x.path, url: x.url, kind: x.kind, size: x.size, id: x.id })),
      counts: { pages: this.pages.length, images: count('image'), css: count('css'), js: count('js'), fonts: count('font'),
        media: count('media'), animationFiles: count('animation'), keyframes: a.keyframes.length, recorded: a.recorded.length,
        scroll: a.scroll.length, hover: a.hover.length, rules: a.rules.length, failed: this.failed.length },
      ...a, failed: this.failed,
    };
  }

  assetBlob(id) {
    const e = this.assets[id];
    if (!e || e.status !== 'ok') return null;
    return new Blob([e.data || e.text || ''], { type: (e.type || '').split(';')[0] || 'application/octet-stream' });
  }

  async buildZip(onProgress = () => {}) {
    const JSZip = globalThis.JSZip;
    const zip = new JSZip();
    const host = clean(this.start.host);
    const root = zip.folder(host);
    const a = this.analysis();

    for (const e of this.assets) {
      if (e.status !== 'ok') continue;
      if (e.kind === 'css') root.file(e.path, this.resolve(this.tokenize(e.text), e.path));
      else if (e.kind === 'js') root.file(e.path, this.resolve(this.tokenize(e.text), e.path, { root: true }));
      else root.file(e.path, e.data, { binary: true });
    }
    for (const p of this.pages) {
      root.file(p.path, this.resolve(this.tokenize(p.html), p.path));
      const ed = this.editable(p);
      root.file(ed.pagePath, ed.html);
      root.file(ed.cssPath, ed.css);
      if (ed.anim) root.file(ed.animPath, ed.anim);
      if (p.screenshot) root.file(`screenshots/${this.slug(p)}.jpg`, p.screenshot, { base64: true });
      if (p.anim) {
        const rec = recordedCss(p.anim, `Animations recorded on ${p.url}`);
        if (rec) root.file(`animations/recorded/${this.slug(p)}.css`, rec);
      }
    }
    const header = `/* Animations from ${this.start.href} */\n\n`;
    root.file('animations/css-keyframes.css', header + a.keyframes.map(k => `/* ${k.source} */\n${k.css}`).join('\n\n'));
    root.file('animations/css-animated-rules.css', header + a.rules.filter(r => !r.selector.endsWith('(inline style)'))
      .map(r => `/* ${r.source} */\n${r.selector} {\n  ${r.declarations.join(';\n  ')};\n}`).join('\n\n'));
    const all = [header + '/* ===== @keyframes from the site CSS ===== */', ...a.keyframes.map(k => k.css)];
    for (const p of this.pages) if (p.anim) { const rec = recordedCss(p.anim, `===== Recorded on ${p.path} =====`); if (rec) all.push(rec); }
    root.file('animations/all-animations.css', all.join('\n\n'));
    root.file('report.json', JSON.stringify({
      url: this.start.href, cloned_at: new Date().toISOString(),
      pages: this.pages.map(p => ({ url: p.url, path: p.path, title: p.title })),
      files: this.assets.filter(e => e.status === 'ok').map(e => ({ url: e.url, path: e.path, kind: e.kind, bytes: e.size })),
      libraries: a.libraries, failed: this.failed,
      animations: { keyframes: a.keyframes.length, recorded: a.recorded, scroll: a.scroll, hover: a.hover },
    }, null, 2));
    root.file('README.md', zipReadme(this.start.href, this.pages.length));
    return zip.generateAsync({ type: 'blob', compression: 'DEFLATE', compressionOptions: { level: 6 } },
      m => onProgress(m.percent));
  }
}

function zipReadme(url, pages) {
  return `# Clone of ${url}

${pages} page(s), copied ${new Date().toISOString().slice(0, 10)}.

## Folders

| Folder | What it is |
| --- | --- |
| \`index.html\`, \`about/index.html\`, … | **Working clone.** The original pages with every file downloaded and linked locally. JavaScript still runs, so menus, sliders and animations keep working. |
| \`assets/\` | Every downloaded file, in folders named after the server it came from. |
| \`editable/\` | **Editable copy.** The same pages as plain HTML with one CSS file per page, no JavaScript, plus the recorded animations as CSS. Use this to edit or reuse the design. |
| \`animations/\` | Every animation found: \`all-animations.css\` (everything), \`css-keyframes.css\`, \`css-animated-rules.css\`, and \`recorded/\` (animations, scroll and hover effects recorded while each page ran). |
| \`screenshots/\` | A screenshot of each page. |
| \`report.json\` | Everything that was found, in one machine-readable file. |

## Viewing the clone

Open this folder with a local web server. Opening files by double-clicking breaks JavaScript modules:

\`\`\`
npx serve .
\`\`\`

Then open http://localhost:3000. You can also deploy this folder as-is to Vercel or Netlify.

## Notes

- Selectors in the recorded animation CSS come from the original site. Rename them to match your own markup.
- Anything the site loads from its servers at runtime (forms, search, CMS data, analytics) still talks to the original servers.
- Only use clones of sites you own or have permission to copy.
`;
}
