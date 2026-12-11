import { Cloner } from './lib/cloner.js';
import { AuthError, setKey } from './lib/net.js';

const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const size = b => b > 1048576 ? (b / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(b / 1024)) + ' KB';
let cloner = null, R = null, blobUrls = [];

$('#scope').onchange = () => { $('#maxWrap').style.display = $('#scope').value === 'site' ? '' : 'none'; };

function log(msg) { const l = $('#log'); l.textContent += msg + '\n'; l.scrollTop = 1e9; }
function progress(s) {
  $('#pStats').textContent = `${s.pages} pages · ${s.assets} files · ${size(s.bytes)}` +
    (s.downloading ? ` · ${s.downloading} downloading` : '') + (s.failed ? ` · ${s.failed} failed` : '');
  const max = cloner ? cloner.o.maxPages : 1;
  const done = Math.min(1, s.pages / Math.max(1, Math.min(max, s.pages + s.queued)));
  $('#pBar').style.width = (done * 100).toFixed(1) + '%';
}

$('#form').onsubmit = async e => {
  e.preventDefault();
  let url = $('#url').value.trim();
  if (!/^https?:\/\//i.test(url)) url = 'https://' + url;
  try { new URL(url); } catch { return alert('That doesn\'t look like a web address.'); }
  blobUrls.forEach(URL.revokeObjectURL); blobUrls = [];
  $('#go').disabled = true; $('#go').textContent = 'Cloning…';
  $('#out').innerHTML = ''; $('#log').textContent = ''; $('#progress').hidden = false;
  $('#pTitle').textContent = 'Cloning…'; $('#stop').hidden = false; $('#keyBox').hidden = true;
  cloner = new Cloner({
    url, maxPages: $('#scope').value === 'page' ? 1 : Math.max(1, +$('#max').value || 50),
    render: $('#render').checked, recordAll: $('#recordAll').checked,
  }, { log, progress, page: p => log(`✓ ${p.path}${p.title ? ' (' + p.title + ')' : ''}`) });
  try {
    R = await cloner.run();
    $('#pTitle').textContent = cloner.stopped ? 'Stopped' : 'Finished';
    $('#stop').hidden = true;
    show();
  } catch (err) {
    $('#pTitle').textContent = 'Stopped';
    if (err instanceof AuthError) { $('#keyBox').hidden = false; $('#key').focus(); log('This deployment needs an access key.'); }
    else log('Error: ' + err.message);
  } finally {
    $('#go').disabled = false; $('#go').textContent = 'Clone';
  }
};
$('#stop').onclick = () => { if (cloner) { cloner.stop(); log('Stopping after the current pages…'); } };
$('#saveKey').onclick = () => { setKey($('#key').value.trim()); $('#keyBox').hidden = true; $('#form').requestSubmit(); };

async function downloadZip(btn) {
  btn.disabled = true;
  const bar = $('#pBar').parentElement;
  try {
    const blob = await cloner.buildZip(pc => { btn.textContent = `Building ZIP… ${Math.round(pc)}%`; });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `${R.host.replace(/[^\w.-]/g, '_')}-clone.zip`;
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 60000);
    btn.textContent = `Download ZIP (${size(blob.size)})`;
  } catch (e) { btn.textContent = 'ZIP failed: ' + e.message; }
  btn.disabled = false; bar.classList.remove('busy');
}

function blobUrl(id) {
  const b = cloner.assetBlob(id);
  if (!b) return '';
  const u = URL.createObjectURL(b); blobUrls.push(u); return u;
}

function show() {
  const c = R.counts;
  const tiles = [['pages', 'Pages'], ['images', 'Images'], ['css', 'CSS files'], ['js', 'JS files'], ['fonts', 'Fonts'], ['media', 'Video / audio'],
    ['keyframes', 'CSS @keyframes'], ['recorded', 'JS animations'], ['scroll', 'Scroll effects'], ['hover', 'Hover effects'], ['animationFiles', 'Lottie / Rive']];
  const tabs = ['Pages', 'Images', 'Animations', 'Files', 'Libraries'].concat(c.failed ? [`Failed (${c.failed})`] : []);
  $('#out').innerHTML = `
    <div class="bar-top"><div><b>${esc(R.url)}</b><br><span class="muted">${c.pages} pages · ${R.files.length} files · ${size(R.bytes)} · ${R.seconds}s</span></div>
      <button id="zip">Download ZIP</button></div>
    <div class="stats">${tiles.map(([k, l]) => `<div class="stat"><b>${c[k]}</b><span>${l}</span></div>`).join('')}</div>
    <div class="tabs">${tabs.map((t, i) => `<button class="tab${i ? '' : ' on'}" data-t="${i}">${t}</button>`).join('')}</div>
    <div id="pane"></div>`;
  $('#zip').onclick = e => downloadZip(e.currentTarget);
  document.querySelectorAll('.tab').forEach(b => b.onclick = () => {
    document.querySelectorAll('.tab').forEach(x => x.classList.remove('on')); b.classList.add('on'); pane(+b.dataset.t);
  });
  pane(0);
}

