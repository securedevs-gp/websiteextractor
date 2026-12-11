# Site Cloner

Paste a link and get a ZIP with the whole website. That includes every page, every image, font, video, stylesheet and script, and the site's animations. Animations that JavaScript creates (Framer, Webflow, React, GSAP) are recorded too, including scroll effects and hover effects. Everything is turned into reusable CSS.

Runs on Vercel's free plan.

## What's in the ZIP

| Folder | What it is |
| --- | --- |
| `index.html`, `about/index.html`, … | **Working clone.** The original pages, with every file downloaded and linked locally. Scripts still run. |
| `assets/` | Every downloaded file, in folders named after the server it came from. |
| `editable/` | **Editable copy.** Clean HTML with one CSS file per page and no JavaScript. Also includes the recorded animations as CSS. |
| `animations/` | `all-animations.css` with everything, `css-keyframes.css`, `css-animated-rules.css`, and `recorded/` (one file per page). |
| `screenshots/` | A full-page screenshot of each page. |
| `report.json` | Every page, file, animation and library found. |

## Deploy to Vercel

1. **Put the code on GitHub.** Create a new, empty repository on github.com. Then, in this folder:
   ```bash
   git init
   git add .
   git commit -m "Site Cloner"
   git branch -M main
   git remote add origin https://github.com/YOUR-NAME/site-cloner.git
   git push -u origin main
   ```
   Or drag the files into the repository's **Add file → Upload files** page.
2. **Import it on Vercel.** Go to vercel.com/new and pick the repository. Leave every setting as it is and click **Deploy**. `vercel.json` already sets everything up.
3. **Set a password (recommended).** Your deployment can fetch any website, so lock it down. In Vercel, go to **Project → Settings → Environment Variables** and add `ACCESS_KEY` with a password of your choice. Then redeploy (**Deployments → ⋯ → Redeploy**). The app asks for the key once and remembers it in your browser.

The first clone after a quiet period takes about 10 extra seconds, because Vercel downloads headless Chrome.

## Run it on your own computer (optional)

You need Node.js 22 or newer, and Google Chrome.

```bash
npm install
npm run dev
```

Open http://localhost:3000. If Chrome isn't found, copy `.env.example` to `.env` and set `CHROME_PATH`.

## How it works

```
Browser (public/)                         Vercel functions (api/)
─────────────────                         ───────────────────────
crawl pages (links + sitemap.xml) ──────▶ /api/render  headless Chrome: runs the page,
                                          records animations, scrolls, hovers,
                                          returns rendered HTML + every file it loaded
download every file ────────────────────▶ /api/fetch   fetches files the site won't let
  (directly when the site allows it)      the browser download (big files in 3.5 MB parts)
rewrite links, build the ZIP (JSZip)
```

Vercel limits each response to 4.5 MB. That's why your browser does the crawling and builds the ZIP, while the functions handle one page or one file at a time.

### How animations are captured

- **CSS:** every `@keyframes`, plus every rule using `animation` or `transition`.
- **JavaScript:** while the page runs in headless Chrome, every Web Animations API call and every inline-style change is logged. Framer Motion, Framer's appear effects and many libraries work this way. Each one becomes an `@keyframes` rule.
- **Scroll effects:** the page is scrolled slowly. Properties that change with the scroll position become CSS scroll-driven animations (`animation-timeline: scroll()`).
- **Hover effects:** each button and link is hovered. What changes is saved as `:hover` rules.
- **Framer:** Framer's own entrance-animation settings are read and converted exactly, springs included.

## Options

- **Whole site / This page only.** Whole site follows links and `sitemap.xml` on the same domain, up to the page limit.
- **Use a real browser.** Needed for sites built with JavaScript, and for recording animations. Turn it off for a faster copy of plain HTML sites.
- **Record scroll & hover effects on every page.** Off by default, so only the first page gets the slower recording pass.

## Limits

- Pages with more than about 4 MB of HTML can't be rendered on Vercel.
- Forms, search, logins and CMS data still talk to the original servers.
- Recorded animation CSS uses the original site's selectors. Rename them to match your own markup.
- Only copy sites you own or have permission to copy.

## Project layout

```
api/render.js        headless Chrome: render, record animations, scroll, hover
api/fetch.js         file download proxy (SSRF-protected, range support)
lib/                 browser launcher, injected recorder scripts, URL safety checks
public/              the app (static): index.html, app.js, style.css
public/lib/          cloner.js (crawler + ZIP), animations.js (shared CSS logic), net.js
public/vendor/       JSZip and js-beautify (MIT)
server.js            local dev server (not used on Vercel)
```
