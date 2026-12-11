import fs from 'node:fs';
import puppeteer from 'puppeteer-core';

// Must match the installed @sparticuz/chromium-min version.
const CHROMIUM_VERSION = '158.0.1';
const PACK_URL = process.env.CHROMIUM_PACK_URL ||
  `https://github.com/Sparticuz/chromium/releases/download/v${CHROMIUM_VERSION}/chromium-v${CHROMIUM_VERSION}-pack.x64.tar`;

const LOCAL_CHROME = [
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
  '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
];

let browserPromise = null;

async function launch() {
  const serverless = process.env.VERCEL || process.env.AWS_LAMBDA_FUNCTION_NAME || process.env.USE_SERVERLESS_CHROMIUM;
  if (serverless) {
    const chromium = (await import('@sparticuz/chromium-min')).default;
    return puppeteer.launch({
      args: await puppeteer.defaultArgs({ args: chromium.args, headless: 'shell' }),
      executablePath: await chromium.executablePath(PACK_URL),
      headless: 'shell',
      defaultViewport: null,
    });
  }
  const exe = process.env.CHROME_PATH || LOCAL_CHROME.find(p => fs.existsSync(p));
  if (!exe) throw new Error('Chrome not found. Install Google Chrome or set CHROME_PATH in .env');
  return puppeteer.launch({ executablePath: exe, headless: true, args: ['--no-sandbox', '--hide-scrollbars'], defaultViewport: null });
}

// One browser per warm function instance; each request gets its own isolated context.
export async function getBrowser() {
  if (browserPromise) {
    const b = await browserPromise.catch(() => null);
    if (b && b.connected) return b;
  }
  browserPromise = launch();
  return browserPromise;
}
