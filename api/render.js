// GET /api/render?url=...&mode=full|quick
// Opens the page in headless Chrome, lets its JavaScript run, records its animations,
// and returns the rendered HTML, every resource it loaded, and the animations as CSS.
import { getBrowser } from '../lib/browser.js';
import { UA, HttpError, send, query, checkKey, safeUrl } from '../lib/guard.js';
import { RECORDER_JS, SCROLL_JS, HOVER_PICK_JS, HOVER_DIFF_JS, FRAMER_JS, CSSOM_JS } from '../lib/recorder.js';
import { framerAppearEntries, capturedWaapiEntries, styleTrackEntries } from '../public/lib/animations.js';

export const config = { maxDuration: 300 };

const MAX_BODY = 4_300_000; // Vercel caps a response at 4.5 MB
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function hoverPass(page, max) {
  const results = [];
  const n = await page.evaluate(`(${HOVER_PICK_JS})(${max})`).catch(() => 0);
  for (let i = 0; i < n; i++) {
    const sel = `[data-ax-h="${i}"]`;
    try {
      await page.evaluate(s => document.querySelector(s).scrollIntoView({ block: 'center' }), sel);
      await sleep(300);
      await page.evaluate(s => { window.__ax.phase = 'hover'; window.__ax.before = window.__ax.snap(document.querySelector(s)); }, sel);
      await page.hover(sel);
      await sleep(650);
      const r = await page.evaluate(`(${HOVER_DIFF_JS})(${JSON.stringify(sel)})`);
      if (r && r.changes && r.changes.length) results.push(r);
      await page.mouse.move(2, 2);
      await sleep(200);
    } catch { /* element vanished or isn't hoverable */ }
  }
  await page.evaluate(() => {
    document.querySelectorAll('[data-ax-h]').forEach(e => e.removeAttribute('data-ax-h'));
    if (window.__ax) window.__ax.phase = 'idle';
  }).catch(() => {});
  return results;
}

export default async function handler(req, res) {
  if (!checkKey(req, res)) return;
  const q = query(req);
  const started = Date.now();
  let context;
  try {
    const url = (await safeUrl(q.get('url'))).href;
    const full = q.get('mode') !== 'quick';
    const browser = await getBrowser();
    context = await browser.createBrowserContext();
    const page = await context.newPage();
    await page.setUserAgent(UA);
    await page.setViewport({ width: 1440, height: 900 });
    await page.evaluateOnNewDocument(RECORDER_JS);

    const network = new Map();
    page.on('response', r => {
      const u = r.url();
      if (/^https?:/.test(u) && !network.has(u)) network.set(u, { url: u, type: r.request().resourceType(), status: r.status() });
    });

    let mainStatus = 0;
    try {
      const resp = await page.goto(url, { waitUntil: 'load', timeout: 45000 });
      mainStatus = resp ? resp.status() : 0;
    } catch (e) {
      if (!/timeout/i.test(String(e))) throw e;
    }
    await page.waitForNetworkIdle({ idleTime: 700, timeout: 10000 }).catch(() => {});
    await sleep(1200); // let entrance animations play

    await page.evaluate(`(${SCROLL_JS})(${full})`).catch(() => {});
    await page.waitForNetworkIdle({ idleTime: 500, timeout: 6000 }).catch(() => {});
    const hover = full ? await hoverPass(page, 20) : [];

    const cssom = await page.evaluate(`(${CSSOM_JS})()`).catch(() => '');
    const rec = await page.evaluate(() => window.__ax ? { waapi: window.__ax.waapi, els: window.__ax.els, samples: window.__ax.samples } : {}).catch(() => ({}));
    const framer = await page.evaluate(`(${FRAMER_JS})()`).catch(() => []);

    await page.evaluate(() => scrollTo(0, 0));
    await sleep(300);
    let screenshot = null;
    try {
      const shot = await page.screenshot({ type: 'jpeg', quality: 50, fullPage: true, captureBeyondViewport: true });
      screenshot = shot.length < 1_200_000 ? Buffer.from(shot).toString('base64')
        : Buffer.from(await page.screenshot({ type: 'jpeg', quality: 60 })).toString('base64');
    } catch { /* very tall pages can fail to capture */ }

    // Bake finished animation end-states into the DOM so the static copy isn't left invisible.
    await page.evaluate(() => document.getAnimations().forEach(a => {
      try { if (a.playState === 'finished' && a.commitStyles) a.commitStyles(); } catch (e) { /* ignore */ }
    })).catch(() => {});
    const html = await page.content();
    const title = await page.title().catch(() => '');
    const finalUrl = page.url();

    const tracks = styleTrackEntries(rec);
    const body = {
      url, finalUrl, status: mainStatus, title, html, cssom,
      network: [...network.values()].slice(0, 3000),
      animations: {
        framer: framerAppearEntries(framer),
        js: capturedWaapiEntries(rec),
        timed: tracks.timed,
        scroll: tracks.scroll,
        hover,
      },
      screenshot,
      ms: Date.now() - started,
    };
    let out = JSON.stringify(body);
    if (out.length > MAX_BODY) { body.screenshot = null; out = JSON.stringify(body); }
    if (out.length > MAX_BODY) { body.cssom = ''; body.network = body.network.slice(0, 800); out = JSON.stringify(body); }
    if (out.length > MAX_BODY) throw new HttpError(413, 'This page is too large to render on Vercel (over 4.5 MB of HTML)');
    send(res, 200, out);
  } catch (e) {
    send(res, e.status || 500, { error: String(e.message || e) });
  } finally {
    if (context) context.close().catch(() => {});
  }
}
