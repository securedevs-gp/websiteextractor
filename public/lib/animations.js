// Shared by the browser UI and the /api/render function.
// Turns CSS text and recorded runtime data into reusable CSS animations.

const COMMENT_RE = /\/\*[\s\S]*?\*\//g;
const KEYFRAMES_RE = /@(-webkit-|-moz-|-o-|-ms-)?keyframes\s+([^{\s]+)\s*\{/gi;
const ANIM_PROP_RE = /^\s*(-webkit-|-moz-|-o-)?(animation|transition)(-[a-z-]+)?\s*:/i;

export const num = x => (typeof x === 'number' && Number.isFinite(x)) ? String(+x.toFixed(3)) : String(x);
export const kebab = p => p === 'cssFloat' ? 'float' : p.startsWith('--') ? p : p.replace(/([A-Z])/g, '-$1').toLowerCase();

// ------------------------------------------------------------------ CSS text
export function extractKeyframes(css) {
  css = css.replace(COMMENT_RE, '');
  const keyframes = [], spans = [];
  KEYFRAMES_RE.lastIndex = 0;
  let m;
  while ((m = KEYFRAMES_RE.exec(css))) {
    let i = KEYFRAMES_RE.lastIndex, depth = 1;
    while (i < css.length && depth) { const c = css[i]; if (c === '{') depth++; else if (c === '}') depth--; i++; }
    keyframes.push({ name: m[2].replace(/^["']|["']$/g, ''), css: css.slice(m.index, i).trim() });
    spans.push([m.index, i]);
    KEYFRAMES_RE.lastIndex = i;
  }
  let rest = '', last = 0;
  for (const [a, b] of spans) { rest += css.slice(last, a); last = b; }
  return { keyframes, rest: rest + css.slice(last) };
}

export function extractAnimatedRules(rest) {
  const rules = [], re = /([^{}]+)\{([^{}]*)\}/g;
  let m;
  while ((m = re.exec(rest))) {
    // statements such as @import or @charset end with ';' and can sit before the selector
    const selector = m[1].split(';').pop().trim().replace(/\s+/g, ' ');
    if (!selector || selector.startsWith('@')) continue;
    const declarations = m[2].split(';').map(d => d.trim()).filter(d => ANIM_PROP_RE.test(d));
    if (declarations.length) rules.push({ selector: selector.slice(0, 300), declarations });
  }
  return rules;
}

export const isAnimDecl = d => ANIM_PROP_RE.test(d);

// ------------------------------------------------------------ keyframe output
export function framesToCss(name, frames) {
  const lines = [`@keyframes ${name} {`];
  for (const f of frames) {
    let body = Object.entries(f.props).map(([k, v]) => `${k}: ${v}`).join('; ');
    if (f.easing) body += `; animation-timing-function: ${f.easing}`;
    lines.push(`  ${num(+(f.offset * 100).toFixed(2))}% { ${body}; }`);
  }
  lines.push('}');
  return lines.join('\n');
}

// WAAPI keyframes (array form or property-indexed form) -> [{offset, props, easing}]
export function waapiFrames(kf) {
  const skip = new Set(['offset', 'easing', 'composite', 'computedOffset']);
  const val = v => typeof v === 'number' ? num(v) : String(v);
  const frames = [];
  if (Array.isArray(kf)) {
    const n = kf.length;
    kf.forEach((f, i) => {
      if (!f || typeof f !== 'object') return;
      const props = {};
      for (const [k, v] of Object.entries(f)) if (!skip.has(k) && v != null) props[kebab(k)] = val(v);
      const fr = { offset: f.offset ?? (n > 1 ? i / (n - 1) : 1), props };
      if (f.easing && f.easing !== 'linear') fr.easing = f.easing;
      frames.push(fr);
    });
  } else if (kf && typeof kf === 'object') {
    const props = Object.fromEntries(Object.entries(kf).filter(([k]) => !skip.has(k)).map(([k, v]) => [k, Array.isArray(v) ? v : [v]]));
    const n = Math.max(0, ...Object.values(props).map(v => v.length));
    const offs = Array.isArray(kf.offset) ? kf.offset : null;
    for (let i = 0; i < n; i++) {
      const p = {};
      for (const [k, v] of Object.entries(props)) p[kebab(k)] = val(v[Math.min(i, v.length - 1)]);
      frames.push({ offset: offs && offs[i] != null ? offs[i] : (n > 1 ? i / (n - 1) : 1), props: p });
    }
  }
  return frames.filter(f => Object.keys(f.props).length);
}

// --------------------------------------------------------- Framer Motion data
const UNITLESS = new Set(['opacity', 'z-index', 'scale', 'flex', 'flex-grow', 'flex-shrink', 'font-weight', 'line-height', 'order', 'zoom']);
const EASES = {
  linear: 'linear', easeIn: 'ease-in', easeOut: 'ease-out', easeInOut: 'ease-in-out',
  circIn: 'cubic-bezier(0.55, 0, 1, 0.45)', circOut: 'cubic-bezier(0, 0.55, 0.45, 1)',
  circInOut: 'cubic-bezier(0.85, 0, 0.15, 1)', backIn: 'cubic-bezier(0.36, 0, 0.66, -0.56)',
  backOut: 'cubic-bezier(0.34, 1.56, 0.64, 1)', backInOut: 'cubic-bezier(0.68, -0.6, 0.32, 1.6)',
  anticipate: 'cubic-bezier(0.68, -0.6, 0.32, 1.6)',
};
const MOTION_TRANSFORMS = [['x', 'translateX', 'px'], ['y', 'translateY', 'px'], ['z', 'translateZ', 'px'],
  ['scale', 'scale', ''], ['scaleX', 'scaleX', ''], ['scaleY', 'scaleY', ''], ['rotate', 'rotate', 'deg'],
  ['rotateX', 'rotateX', 'deg'], ['rotateY', 'rotateY', 'deg'], ['rotateZ', 'rotateZ', 'deg'],
  ['skewX', 'skewX', 'deg'], ['skewY', 'skewY', 'deg']];
const MOTION_KEYS = new Set(MOTION_TRANSFORMS.map(t => t[0]));

// Simulate a spring and express it as a CSS linear() easing.
export function springEasing(stiffness = 100, damping = 10, mass = 1) {
  const k = +stiffness || 100, c = +damping || 10, m = +mass || 1, dt = 1 / 240;
  let p = 0, v = 0, t = 0;
  const pts = [0];
  while (t < 10) {
    v += (-k * (p - 1) - c * v) / m * dt; p += v * dt; t += dt; pts.push(p);
    if (Math.abs(p - 1) < 0.001 && Math.abs(v) < 0.01) break;
  }
  const s = [];
  for (let j = 0; j < 40; j++) s.push(pts[Math.min(Math.floor(pts.length * j / 40), pts.length - 1)]);
  s.push(1);
  return { seconds: t, easing: `linear(${s.map(x => num(+x.toFixed(3))).join(', ')})` };
}

export function motionTransition(tr) {
  tr = tr && typeof tr === 'object' ? tr : {};
  const delay = +tr.delay || 0;
  if (tr.type === 'spring' || 'stiffness' in tr || 'damping' in tr || 'bounce' in tr) {
    let r;
    if (!('stiffness' in tr) && ('bounce' in tr || 'duration' in tr)) {
      const d = +tr.duration || 0.8, zeta = Math.max(0.05, Math.min(1, 1 - (+tr.bounce || 0.25))), w = 2 * Math.PI / d;
      r = springEasing(w * w, 2 * zeta * w, 1);
    } else r = springEasing(tr.stiffness, tr.damping, tr.mass);
    return { seconds: r.seconds, easing: r.easing, delay };
  }
  let ease = tr.ease ?? 'easeOut';
  if (Array.isArray(ease) && ease.length === 4 && ease.every(x => typeof x === 'number')) ease = `cubic-bezier(${ease.map(num).join(', ')})`;
  else ease = (typeof ease === 'string' && EASES[ease]) || 'ease-out';
  return { seconds: +tr.duration || 0.3, easing: ease, delay };
}

export function motionValuesToCss(vals, first = false) {
  const pick = v => Array.isArray(v) && v.length ? (first ? v[0] : v[v.length - 1]) : v;
  const props = {}, tf = [];
  if (vals.transformPerspective != null) tf.push(`perspective(${num(pick(vals.transformPerspective))}px)`);
  for (const [key, fn, unit] of MOTION_TRANSFORMS) {
    if (!(key in vals)) continue;
    const v = pick(vals[key]);
    tf.push(typeof v === 'number' ? `${fn}(${num(v)}${unit})` : `${fn}(${v})`);
  }
  if (tf.length) props.transform = tf.join(' ');
  for (const [k, raw] of Object.entries(vals)) {
    if (MOTION_KEYS.has(k) || ['transition', 'transformPerspective', 'transitionEnd'].includes(k)) continue;
    const v = pick(raw);
    if (v && typeof v === 'object') continue;
    const css = kebab(k);
    props[css] = typeof v === 'number' && !UNITLESS.has(css) ? `${num(v)}px` : num(v);
  }
  return props;
}

// Finds {initial, animate} pairs in Framer's appear-animation data.
export function framerAppearEntries(blobs) {
  const found = new Map();
  const walk = (o, path) => {
    if (Array.isArray(o)) return o.forEach((v, i) => walk(v, [...path, String(i)]));
    if (!o || typeof o !== 'object') return;
    if (o.initial && typeof o.initial === 'object' && o.animate && typeof o.animate === 'object') {
      const key = path[0] || 'appear', bp = path.slice(1).join('/') || 'default';
      if (!found.has(key) || bp === 'default') found.set(key, { bp, o });
      return;
    }
    for (const [k, v] of Object.entries(o)) walk(v, [...path, k]);
  };
  for (const b of blobs || []) walk(b, []);
  const out = [];
  for (const [key, { bp, o }] of [...found].slice(0, 300)) {
    const t = motionTransition(o.animate.transition || o.transition);
    const name = 'framer-appear-' + key.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 40);
    const frames = [{ offset: 0, props: motionValuesToCss(o.initial, true) }, { offset: 1, props: motionValuesToCss(o.animate) }];
    const sel = `[data-framer-appear-id="${key}"]`;
    out.push({ name, kind: 'framer-appear', target: sel, source: `Framer appear animation (${bp})`,
      css: framesToCss(name, frames),
      rule: `${sel} {\n  animation: ${name} ${num(t.seconds)}s ${t.easing} ${num(t.delay)}s both;\n}`,
      duration_ms: Math.round(t.seconds * 1000), easing: t.easing });
  }
  return out;
}

// ----------------------------------------------------- recorded runtime data
export function capturedWaapiEntries(rec) {
  const els = rec.els || [], groups = new Map();
  for (const a of rec.waapi || []) {
    const frames = waapiFrames(a.keyframes);
    if (!frames.length) continue;
    const o = a.options || {};
    const key = JSON.stringify([frames, ['duration', 'delay', 'easing', 'iterations', 'direction', 'fill', 'pseudoElement'].map(k => o[k])]);
    if (!groups.has(key)) groups.set(key, { frames, o, targets: [], phases: new Set(), count: 0 });
    const g = groups.get(key);
    g.count++;
    g.phases.add(String(a.phase || 'load').split('-')[0]);
    const tgt = els[a.el] || '';
    if (tgt && !g.targets.includes(tgt) && g.targets.length < 8) g.targets.push(tgt);
  }
  const labels = { load: 'on page load', scroll: 'while scrolling', hover: 'on hover', idle: 'after load' };
  const out = [];
  let n = 0;
  for (const g of groups.values()) {
    if (++n > 400) break;
    const name = `captured-${n}`, o = g.o, pseudo = o.pseudoElement || '';
    const hov = g.phases.size === 1 && g.phases.has('hover') ? ':hover' : '';
    const sel = g.targets.map(t => t + hov + pseudo).join(',\n') || `.${name}`;
    const easing = o.easing || 'linear';
    let anim, dur = null;
    if (o.timeline && typeof o.timeline === 'object') {
      const kind = /View/.test(o.timeline.timeline || '') ? 'view()' : 'scroll(root)';
      anim = `animation: ${name} ${easing} both;\n  animation-timeline: ${kind};`;
    } else {
      dur = typeof o.duration === 'number' ? o.duration : 0;
      const it = o.iterations === 'Infinity' ? 'infinite' : num(o.iterations ?? 1);
      const fill = !o.fill || o.fill === 'auto' ? 'none' : o.fill;
      anim = `animation: ${name} ${num(dur)}ms ${easing} ${num(o.delay || 0)}ms ${it} ${o.direction || 'normal'} ${fill};`;
    }
    out.push({ name, kind: 'js', target: g.targets.join(', '), css: framesToCss(name, g.frames),
      rule: `${sel} {\n  ${anim}\n}`, duration_ms: dur, easing,
      source: 'JS animation ' + [...g.phases].map(p => labels[p] || p).sort().join(', ') + (g.count > 1 ? ` · ran ${g.count}×` : '') });
  }
  return out;
}

const thin = (pts, n = 12) => pts.length <= n ? pts : Array.from({ length: n }, (_, i) => pts[Math.round(i * (pts.length - 1) / (n - 1))]);

// Inline-style samples -> scroll-linked effects and time-based JS style animations.
export function styleTrackEntries(rec) {
  const els = rec.els || [], by = new Map();
  for (const s of rec.samples || []) { if (!by.has(s.i)) by.set(s.i, []); by.get(s.i).push(s); }
  const scroll = [], timed = [];
  for (const [i, ss] of by) {
    const target = els[i];
    if (!target) continue;
    const bursts = [];
    let cur = [];
    for (const s of ss) {
      if (cur.length && (s.ph !== cur[cur.length - 1].ph || s.t - cur[cur.length - 1].t > 400)) { bursts.push(cur); cur = []; }
      cur.push(s);
    }
    if (cur.length) bursts.push(cur);
    for (const b of bursts) {
      const ph = b[0].ph;
      if (ph === 'scroll-up') continue;
      const seq = [];
      for (const s of b) if (!seq.length || JSON.stringify(s.v) !== JSON.stringify(seq[seq.length - 1].v)) seq.push(s);
      if (seq.length < 3) continue;
      const keys = new Set(seq.flatMap(s => Object.keys(s.v)));
      const changed = [...keys].filter(p => new Set(seq.map(s => s.v[p])).size > 1).sort();
      if (!changed.length) continue;
      const ny = new Set(seq.map(s => s.y)).size;
      let movedSteps = 0;
      for (let k = 1; k < seq.length; k++) if (seq[k].y !== seq[k - 1].y) movedSteps++;
      const moved = movedSteps / Math.max(1, seq.length - 1);
      const pick = s => Object.fromEntries(changed.filter(p => p in s.v).map(p => [p, s.v[p]]));
      // scroll-linked: values move with the scroll position, not on their own between scroll steps
      if (ph === 'scroll' && (ny >= 6 || (ny >= 3 && moved >= 0.5))) {
        const byY = new Map();
        for (const s of seq) byY.set(s.y, s);
        const pts = thin([...byY.values()].sort((a, c) => a.y - c.y));
        const y0 = pts[0].y, y1 = pts[pts.length - 1].y;
        if (y1 <= y0) continue;
        const name = `scroll-fx-${scroll.length + 1}`;
        scroll.push({ name, kind: 'scroll', target, props: changed, from_y: y0, to_y: y1,
          css: framesToCss(name, pts.map(s => ({ offset: (s.y - y0) / (y1 - y0), props: pick(s) }))),
          rule: `${target} {\n  animation: ${name} linear both;\n  animation-timeline: scroll(root);\n  animation-range: ${y0}px ${y1}px;\n}`,
          source: `scroll effect · ${y0}px → ${y1}px scrolled`, duration_ms: null, easing: 'linear' });
      } else {
        const pts = thin(seq), t0 = pts[0].t, t1 = pts[pts.length - 1].t;
        if (t1 - t0 < 50) continue;
        const name = `js-style-${timed.length + 1}`;
        const when = { load: 'on page load', scroll: 'when scrolled into view', hover: 'on hover' }[ph] || ph;
        timed.push({ name, kind: 'js-style', target, props: changed,
          css: framesToCss(name, pts.map(s => ({ offset: (s.t - t0) / (t1 - t0), props: pick(s) }))),
          rule: `${target} {\n  animation: ${name} ${t1 - t0}ms linear both;\n}`,
          source: `JS style animation ${when}`, duration_ms: t1 - t0, easing: 'linear' });
      }
      if (scroll.length + timed.length > 300) return { scroll, timed };
    }
  }
  return { scroll, timed };
}

export function hoverCss(hovers) {
  const lines = [];
  for (const h of hovers || []) {
    lines.push(`/* hover: ${h.host} */`);
    for (const c of h.changes) {
      const sel = c.self ? h.host : `${h.host} ${c.target}`;
      const hsel = c.self ? `${h.host}:hover` : `${h.host}:hover ${c.target}`;
      const props = Object.keys(c.changes);
      lines.push(`${sel} { transition: ${props.map(p => p + ' 0.3s ease').join(', ')}; }`);
      lines.push(`${hsel} { ${Object.entries(c.changes).map(([p, v]) => `${p}: ${v[1]}`).join('; ')}; }`);
    }
    lines.push('');
  }
  return lines.join('\n');
}

// All recorded animations for one page as a single stylesheet.
export function recordedCss(anim, title = '') {
  if (!anim) return '';
  const parts = [];
  if (title) parts.push(`/* ${title} */\n`);
  for (const [label, items] of [['Framer entrance animations', anim.framer], ['Animations started by JavaScript', [...(anim.js || []), ...(anim.timed || [])]],
    ['Scroll-linked effects (CSS scroll timelines)', anim.scroll]]) {
    if (!items || !items.length) continue;
    parts.push(`/* ===== ${label} ===== */`);
    for (const k of items) parts.push(`/* ${k.source} */\n${k.css}\n${k.rule}\n`);
  }
  if (anim.hover && anim.hover.length) parts.push('/* ===== Hover effects (timing approximated at 0.3s) ===== */\n' + hoverCss(anim.hover));
  return parts.join('\n');
}

// ------------------------------------------------------------ libraries
const LIBRARIES = {
  'GSAP': [/\bgsap\b/i, /TweenMax/, /TweenLite/, /ScrollTrigger/],
  'Framer Motion': [/framer-motion/i, /framerusercontent/i],
  'Framer (site builder)': [/data-framer-hydrate|framer\.com\/m\/|__framer__/i],
  'Webflow interactions (IX2)': [/webflow\.js|data-w-id=|Webflow\.require/i],
  'anime.js': [/anime(\.min)?\.js/i, /animejs/i],
  'Lottie / Bodymovin': [/lottie/i, /bodymovin/i],
  'AOS (Animate On Scroll)': [/\baos(\.min)?\.(js|css)/i, /data-aos=/i],
  'Animate.css': [/animate(\.min)?\.css/i, /animate__animated/i],
  'Motion One': [/@motionone/i, /motion\.dev/i],
  'Three.js': [/three(\.module)?(\.min)?\.js/i, /THREE\.WebGLRenderer/],
  'Spline': [/@splinetool|spline\.design/i],
  'Rive': [/@rive-app/i, /rive\.wasm/i, /\.riv["'?]/i],
  'Swiper': [/swiper(-bundle)?(\.min)?\.(js|css)/i],
  'Locomotive Scroll': [/locomotive-scroll/i],
  'Lenis': [/@studio-freight\/lenis|\blenis(\.min)?\.js|@darkroom\.engineering\/lenis/i],
  'ScrollReveal': [/scrollreveal/i],
  'Barba.js': [/@barba|barba(\.min)?\.js/i],
  'Typed.js': [/typed(\.min)?\.js/i],
  'Particles / tsParticles': [/particles(\.min)?\.js|tsparticles/i],
  'Splitting / SplitType': [/splitting(\.min)?\.js|split-type/i],
};
export function detectLibraries(hay) {
  const found = [];
  for (const [name, pats] of Object.entries(LIBRARIES)) {
    outer: for (const re of pats) for (const h of hay) {
      if (re.test(h.text)) { found.push({ name, evidence: `matched ${re} in ${String(h.label).slice(0, 120)}` }); break outer; }
    }
  }
  return found;
}
