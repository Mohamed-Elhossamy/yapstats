// Rewards: the three quests on each recap, the finish chest at the last card (3 taps, gems out of it, the bar to the next
// card look), card looks unlocked by gems (Holo at 3) and the chooser, the gold chest after a purchase only, the sample
// earning nothing, and reduced motion. Needs the local worker: QA_PORT=<port> node local-worker.mjs (it signs test licences).
// SHOTS=<folder> also saves app-mode screenshots at 2x.
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
const require = createRequire(process.env.PW_MODULES || '/opt/npm-tools/node_modules/');
const { chromium } = require(process.env.PW_PACKAGE || 'playwright');
const browser = await chromium.launch({ executablePath: process.env.CHROME || '/usr/bin/google-chrome', args: ['--no-sandbox'] });
const site = `http://127.0.0.1:${process.env.QA_PORT || 8788}`;
const SHOTS = process.env.SHOTS;
const errors = []; let n = 0; const ok = name => { n++; console.log('ok', name); };
const chat = new URL('flat7-chat.txt', import.meta.url).pathname; // 6 people: earns First Yap and Full House

async function open({ app = false, motion = 'no-preference', storage = {}, scale = 1 } = {}) {
  const ctx = await browser.newContext({ viewport: { width: 393, height: 852 }, hasTouch: true, isMobile: true, deviceScaleFactor: SHOTS ? 2 : scale, reducedMotion: motion });
  await ctx.addInitScript(([app, storage]) => {
    if (app) globalThis.Capacitor = { isNativePlatform: () => true, Plugins: {} };
    if (!sessionStorage.getItem('seeded')) { sessionStorage.setItem('seeded', '1'); for (const [k, v] of Object.entries(storage)) localStorage.setItem(k, v); }
    setInterval(() => { if (document.querySelectorAll('dialog[open]').length > 1) globalThis.stackedSheets = true; }, 50);
  }, [app, storage]);
  const page = await ctx.newPage();
  page.on('pageerror', e => errors.push(String(e)));
  await page.goto(site + '/'); await page.waitForTimeout(700);
  return { ctx, page };
}
async function upload(page) {
  await page.setInputFiles('#file', chat);
  await page.waitForSelector('#rewind:not([hidden])', { timeout: 20000 });
  await page.click('#rewindSkip'); await page.waitForTimeout(400);
  if (await page.isVisible('#prediction')) await page.click('#guessClose');
  await page.waitForSelector('html:not(.deck-waiting)', { state: 'attached' });
  await page.addStyleTag({ content: '#hook { display: none !important; }' });
  await page.waitForTimeout(300);
}
const shot = async (page, name) => { if (SHOTS) await page.screenshot({ path: `${SHOTS}/rewards-${name}.png` }); };
const quests = page => page.evaluate(() => JSON.parse(localStorage.getItem('yapstats-quests') || '{}'));
const sheetMode = page => page.evaluate(() => { const d = document.querySelector('.rw-sheet'); return d?.open ? d.dataset.mode : null; });
const toEnd = async page => { await page.focus('#cards'); for (let i = 0; i < 40; i++) { await page.keyboard.press('ArrowRight'); await page.waitForTimeout(60); }
  if (await page.textContent('#storyCount') === 'Full recap') { await page.keyboard.press('ArrowLeft'); await page.waitForTimeout(700); } }; // the finale sits just before the offer
async function openChest(page) {
  for (let i = 1; i <= 3; i++) {
    await page.click('.rw-sheet .rw-chest');
    assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('.rw-sheet')).getPropertyValue('--charge').trim()), String(i));
    await page.waitForTimeout(250);
  }
}
async function takeGems(page) {
  const names = [];
  await page.waitForSelector('.gem-reveal:not(.rw-sheet)[open]', { timeout: 6000 });
  while (await page.evaluate(() => Boolean(document.querySelector('.gem-reveal:not(.rw-sheet)')?.open))) { names.push(await page.textContent('#gemName')); await page.click('.gem-reveal:not(.rw-sheet) .gem-go'); await page.waitForTimeout(250); }
  return names;
}
const cardPixels = page => page.evaluate(async () => { // the first card's drawn image, a few points sampled
  const img = new Image(); const shown = document.querySelector('#cards .slide img'); img.src = shown.dataset.real || shown.src; await img.decode(); const bmp = img;
  const c = new OffscreenCanvas(108, 192), g = c.getContext('2d'); g.drawImage(bmp, 0, 0, 108, 192);
  return Array.from(g.getImageData(0, 0, 108, 192).data.filter((_, i) => i % 97 === 0));
});