function fileTable(items) {
  if (!items.length) return '<div class="empty">Nothing here.</div>';
  return `<table><tr><th>Saved as</th><th>Size</th><th>Original URL</th></tr>${items.slice(0, 2000).map(f =>
    `<tr><td class="break"><code>${esc(f.path)}</code></td><td>${size(f.size)}</td><td class="break muted">${esc(f.url)}</td></tr>`).join('')}</table>` +
    (items.length > 2000 ? `<p class="note">Showing 2,000 of ${items.length}. All are in the ZIP.</p>` : '');
}

function pane(t) {
  const P = $('#pane');
  if (t === 0) {
    P.innerHTML = `<table><tr><th>Page</th><th>Saved as</th><th>Animations</th><th>Screenshot</th></tr>${R.pages.map(p => `<tr>
      <td><b>${esc(p.title || p.path)}</b><br><a class="break" target="_blank" rel="noopener" href="${esc(p.url)}">${esc(p.url)}</a></td>
      <td><code>${esc(p.path)}</code><br><span class="muted">editable/${esc(p.path)}</span></td>
      <td>${p.rendered ? p.animations : '<span class="muted">not rendered</span>'}</td>
      <td>${p.screenshot ? `<a target="_blank" href="data:image/jpeg;base64,${p.screenshot}" download="${esc(p.slug)}.jpg"><img class="shot" src="data:image/jpeg;base64,${p.screenshot}"></a>` : ''}</td></tr>`).join('')}</table>
      <p class="note">The ZIP has a <b>working clone</b> (the original pages and scripts, linked to the downloaded files) and an <b>editable</b> copy (plain HTML + one CSS file per page + the recorded animations). Its README explains how to open it.</p>`;
  }
  if (t === 1) {
    const imgs = R.files.filter(f => f.kind === 'image');
    P.innerHTML = imgs.length ? `<div class="grid">${imgs.slice(0, 600).map(f => { const u = blobUrl(f.id); return `<a class="img" target="_blank" href="${u}" title="${esc(f.url)}">
      <div class="th"><img loading="lazy" src="${u}"></div><div class="cap">${esc(f.path.split('/').pop())} · ${size(f.size)}</div></a>`; }).join('')}</div>`
      + (imgs.length > 600 ? `<p class="note">Showing 600 of ${imgs.length}. All are in the ZIP.</p>` : '')
      : '<div class="empty">No images found.</div>';
  }
  if (t === 2) animations(P);
  if (t === 3) {
    const groups = [['css', 'Stylesheets'], ['js', 'JavaScript'], ['font', 'Fonts'], ['media', 'Video & audio'], ['animation', 'Lottie / Rive'], ['json', 'Data (JSON)'], ['other', 'Other']];
    P.innerHTML = groups.map(([k, l]) => { const f = R.files.filter(x => x.kind === k); return f.length ? `<h3>${l} (${f.length})</h3>${fileTable(f)}` : ''; }).join('') || '<div class="empty">No files.</div>';
  }
  if (t === 4) {
    P.innerHTML = R.libraries.length ? `<table><tr><th>Library</th><th>Evidence</th></tr>${R.libraries.map(l => `<tr><td><b>${esc(l.name)}</b></td><td class="break muted">${esc(l.evidence)}</td></tr>`).join('')}</table>`
      : '<div class="empty">No known animation libraries detected.</div>';
  }
  if (t === 5) P.innerHTML = `<table><tr><th>URL</th><th>Reason</th></tr>${R.failed.map(f => `<tr><td class="break">${esc(f.url)}</td><td>${esc(f.error)}</td></tr>`).join('')}</table>`;
}

