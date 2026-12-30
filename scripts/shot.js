'use strict';
// 確認ページの画像を shots/ に保存する（PRに貼る用）: npm run shot
const { chromium } = require('playwright');
const path = require('node:path'), fs = require('node:fs');
const { start, stop } = require('./preview');
(async () => {
  const out = path.join(__dirname, '..', 'shots'); fs.mkdirSync(out, { recursive: true });
  const port = await start(0);
  const b = await chromium.launch(process.env.CHROMIUM ? { executablePath: process.env.CHROMIUM } : {});
  const errors = [];
  const page = await b.newPage({ viewport: { width: 1500, height: 920 }, deviceScaleFactor: 2 });
  page.on('pageerror', (e) => errors.push(e.message)); page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await page.goto(`http://127.0.0.1:${port}/`);
  await page.waitForSelector('.pane[data-s=done]', { state: 'attached', timeout: 15000 });
  for (const s of ['waiting', 'busy', 'idle', 'stopped']) await page.waitForSelector(`.pane[data-s=${s}]`, { state: 'attached' });
  for (const s of ['ask', 'review', 'merged']) await page.waitForSelector(`.pane[data-turn=${s}]`, { state: 'attached' });
  await page.screenshot({ path: path.join(out, 'main.png') });
  // PRを出し終えた画面
  await page.click('#session-list button[data-pane=merged]'); await page.waitForSelector('.pane.focus .pr:not([hidden])'); await page.screenshot({ path: path.join(out, 'merged.png') });
  // 別の端末へ移す画面（移せるとき・移せないとき）
  await page.click('.pane.focus button.move'); await page.waitForSelector('#move-info:not([hidden])'); await page.screenshot({ path: path.join(out, 'move.png') }); await page.click('#move-cancel');
  await page.click('#session-list button[data-pane=idle]'); await page.click('.pane.focus button.move'); await page.waitForSelector('#move-error:not(:empty)'); await page.screenshot({ path: path.join(out, 'move-no.png') }); await page.click('#move-cancel');
  // 端末のリンクから開いた画像
  await page.click('#session-list button[data-pane=done]');
  const link = page.locator('.pane.focus .xterm-rows span', { hasText: 'グラフを開く' }).first();
  const at = await link.boundingBox(), x = at.x + at.width / 2, y = at.y + at.height / 2; // 端末の操作面が文字の上にあるので、位置で指す
  await page.mouse.move(x, y); await page.waitForSelector('.link-tip'); await page.screenshot({ path: path.join(out, 'link.png') });
  await page.mouse.click(x, y); await page.waitForSelector('#file-img:not([hidden])'); await page.screenshot({ path: path.join(out, 'file.png') });
  await page.click('#dlg-file [data-close]');
  await page.click('#session-list button[data-pane=missing]'); await page.waitForTimeout(300); await page.screenshot({ path: path.join(out, 'missing.png') });
  // 履歴を読んでいる画面（接続先）と、履歴が無い画面、キー操作の一覧
  await page.keyboard.press('Control+Shift+H'); await page.waitForTimeout(300); await page.screenshot({ path: path.join(out, 'reader-none.png') }); await page.keyboard.press('q');
  await page.click('#session-list button[data-pane=busy]'); await page.keyboard.press('Control+Shift+H'); await page.waitForSelector('.pane.focus .past');
  await page.waitForTimeout(300); await page.keyboard.press('Control+U'); await page.waitForTimeout(300); await page.screenshot({ path: path.join(out, 'reader.png') }); await page.keyboard.press('q');
  await page.click('#keys'); await page.screenshot({ path: path.join(out, 'keys.png') }); await page.click('#dlg-keys [data-close]');
  await page.click('#settings'); await page.screenshot({ path: path.join(out, 'settings.png') }); await page.click('#dlg-settings [data-close]');
  await page.click('#new'); await page.screenshot({ path: path.join(out, 'dialog.png') });
  await page.locator('input[value=repo] + span').click(); await page.waitForSelector('#repo-list [role=option]'); await page.screenshot({ path: path.join(out, 'repos.png') });
  await page.locator('input[value=deepseek] + span').click(); await page.locator('input[value=new] + span').click(); await page.screenshot({ path: path.join(out, 'deepseek.png') });
  // 一番狭い幅
  await page.keyboard.press('Escape'); await page.click('#session-list button[data-pane=merged]'); await page.setViewportSize({ width: 720, height: 920 }); await page.waitForTimeout(300); await page.screenshot({ path: path.join(out, 'narrow.png') });
  await page.setViewportSize({ width: 1500, height: 920 });
  await page.goto(`http://127.0.0.1:${port}/?empty`); await page.waitForSelector('#empty:not([hidden])'); await page.waitForTimeout(300);
  await page.screenshot({ path: path.join(out, 'empty.png') });
  await b.close(); stop();
  if (errors.length) { console.error(errors.join('\n')); process.exit(1); }
  console.log('shots/ に保存しました: main.png merged.png move.png move-no.png narrow.png link.png file.png missing.png reader.png reader-none.png keys.png settings.png dialog.png repos.png deepseek.png empty.png');
})().catch((e) => { console.error(e); process.exit(1); });
