// The link preview (public/og-image.png, 1200×630): what Copper is, in the
// brand's type and mark. Run with `node scripts/og-image.mjs` after changing
// the wording here.
import { chromium } from 'playwright';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
// Inlined: a page set from a string can't load local files.
const font = (pkg, file) =>
  `data:font/woff2;base64,${readFileSync(`${root}node_modules/@fontsource-variable/${pkg}/files/${file}`).toString('base64')}`;
const mark = readFileSync(`${root}public/icon.svg`, 'utf8');

const html = `<!doctype html>
<html><head><meta charset="utf-8"><style>
  @font-face { font-family: Fraunces; src: url(${font('fraunces', 'fraunces-latin-wght-normal.woff2')}); font-weight: 100 900; }
  @font-face { font-family: Hanken; src: url(${font('hanken-grotesk', 'hanken-grotesk-latin-wght-normal.woff2')}); font-weight: 100 900; }
  * { margin: 0; box-sizing: border-box; }
  body { width: 1200px; height: 630px; background: #1A120D; font-family: Hanken; color: #F6EDE3; }
  .frame { position: absolute; inset: 22px; border: 1px solid #3A2A1F; border-radius: 22px;
    background: radial-gradient(circle at 24% 50%, #3F2A1C 0%, #1F1510 42%, #1A120D 70%); }
  .mark { position: absolute; left: 118px; top: 175px; width: 300px; height: 300px; }
  .mark svg { width: 100%; height: 100%; }
  .text { position: absolute; left: 520px; top: 150px; right: 70px; }
  .eyebrow { font-size: 19px; letter-spacing: .32em; color: #D58A4F; font-weight: 600; }
  h1 { font-family: Fraunces; font-size: 128px; font-weight: 600; line-height: 1; margin-top: 20px; letter-spacing: -.01em; }
  .tagline { font-family: Fraunces; font-size: 34px; font-weight: 500; color: #EBC9A4; margin-top: 22px; line-height: 1.2; }
  .facts { margin-top: 30px; font-size: 20px; color: #A8958A; }
  .facts b { color: #E2D3C6; font-weight: 600; }
</style></head><body>
  <div class="frame"></div>
  <div class="mark">${mark}</div>
  <div class="text">
    <div class="eyebrow">EXPENSE TRACKER</div>
    <h1>Copper</h1>
    <p class="tagline">Track your spending, on your own<br>or with a partner.</p>
    <p class="facts"><b>Free</b> · <b>Private</b> · Syncs through your own Google Drive</p>
  </div>
</body></html>`;

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1200, height: 630 } });
await page.setContent(html, { waitUntil: 'load' });
await page.evaluate(() => document.fonts.ready);
await page.screenshot({ path: `${root}public/og-image.png` });
await browser.close();
console.log('wrote public/og-image.png');