function animations(P) {
  const K = [...R.keyframes, ...R.recorded, ...R.scroll];
  const groups = [['css', 'From the CSS'], ['framer-appear', 'Framer entrance animations'], ['js', 'Started by JavaScript'],
    ['js-style', 'JavaScript style animations'], ['scroll', 'Scroll effects']];
  let h = '';
  if (!R.pages.some(p => p.rendered)) h += `<div class="empty" style="text-align:left;margin-bottom:16px">Only animations written in CSS were found. Turn on <b>Use a real browser</b> to record animations, scroll effects and hover effects made with JavaScript (Framer, Webflow, React, GSAP).</div>`;
  h += `<h3 style="margin-top:0">Animations (${K.length})</h3>`;
  if (K.length) {
    let list = '';
    for (const [g, label] of groups) {
      const items = K.map((k, i) => [k, i]).filter(([k]) => (k.kind || 'css') === g);
      if (!items.length) continue;
      list += `<div class="kfgroup">${label} (${items.length})</div>` + items.slice(0, 500).map(([k, i]) =>
        `<button data-k="${i}">${esc(k.name)}<small>${esc(k.target || String(k.source).split('/').pop())}${k.page ? ' · ' + esc(k.page) : ''}</small></button>`).join('');
    }
    h += `<div class="anim"><div class="kflist">${list}</div><div class="preview"><iframe id="pv" sandbox title="Animation preview"></iframe>
      <div class="ctrl">Duration <input id="dur" type="number" value="1.6" step="0.1" min="0.1">s <label><input type="checkbox" id="alt"> alternate</label>
      <button id="copy" class="ghost small" type="button">Copy CSS</button><span id="src"></span></div><pre id="code"></pre></div></div>
      <p class="note">In the ZIP: <code>animations/all-animations.css</code> has everything; <code>animations/recorded/</code> has one file per page.</p>`;
  } else h += '<div class="empty">No animations found.</div>';

  h += `<h3>Hover effects (${R.hover.length})</h3>` + (R.hover.length ? `<table><tr><th>Element</th><th>What changes on hover</th></tr>${R.hover.map(x => `<tr>
    <td><code>${esc(x.host)}</code><br><span class="muted">${esc(x.page)}</span></td><td>${x.changes.map(ch => `<div style="margin-bottom:6px">${ch.self ? '' : `<code class="muted">${esc(ch.target)}</code><br>`}${Object.entries(ch.changes).map(([p, v]) => `<code>${esc(p)}: ${esc(v[0])} → <b>${esc(v[1])}</b></code>`).join('<br>')}</div>`).join('')}</td></tr>`).join('')}</table>`
    : `<div class="empty">${R.pages.some(p => p.rendered) ? 'No hover effects detected on buttons and links.' : 'Needs “Use a real browser”.'}</div>`);
  h += `<h3>Scroll effects (${R.scroll.length})</h3>` + (R.scroll.length ? `<table><tr><th>Element</th><th>Properties</th><th>Scroll range</th></tr>${R.scroll.map(x =>
    `<tr><td><code>${esc(x.target)}</code><br><span class="muted">${esc(x.page)}</span></td><td>${x.props.map(p => `<span class="pill">${esc(p)}</span>`).join('')}</td><td>${x.from_y}px → ${x.to_y}px</td></tr>`).join('')}</table>`
    : `<div class="empty">${R.pages.some(p => p.rendered) ? 'No scroll-linked effects detected.' : 'Needs “Use a real browser”.'}</div>`);
  h += `<h3>CSS rules using animation / transition (${R.rules.length})</h3>` + (R.rules.length ? `<table><tr><th>Selector</th><th>Declarations</th><th>Source</th></tr>${R.rules.slice(0, 1000).map(r =>
    `<tr><td><code>${esc(r.selector)}</code></td><td><code>${r.declarations.map(esc).join('<br>')}</code>${r.uses.length ? '<br>' + r.uses.map(u => `<span class="pill">${esc(u)}</span>`).join('') : ''}</td><td class="break muted" style="font-size:12px">${esc(String(r.source).split('/').pop())}</td></tr>`).join('')}</table>` : '<div class="empty">None found.</div>');
  P.innerHTML = h;

  if (!K.length) return;
  const btns = P.querySelectorAll('[data-k]');
  let cur = +btns[0].dataset.k;
  const play = fromList => {
    const k = K[cur];
    btns.forEach(b => b.classList.toggle('on', +b.dataset.k === cur));
    if (fromList) $('#dur').value = k.duration_ms ? Math.max(0.1, k.duration_ms / 1000).toFixed(2) : 1.6;
    $('#code').textContent = k.css + (k.rule ? '\n\n' + k.rule : '');
    $('#src').textContent = String(k.source).split('/').pop();
    const css = k.css.replace(/<\//g, '<\\/'), d = $('#dur').value || 1.6, alt = $('#alt').checked ? ' alternate' : '';
    const ease = String(k.easing || 'ease-in-out').replace(/[<>]/g, '');
    $('#pv').srcdoc = `<style>${css} html,body{height:100%;margin:0;display:grid;place-items:center;font:14px system-ui;background:#fafafa}
      .box{width:90px;height:90px;border-radius:14px;background:linear-gradient(135deg,#2f5bea,#8aa4ff);color:#fff;display:grid;place-items:center;font-weight:600;
      animation:${k.name} ${d}s ${ease} infinite${alt}}</style><div class="box">Aa</div>`;
  };
  btns.forEach(b => b.onclick = () => { cur = +b.dataset.k; play(true); });
  $('#dur').oninput = () => play(false); $('#alt').onchange = () => play(false);
  $('#copy').onclick = () => navigator.clipboard.writeText($('#code').textContent);
  play(true);
}
