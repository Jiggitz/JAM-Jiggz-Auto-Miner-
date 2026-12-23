'use strict';
// Draws JAM's icons with the pre-installed Chromium. Run: npm run icons
const { chromium } = require('playwright');
const path = require('path');

const app = (size) => `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 100 100">
<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#1fb5a3"/><stop offset="1" stop-color="#2a7fd6"/></linearGradient></defs>
<rect x="4" y="4" width="92" height="92" rx="22" fill="url(#g)"/>
<path d="M58 24h12v38c0 12-8 20-20 20-11 0-18-6-20-16l12-3c1 5 4 8 8 8 5 0 8-3 8-9z" fill="#04201c"/></svg>`;
const tray = (color) => `<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 100 100">
<rect x="6" y="6" width="88" height="88" rx="22" fill="#141821" stroke="${color}" stroke-width="6"/>
<path d="M58 24h12v38c0 12-8 20-20 20-11 0-18-6-20-16l12-3c1 5 4 8 8 8 5 0 8-3 8-9z" fill="${color}"/></svg>`;

(async () => {
  const browser = await chromium.launch();
  const shot = async (svg, size, file) => {
    const page = await browser.newPage({ viewport: { width: size, height: size } });
    await page.setContent(`<body style="margin:0;background:transparent">${svg}</body>`);
    await page.screenshot({ path: path.join(__dirname, '..', file), omitBackground: true });
    await page.close();
  };
  await shot(app(512), 512, 'build/icon.png');
  await shot(app(256), 256, 'src/assets/icon.png');
  await shot(tray('#3ecf8e'), 64, 'src/assets/tray-mining.png');
  await shot(tray('#f0b429'), 64, 'src/assets/tray-paused.png');
  await shot(tray('#8d95a8'), 64, 'src/assets/tray-stopped.png');
  await browser.close();
})();
