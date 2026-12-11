// Scripts injected into the page by /api/render.

// Runs before any page script: logs every Web Animations API call and every inline-style
// change to animatable properties, so JavaScript-driven animations can be turned into CSS.
export const RECORDER_JS = String.raw`(() => {
  if (window.__ax) return;
  const R = window.__ax = { waapi: [], els: [], samples: [], t0: performance.now(), phase: 'load' };
  const ids = new WeakMap();
  const esc = s => (window.CSS && CSS.escape) ? CSS.escape(s) : String(s).replace(/[^\w-]/g, '\\$&');
  const desc = el => {
    if (!el || !el.tagName) return '';
    let s = el.tagName.toLowerCase();
    if (el.id) return s + '#' + esc(el.id);
    const cls = (el.getAttribute('class') || '').trim().split(/\s+/).filter(Boolean).slice(0, 3);
    if (cls.length) s += '.' + cls.map(esc).join('.');
    for (const a of ['data-framer-name', 'data-framer-appear-id', 'data-w-id', 'aria-label']) {
      const v = el.getAttribute(a);
      if (v) { s += '[' + a + '="' + v.slice(0, 60).replace(/["\\]/g, '\\$&') + '"]'; break; }
    }
    return s;
  };
  const idx = el => { let i = ids.get(el); if (i === undefined) { i = R.els.length; ids.set(el, i); R.els.push(desc(el)); } return i; };
  const clean = v => JSON.parse(JSON.stringify(v, (k, x) => x === Infinity ? 'Infinity' :
    (x && typeof x === 'object' && !Array.isArray(x) && x.constructor && /Timeline/.test(x.constructor.name)) ? { timeline: x.constructor.name } : x));
  const orig = Element.prototype.animate;
  Element.prototype.animate = function (kf, opts) {
    try {
      if (R.waapi.length < 3000) R.waapi.push({ t: Math.round(performance.now() - R.t0), phase: R.phase, el: idx(this),
        keyframes: clean(kf), options: clean(typeof opts === 'number' ? { duration: opts } : (opts || {})) });
    } catch (e) {}
    return orig.apply(this, arguments);
  };
  const PROPS = ['transform', 'opacity', 'filter', 'clip-path', 'translate', 'scale', 'rotate',
                 'background-color', 'color', 'border-radius', 'box-shadow'];
  const read = st => { const v = {}; let any = false;
    for (const p of PROPS) { const x = st.getPropertyValue(p); if (x) { v[p] = x; any = true; } } return any ? v : null; };
  const per = new Map(), tmp = document.createElement('div');
  new MutationObserver(list => {
    const t = Math.round(performance.now() - R.t0), y = Math.round(scrollY);
    for (const m of list) {
      const el = m.target; if (!el.style || R.samples.length > 25000) continue;
      const v = read(el.style); if (!v) continue;
      const i = idx(el), c = per.get(i) || 0; if (c > 300) continue; per.set(i, c + 1);
      if (c === 0 && m.oldValue) { tmp.setAttribute('style', m.oldValue); const o = read(tmp.style);
        if (o) R.samples.push({ i, t: t - 1, y, ph: R.phase, v: o }); }
      R.samples.push({ i, t, y, ph: R.phase, v });
    }
  }).observe(document, { attributes: true, attributeOldValue: true, attributeFilter: ['style'], subtree: true });
  const HP = ['transform', 'opacity', 'background-color', 'color', 'box-shadow', 'filter', 'border-color',
              'scale', 'translate', 'rotate', 'text-decoration-color', 'border-radius', 'letter-spacing'];
  R.desc = desc;
  R.nodes = el => [el, ...Array.from(el.querySelectorAll('*')).slice(0, 40)];
  R.snap = el => R.nodes(el).map(n => { const cs = getComputedStyle(n), o = {}; for (const p of HP) o[p] = cs.getPropertyValue(p); return o; });
})();`;

// full: slow scroll to record scroll effects; quick: fast scroll just to load lazy content
export const SCROLL_JS = String.raw`async (full) => {
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  if (window.__ax) __ax.phase = 'scroll';
  const step = Math.max(200, innerHeight * (full ? 0.35 : 0.9)), wait = full ? 220 : 90;
  const t0 = Date.now();
  for (let y = 0; y <= Math.min(document.documentElement.scrollHeight, 60000); y += step) {
    scrollTo(0, y); await sleep(wait);
    if (Date.now() - t0 > (full ? 60000 : 20000)) break;
  }
  await sleep(full ? 900 : 400);
  if (window.__ax) __ax.phase = 'scroll-up';
  for (let y = scrollY; y > 0; y -= step * 3) { scrollTo(0, y); await sleep(60); }
  scrollTo(0, 0); await sleep(full ? 900 : 300);
  if (window.__ax) __ax.phase = 'idle';
}`;

export const HOVER_PICK_JS = String.raw`(max) => {
  const out = [];
  for (const el of document.querySelectorAll('a, button, [role=button], [data-highlight], [data-framer-name], [data-w-id]')) {
    if (out.length >= max) break;
    const r = el.getBoundingClientRect();
    if (r.width < 12 || r.height < 12 || r.width > 1000 || r.height > 700) continue;
    const cs = getComputedStyle(el);
    if (cs.visibility === 'hidden' || cs.display === 'none' || +cs.opacity < 0.05) continue;
    if (!(el.matches('a, button, [role=button], [data-highlight]') || cs.cursor === 'pointer')) continue;
    if (out.some(o => o.contains(el) || el.contains(o))) continue;
    el.setAttribute('data-ax-h', out.length); out.push(el);
  }
  return out.length;
}`;

export const HOVER_DIFF_JS = String.raw`(s) => {
  const el = document.querySelector(s); if (!el) return null;
  const before = __ax.before || [], after = __ax.snap(el), nodes = __ax.nodes(el), host = __ax.desc(el), changes = [];
  after.forEach((a, k) => { const b = before[k]; if (!b) return; const d = {};
    for (const p in a) if (a[p] !== b[p]) d[p] = [b[p], a[p]];
    if (Object.keys(d).length) changes.push({ target: k ? __ax.desc(nodes[k]) : host, self: k === 0, changes: d }); });
  return { host, changes: changes.slice(0, 15) };
}`;

export const FRAMER_JS = String.raw`() => { const out = [];
  document.querySelectorAll('script[type="framer/appear"], script#__framer__appearAnimationsContent')
    .forEach(s => { try { out.push(JSON.parse(s.textContent)); } catch (e) {} });
  for (const k of Object.keys(window)) if (/^__framer__appear/i.test(k)) {
    try { const v = window[k]; out.push(typeof v === 'string' ? JSON.parse(v) : JSON.parse(JSON.stringify(v))); } catch (e) {} }
  return out.filter(x => x && typeof x === 'object'); }`;

// CSS added through the CSSOM (CSS-in-JS) never shows up in the HTML text.
export const CSSOM_JS = String.raw`() => Array.from(document.styleSheets)
  .filter(s => !s.href && s.ownerNode && !(s.ownerNode.textContent || '').trim())
  .map(s => { try { return Array.from(s.cssRules).map(r => r.cssText).join('\n') } catch (e) { return '' } })
  .filter(Boolean).join('\n')`;
