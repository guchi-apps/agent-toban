'use strict';
// アプリのアイコンを作る（開発時のみ）: node scripts/icon.js
const { chromium } = require('playwright');
const fs = require('node:fs'), path = require('node:path');
const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="13" fill="#24343b"/><g fill="#0f191d"><rect x="9" y="9" width="21" height="46" rx="4"/><rect x="34" y="9" width="21" height="21" rx="4"/><rect x="34" y="34" width="21" height="21" rx="4"/></g><circle cx="19.500" cy="20" r="6" fill="#62b6cb"/><circle cx="44.500" cy="19.500" r="6" fill="#f0b440"/><circle cx="44.500" cy="44.500" r="6" fill="#82c896"/></svg>`;
(async () => {
  const b = await chromium.launch(process.env.CHROMIUM ? { executablePath: process.env.CHROMIUM } : {}), out = path.join(__dirname, '..', 'assets'), imgs = [];
  for (const s of [16, 32, 48, 256]) {
    const p = await b.newPage({ viewport: { width: s, height: s } });
    await p.setContent(`<style>body{margin:0}svg{display:block;width:${s}px}</style>${svg}`);
    imgs.push([s, await p.screenshot({ omitBackground: true })]);
  }
  // iPhone 版は角丸なし・透過なしの 1024px（角は iOS が丸める）
  const ios = await b.newPage({ viewport: { width: 1024, height: 1024 } });
  await ios.setContent(`<style>body{margin:0}svg{display:block;width:1024px}</style>${svg.replace(' rx="13"', '')}`);
  await ios.screenshot({ path: path.join(__dirname, '..', 'ios/App/Assets.xcassets/AppIcon.appiconset/icon.png') });
  await b.close();
  fs.writeFileSync(path.join(out, 'icon.png'), imgs[3][1]);
  const head = Buffer.alloc(6 + 16 * imgs.length); head.writeUInt16LE(1, 2); head.writeUInt16LE(imgs.length, 4);
  let off = head.length;
  imgs.forEach(([s, d], i) => { const o = 6 + i * 16; head[o] = head[o + 1] = s % 256; head.writeUInt16LE(1, o + 4); head.writeUInt16LE(32, o + 6); head.writeUInt32LE(d.length, o + 8); head.writeUInt32LE(off, o + 12); off += d.length; });
  fs.writeFileSync(path.join(out, 'icon.ico'), Buffer.concat([head, ...imgs.map((x) => x[1])]));
})();