// 1. Quests: the strip, a tick with a toast, kept per chat; the finish chest at the last card; gems come out of it.
{
  const { ctx, page } = await open({ storage: { 'yapstats-gems': JSON.stringify({ earned: { quiz: 1, fave: 2 }, shown: ['quiz', 'fave'], chats: [] }) } });
  await upload(page);
  assert.equal(await page.locator('.rw-strip .rw-pip').count(), 3);
  assert.equal(await page.locator('.rw-strip .rw-pip.done').count(), 0);
  assert.match(await page.getAttribute('.rw-strip', 'aria-label'), /0 of 3 done/); ok('quest strip: three pips by the progress bar, none done yet');
  await page.click('#shareCard'); await page.waitForTimeout(500);
  assert.equal(await page.locator('.rw-strip .rw-pip.done').count(), 1);
  assert.match(await page.textContent('.rw-toast'), /Quest done: card shared/);
  assert.equal(Object.values(await quests(page))[0]?.share > 0, true); ok('sharing a card ticks its quest with a toast, kept on this device');
  await shot(page, 'quest-strip');
  await toEnd(page);
  await page.waitForSelector('.rw-sheet[open]', { timeout: 8000 });
  assert.equal(await sheetMode(page), 'finish');
  assert.equal(await page.evaluate(() => Boolean(document.querySelector('.gem-reveal:not(.rw-sheet)')?.open)), false);
  await page.waitForTimeout(2400);
  assert.equal(await page.locator('.rw-q').count(), 3);
  assert.equal(await page.locator('.rw-q.done').count(), 2); // every card seen, and the share
  assert.match(await page.textContent('.rw-q:not(.done)'), /Prove it/); assert.equal(await page.locator('.rw-q:not(.done) .rw-qgo').count(), 1);
  assert.equal(await page.locator('.rw-qmeter i.on').count(), 2); ok('the last card opens "Recap complete": done quests lit, the missing one says how; the gems wait inside');
  await shot(page, 'finish-before');
  await openChest(page);
  const found = await takeGems(page);
  assert.deepEqual(found.sort(), ['Completionist', 'First Yap', 'Full House', 'Town Crier'].sort(), found.join());
  await page.waitForSelector('.rw-sheet[data-mode="progress"][open]', { timeout: 6000 });
  await page.waitForTimeout(1200);
  assert.match(await page.textContent('.rw-sheet .gem-kicker'), /\+4 gems from this chest/);
  assert.equal(await page.locator('.rw-sheet .rw-track .rw-marks li').count(), 3);
  assert.match(await page.textContent('.rw-sheet .rw-line'), /more gems? to unlock Gold cards/); ok('three taps open the chest: its gems are revealed, then the bar fills towards the next look');
  await shot(page, 'finish-after');
  // 6 gems: Holo and Midnight both unlocked. The progress screen waits for the reader, then the newest is celebrated, with the other named.
  await page.waitForTimeout(1500);
  assert.equal(await page.getAttribute('.rw-sheet', 'data-mode'), 'progress');
  assert.equal((await page.textContent('.rw-sheet .gem-go')).trim(), 'See Midnight cards');
  await page.click('.rw-sheet .gem-go');
  await page.waitForSelector('.rw-sheet[data-mode="look"][open] .rw-look-card img', { timeout: 6000 });
  assert.match(await page.textContent('#rwTitle'), /Midnight cards/); assert.match(await page.textContent('.rw-sheet .gem-how'), /Holo unlocked too/);
  ok('an unlock gets its own celebration, with a real card in the new look');
  const before = await cardPixels(page);
  await page.click('.rw-sheet .gem-go'); await page.waitForTimeout(400);
  for (const end = Date.now() + 8000; !(await page.evaluate(() => !document.getElementById('viewer').classList.contains('updating'))); await page.waitForTimeout(100)) assert.ok(Date.now() < end);
  await page.waitForTimeout(400);
  const after = await cardPixels(page);
  const changed = before.filter((v, i) => Math.abs(v - after[i]) > 30).length;
  assert.ok(changed > before.length / 4, `${changed} of ${before.length}`);
  assert.equal(JSON.parse(await page.evaluate(() => localStorage.getItem('yapstats-look'))).pick, 'midnight');
  assert.match(await page.textContent('#storyCount'), /Group Chat Rewind/); ok('"Use Midnight" redraws the cards in it (the pixels change) and stays on the same card');
  // The strip reopens the screen: the chest is open now, once per recap.
  assert.equal((Object.values(await quests(page))[0]).chest > 0, true);
  await page.click('.rw-strip'); await page.waitForTimeout(500);
  assert.equal(await sheetMode(page), 'finish'); assert.equal(await page.locator('.rw-sheet .rw-chest').count(), 0);
  await page.click('.rw-sheet .rw-x'); await page.waitForTimeout(400); ok('the strip reopens the quests; the chest opens once per recap');
  assert.equal(await page.evaluate(() => Boolean(globalThis.stackedSheets)), false); ok('never two full-screen sheets at once');
  // The chooser: picked look, locked ones say how many more gems. It persists.
  await page.click('#settings summary'); await page.waitForTimeout(300);
  assert.equal(await page.getAttribute('#settings .rw-opt[data-look="midnight"]', 'aria-checked'), 'true');
  assert.equal(await page.getAttribute('#settings .rw-opt[data-look="holo"]', 'aria-checked'), 'false');
  assert.match(await page.textContent('#settings .rw-opt[data-look="gold"] small'), /4 more/);
  assert.equal(await page.evaluate(() => document.querySelector('#settings .rw-opt[data-look="gold"]').classList.contains('locked')), true); ok('Card look in Settings: Holo and Midnight unlocked, Gold locked with "4 more"');
  await page.click('#settings .rw-opt[data-look="gold"]'); await page.waitForTimeout(300);
  assert.equal(JSON.parse(await page.evaluate(() => localStorage.getItem('yapstats-look'))).pick, 'midnight'); ok('a locked look cannot be picked');
  await shot(page, 'look-chooser');
  await page.click('#settings .rw-opt[data-look="holo"]'); await page.waitForTimeout(1500);
  await page.reload(); await page.waitForTimeout(900);
  assert.equal(await page.evaluate(() => document.documentElement.dataset.look), 'holo');
  assert.equal(await page.locator('.lib-open .rw-tile-chest').count(), 0); ok('the look is kept after a reload; an opened chest leaves the library tile');
  await ctx.close();
}

