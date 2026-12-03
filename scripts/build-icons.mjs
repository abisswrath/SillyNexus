// Renders the PNG app icons (home screen, install prompt, iOS) from public/favicon.svg with a headless browser.
// Run after changing the logo: node scripts/build-icons.mjs  (set SN_BROWSER_CHANNEL=chrome when Edge is missing)
import { readFileSync, writeFileSync } from 'node:fs';
import { chromium } from '@playwright/test';

const svg = readFileSync('public/favicon.svg', 'utf8');
const inner = svg.replace(/^<svg[^>]*>/, '').replace(/<\/svg>\s*$/, '').replace(/<rect[^>]*\/>/, '');
const bg = /<rect[^>]*fill="([^"]+)"/.exec(svg)?.[1] ?? '#0c1428';

// Regular icons keep the rounded tile; maskable and Apple icons fill the square (the system applies its own mask)
// and keep the artwork inside the central 80% safe zone.
const ICONS = [
  { file: 'icon-192.png', size: 192, full: false },
  { file: 'icon-512.png', size: 512, full: false },
  { file: 'icon-maskable-512.png', size: 512, full: true },
  { file: 'apple-touch-icon.png', size: 180, full: true },
];

const page = (size, full) => `<!doctype html><html><body style="margin:0;background:transparent">
<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 64 64">
${full ? `<rect width="64" height="64" fill="${bg}"/><g transform="translate(6.4 6.4) scale(0.8)">${inner}</g>` : svg.replace(/^<svg[^>]*>/, '').replace(/<\/svg>\s*$/, '')}
</svg></body></html>`;

const browser = await chromium.launch({ channel: process.env.SN_BROWSER_CHANNEL || 'msedge' });
try {
  for (const icon of ICONS) {
    const p = await browser.newPage({ viewport: { width: icon.size, height: icon.size } });
    await p.setContent(page(icon.size, icon.full));
    writeFileSync(`public/${icon.file}`, await p.locator('svg').screenshot({ omitBackground: !icon.full }));
    await p.close();
    console.log(`wrote public/${icon.file}`);
  }
} finally {
  await browser.close();
}
