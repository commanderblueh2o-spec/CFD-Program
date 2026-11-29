// Headless check of the calibration tool ("Fit to a measurement" in the Compare settings tab):
// fit the dip speed of the hydrophilic catheter preset to a target dry film, apply it, and
// check that a normal run at the applied speed reproduces the target.
import { createRequire } from 'node:module';
import path from 'node:path';
const require = createRequire(import.meta.url);
let pw; try { pw = require('playwright'); } catch { pw = require('/opt/node22/lib/node_modules/playwright'); }
const out = process.argv[2] || '/tmp/shots';
const browser = await pw.chromium.launch({ args: ['--use-gl=swiftshader', '--enable-webgl', '--ignore-gpu-blocklist'] });
const page = await browser.newPage({ viewport: { width: 1600, height: 950 } });
const errors = [];
page.on('pageerror', (e) => errors.push(String(e))); page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
await page.goto('file://' + path.resolve(process.env.COATSIM_HTML || 'dist/coatsim.html'));
await page.selectOption('#preset', 'catheter_dip_hydrophilic');
await page.click('#tabs button[data-tab=sweep]');
await page.click('#sweepMode button[data-mode=fit]');
await page.waitForTimeout(200);
const sels = page.locator('#sweepForm select');
await sels.nth(0).selectOption('dryMean');
await sels.nth(1).selectOption('stage:0:speed');
const inputs = page.locator('#sweepForm input[type=number]');
const target = Number(process.env.FIT_TARGET || 0.9);
await inputs.nth(0).fill(String(target));
await inputs.nth(1).fill('0.3'); await inputs.nth(2).fill('10');
await page.click('#sweepForm button.btn.primary');
await page.waitForFunction(() => !document.querySelector('#run').disabled && document.querySelector('#fitApply, .fit-card.warn'), null, { timeout: 300000 });
await page.waitForTimeout(400);
await page.screenshot({ path: `${out}/fit.png` });
const card = await page.locator('#fitSummary').innerText();
console.log(card);
console.log(await page.locator('#sweepTable').innerText());
let fail = false;
if (!(await page.locator('#fitApply').count())) { console.log('FAIL: no fitted value'); fail = true; }
else {
  await page.click('#fitApply');
  await page.click('#run');
  await page.waitForFunction(() => !document.querySelector('#run').disabled && /Mean dry film|dry film/i.test(document.querySelector('#results')?.innerText || ''), null, { timeout: 300000 });
  await page.waitForTimeout(500);
  const dry = await page.evaluate(() => window.coatsimState?.result?.metrics?.dry?.mean ?? null);
  const txt = await page.locator('#results').innerText();
  console.log('after apply + run:', dry != null ? dry.toFixed(3) + ' µm' : txt.split('\n').slice(0, 6).join(' | '));
  if (dry != null && Math.abs(dry / target - 1) > 0.03) { console.log('FAIL: applied run is off the target'); fail = true; }
}
console.log('errors:', errors.length ? errors : 'none');
await browser.close();
if (fail || errors.length) process.exit(1);