// 2. Unlock at 3 gems from nothing: Holo shows in the chooser; Midnight stays locked. A kept chat with its chest shut shows it.
{
  const { ctx, page } = await open({ app: true, storage: { 'yapstats-gems': JSON.stringify({ earned: { quiz: 1 }, shown: ['quiz'], chats: [] }) } });
  await upload(page);
  await page.click('#backHome'); await page.waitForTimeout(800);
  assert.equal(await page.locator('.lib-open .rw-tile-chest').count(), 1); ok('library: a recap whose chest is still shut shows a chest on its tile');
  assert.match(await page.textContent('.rw-home-line'), /Every gem moves the bar/); ok('home: the gem cabinet says what gems unlock');
  // The gems were held for the chest, so they reveal at home; then the Holo unlock is celebrated.
  await takeGems(page);
  await page.waitForSelector('.rw-sheet[data-mode="look"][open]', { timeout: 8000 });
  assert.match(await page.textContent('#rwTitle'), /Holo cards/);
  await page.waitForTimeout(1200); await shot(page, 'unlock-holo');
  await page.click('.rw-sheet .rw-later'); await page.waitForTimeout(400);
  await page.click('#infoBtn'); await page.waitForTimeout(600);
  assert.equal(await page.evaluate(() => document.querySelector('#infoSheet .rw-opt[data-look="holo"]').classList.contains('locked')), false);
  assert.equal(await page.evaluate(() => document.querySelector('#infoSheet .rw-opt[data-look="midnight"]').classList.contains('locked')), true);
  assert.equal(await page.getAttribute('#infoSheet .rw-opt[data-look="classic"]', 'aria-checked'), 'true'); ok('3 gems: Holo is unlocked in the app settings sheet, Midnight is not, Classic stays on until picked');
  await ctx.close();
}

// 3. The sample: the strip as a demo, nothing kept, no chest, no gems.
{
  const { ctx, page } = await open();
  await page.evaluate(() => document.querySelector('.sample-link, .start-sample')?.click());
  await page.waitForSelector('#result:not([hidden])', { state: 'attached', timeout: 20000 });
  await page.click('#rewindSkip'); if (await page.isVisible('#prediction')) await page.click('#guessClose');
  await page.waitForSelector('html:not(.deck-waiting)', { state: 'attached' });
  await page.click('#shareCard'); await page.waitForTimeout(400);
  assert.equal(await page.locator('.rw-strip .rw-pip.done').count(), 1);
  // The quest list from the strip: each quest still to do has a Go button that takes you there.
  await page.click('.rw-strip'); await page.waitForSelector('.rw-sheet[open] .rw-q', { timeout: 4000 }); await page.waitForTimeout(1800);
  assert.equal(await page.locator('.rw-sheet .rw-qgo').count(), 2); assert.equal(await page.locator('.rw-sheet .rw-demo .gem-go').count(), 1);
  await page.click('.rw-q:has-text("See every card") .rw-qgo'); await page.waitForTimeout(900);
  assert.equal(await sheetMode(page), null); assert.match(await page.textContent('#storyCount'), /^2 of /); ok('sample quest list: Go buttons, and "See every card" takes you to the first card not seen yet');
  await toEnd(page); await page.waitForTimeout(2600);
  assert.equal(await sheetMode(page), null);
  assert.deepEqual(await quests(page), {}); assert.equal(await page.evaluate(() => localStorage.getItem('yapstats-gems')), null);
  ok('sample: quests tick as a demo, but nothing is kept, no chest opens and no gem is earned');
  // 4. Paid: only after a real purchase (a licence arriving while the recap is open), never before.
  assert.equal(await page.locator('.rw-sheet[data-mode="paid"]').count(), 0);
  const pay = await ctx.newPage(); await pay.goto(site + '/');
  await pay.evaluate(async () => { const d = crypto.randomUUID(); localStorage.setItem('yapstats-device', d); localStorage.setItem('yapstats-licence', await (await fetch('/__test/licence?device=' + d)).text()); });
  await pay.close();
  await page.waitForSelector('.rw-sheet[data-mode="paid"][open]', { timeout: 15000 });
  await page.waitForTimeout(1400); await shot(page, 'paid-chest');
  await openChest(page); await page.waitForTimeout(1800);
  assert.equal(await page.locator('.rw-fan img').count(), 5);
  assert.match(await page.textContent('#rwTitle'), /\d+ new cards/); await shot(page, 'paid-open');
  const first = await page.evaluate(() => document.querySelector('#storyCount').textContent);
  await page.click('.rw-sheet .gem-go'); await page.waitForTimeout(500);
  assert.equal(await sheetMode(page), null); assert.equal(await page.textContent('#storyCount'), first);
  assert.doesNotMatch(first, /^1 of/); ok('after a purchase: a gold chest, 3 taps, 5 new cards fan out, then the deck is on the first new card');
  await page.reload(); await page.waitForTimeout(800);
  await page.evaluate(() => document.querySelector('.sample-link, .start-sample')?.click());
  await page.waitForSelector('#result:not([hidden])', { state: 'attached', timeout: 20000 }); await page.waitForTimeout(2500);
  assert.equal(await page.locator('.rw-sheet[data-mode="paid"][open]').count(), 0); ok('already paid before the recap opened: no chest (only right after a purchase)');
  await ctx.close();
}

// 5. The app: a purchase answer from StoreKit opens the gold chest; Skip goes straight to the new cards. Reduced motion.
{
  const { ctx, page } = await open({ app: true, motion: 'reduce' });
  await upload(page);
  await page.evaluate(() => globalThis.yapstatsPurchase({ owned: false }));
  await page.waitForTimeout(600);
  assert.equal(await sheetMode(page), null);
  await page.evaluate(() => globalThis.yapstatsPurchase({ owned: true }));
  await page.waitForSelector('.rw-sheet[data-mode="paid"][open]', { timeout: 10000 });
  await page.click('.rw-sheet .rw-skip'); await page.waitForTimeout(300);
  assert.equal(await sheetMode(page), null); ok('app: the gold chest opens only after a purchase, and Skip skips it');
  await toEnd(page);
  await page.waitForSelector('.rw-sheet[data-mode="finish"][open]', { timeout: 8000 });
  await openChest(page);
  await takeGems(page);
  await page.waitForSelector('.rw-sheet[data-mode="progress"][open]', { timeout: 6000 });
  assert.equal(await page.evaluate(() => document.querySelector('.rw-sheet .rw-fill').getAnimations().length), 0); ok('reduced motion: the chest still opens with 3 taps, the bar is set without animating');
  await ctx.close();
}

assert.deepEqual(errors, []); ok('no page errors');
console.log(`${n} checks passed, ${errors.length} page errors`);
await browser.close();
