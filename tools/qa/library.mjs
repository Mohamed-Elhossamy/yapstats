// Library: My chats (kept on the device, listed, sorted, reopened, removed), favourite cards, gems and their reveal,
// and invite links (?r= capture, the one {r} ping, the friend count). Needs the local worker: QA_PORT=<port> node local-worker.mjs
// SHOTS=<folder> also saves app-mode screenshots (home filled, a gem reveal, the favourites viewer) at 2x.
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
import { copyFile, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const require = createRequire(process.env.PW_MODULES || '/opt/npm-tools/node_modules/');
const { chromium } = require(process.env.PW_PACKAGE || 'playwright');
const base = `http://127.0.0.1:${process.env.QA_PORT || 8788}/`;
const browser = await chromium.launch({ executablePath: process.env.CHROME || '/usr/bin/google-chrome', args: ['--no-sandbox'] });
const errors = []; let n = 0; const ok = name => { n++; console.log('ok', name); };

// Test chats, all made up: Flat 7 (6 people, from mkchat.mjs), Big Talkers (3 people, 10,500 messages), The Crew (8 people).
const dir = await mkdtemp(join(tmpdir(), 'yapstats-library-'));
const files = { flat: join(dir, 'WhatsApp Chat with Flat 7.txt'), big: join(dir, 'WhatsApp Chat with Big Talkers.txt'), crew: join(dir, 'WhatsApp Chat with The Crew.txt') };
await copyFile(new URL('flat7-chat.txt', import.meta.url), files.flat);
const chat = (people, total, start) => Array.from({ length: total }, (_, i) => {
  const d = new Date(start + i * 47 * 60e3), pad = v => String(v).padStart(2, '0');
  return `[${pad(d.getUTCDate())}/${pad(d.getUTCMonth() + 1)}/${d.getUTCFullYear()}, ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:00] ${people[(i * 7 + (i >> 3)) % people.length]}: message number ${i} about the plan 😂`;
}).join('\n');
await writeFile(files.big, chat(['Rosa', 'Kwame', 'Lin'], 10500, Date.UTC(2025, 0, 2)));
await writeFile(files.crew, chat(['Ana', 'Ben', 'Cara', 'Dom', 'Eli', 'Fay', 'Gus', 'Hal'], 400, Date.UTC(2026, 2, 1)));

const ctxOptions = { viewport: { width: 393, height: 852 }, hasTouch: true, isMobile: true };
async function open(app = false, scale = 1) {
  const ctx = await browser.newContext({ ...ctxOptions, deviceScaleFactor: scale });
  if (app) await ctx.addInitScript(() => { globalThis.Capacitor = { isNativePlatform: () => true, Plugins: {} }; });
  const page = await ctx.newPage();
  const sent = [];
  page.on('pageerror', e => errors.push(String(e)));
  page.on('request', request => { if (request.method() !== 'GET' || request.url().includes('/e/')) sent.push({ method: request.method(), url: request.url(), body: request.postData() }); });
  // Watch for two full-screen sheets at once (never allowed) for the whole visit.
  await page.addInitScript(() => { setInterval(() => { if (document.querySelectorAll('dialog[open]').length > 1) globalThis.stackedSheets = true; }, 50); });
  await page.goto(base); await page.waitForTimeout(700);
  return { ctx, page, sent };
}
const count = (page, store) => page.evaluate(name => new Promise(resolve => {
  const request = indexedDB.open('yapstats-library');
  request.onsuccess = () => { const db = request.result; const all = db.transaction(name).objectStore(name).count(); all.onsuccess = () => { resolve(all.result); db.close(); }; };
}), store);
const gems = page => page.evaluate(() => JSON.parse(localStorage.getItem('yapstats-gems') || '{"earned":{}}'));
const revealOpen = page => page.evaluate(() => Boolean(document.querySelector('.gem-reveal:not(.rw-sheet)')?.open)); // .rw-sheet: the rewards screens (rewards.mjs)
const tiles = page => page.$$eval('.lib-name', names => names.map(name => name.textContent));
async function upload(page, file, { app = false } = {}) {
  await page.setInputFiles('#file', file);
  await page.waitForSelector('#result:not([hidden])', { state: 'attached', timeout: 30000 });
  await page.click('#rewindSkip');
  await page.waitForTimeout(500);
}
async function toFinale(page) {
  if (await page.isVisible('#prediction')) await page.click('#guessClose');
  await page.waitForSelector('html:not(.deck-waiting)', { state: 'attached' });
  await page.focus('#cards'); await page.keyboard.press('End');
  await page.waitForTimeout(700); if (await page.textContent('#storyCount') === 'Full recap') await page.keyboard.press('ArrowLeft'); // the finale sits just before the offer
}
async function takeGems(page) { // click through every gem in the reveal; returns their names
  const names = [];
  await page.waitForSelector('.gem-reveal[open]', { timeout: 6000 });
  // On a recap's last card the gems come out of its finish chest (rewards.mjs): open it with three taps first.
  if (await page.isVisible('.rw-sheet .rw-chest')) for (let i = 0; i < 3; i++) { await page.click('.rw-sheet .rw-chest'); await page.waitForTimeout(150); }
  await page.waitForSelector('.gem-reveal:not(.rw-sheet)[open]', { timeout: 6000 });
  while (await revealOpen(page)) { names.push(await page.textContent('#gemName')); await page.click('.gem-reveal:not(.rw-sheet) .gem-go'); await page.waitForTimeout(250); }
  await closeRewards(page);
  return names;
}
async function closeRewards(page) { // the chest's gem bar, then any card look the gems unlocked (rewards.mjs)
  for (let i = 0; i < 2; i++) {
    await page.waitForTimeout(i ? 2200 : 400);
    if (await page.isVisible('.rw-sheet[open]')) { await page.click('.rw-sheet .rw-x'); await page.waitForTimeout(400); }
  }
}
const home = async page => { await page.click('#brand'); await page.waitForTimeout(500); };

// 1. The sample chat keeps nothing and earns nothing.
{
  const { ctx, page } = await open();
  assert.equal(await page.isVisible('.lib-teaser'), true);
  const teaser = await page.evaluate(() => ({ library: document.getElementById('library').getBoundingClientRect().top, button: document.getElementById('pick').getBoundingClientRect().bottom }));
  assert.ok(teaser.button < 852 && teaser.library > teaser.button, JSON.stringify(teaser)); ok('first visit: one compact teaser under the start button, which stays on screen');
  await page.evaluate(() => document.querySelector('.sample-link').click());
  await page.waitForSelector('#result:not([hidden])', { state: 'attached', timeout: 20000 }); await page.click('#rewindSkip'); await toFinale(page);
  await page.evaluate(() => globalThis.yapstatsQuizDone({ score: 5, total: 5 }));
  await page.waitForTimeout(2200);
  assert.equal(await revealOpen(page), false); assert.equal(await count(page, 'chats'), 0); assert.deepEqual((await gems(page)).earned, {});
  await home(page); assert.equal(await page.isVisible('.lib-teaser'), true); ok('sample chat: nothing kept, no gems, still the teaser');
  await ctx.close();
}

// 2. Own chats: kept, listed, gems revealed at a calm moment only, once.
const A = await open();
{
  const { page } = A;
  await upload(page, files.flat);
  assert.equal(await revealOpen(page), false);
  if (await page.isVisible('#prediction')) {
    await page.evaluate(() => globalThis.yapstatsQuizDone({ score: 5, total: 5 })); await page.waitForTimeout(1600);
    assert.equal(await revealOpen(page), false); ok('no gem over the quiz');
  }
  if (await page.isVisible('#prediction')) await page.click('#guessClose');
  await page.waitForTimeout(1600);
  assert.equal(await revealOpen(page), false); ok('no gem on an ordinary card');
  assert.equal(await count(page, 'chats'), 1); assert.equal(await count(page, 'messages'), 1); ok('recap from a file is kept on the device');
  const cards = await page.evaluate(() => document.getElementById('progress').children.length);
  await page.evaluate(total => { for (let i = 0; i < total; i++) globalThis.yapstatsCardShown(i); }, cards);
  await toFinale(page);
  const first = await takeGems(page);
  assert.deepEqual(first.sort(), ['Completionist', 'First Yap', 'Full House', 'Mind Reader']); ok(`gems revealed one at a time on the finale: ${first.join(', ')}`);
  await home(page); await page.waitForTimeout(1600); assert.equal(await revealOpen(page), false);
  await page.reload(); await page.waitForTimeout(1800); assert.equal(await revealOpen(page), false); ok('each gem is revealed once, not again at home or after a reload');
  assert.deepEqual(await tiles(page), ['Flat 7']);
  assert.match(await page.textContent('.lib-open'), /5,599messages6 people · .+ leadsSept 2024 – Nov 2026/); ok('tile: name, messages, people, top talker, dates');
  await upload(page, files.big); await toFinale(page); assert.deepEqual(await takeGems(page), ['Ten Grand']);
  await home(page);
  await upload(page, files.crew); await toFinale(page); assert.deepEqual(await takeGems(page), ['Hat-trick']); ok('10,000-message and three-chat gems');
  await home(page);
  assert.deepEqual(await tiles(page), ['The Crew', 'Big Talkers', 'Flat 7']);
  await page.click('.lib-chip:nth-child(2)'); assert.deepEqual(await tiles(page), ['Big Talkers', 'Flat 7', 'The Crew']);
  await page.click('.lib-chip:nth-child(3)'); assert.deepEqual(await tiles(page), ['The Crew', 'Flat 7', 'Big Talkers']);
  await page.click('.lib-chip:nth-child(1)'); assert.deepEqual(await tiles(page), ['The Crew', 'Big Talkers', 'Flat 7']); ok('sort: newest, most messages, most people');
  await upload(page, files.flat); await toFinale(page); await page.waitForTimeout(2200); assert.equal(await revealOpen(page), false); await home(page);
  assert.equal(await count(page, 'chats'), 3); assert.equal((await tiles(page))[0], 'Flat 7'); ok('the same chat again replaces its old copy and moves to the front');

  // Reopen: straight to the cards, no intro or quiz; a rename is kept for next time.
  const sentBefore = A.sent.length;
  await page.click('.lib-open[aria-label^="Open Flat 7"]');
  await page.waitForSelector('#result:not([hidden])', { state: 'attached', timeout: 20000 }); await page.waitForTimeout(500);
  assert.equal(await page.isVisible('#rewind'), false); assert.equal(await page.isVisible('#prediction'), false);
  assert.equal(await page.textContent('#groupTitle'), 'Flat 7'); assert.ok(await page.evaluate(() => document.getElementById('cards').children.length > 8));
  ok('tap a tile: the recap reopens without the file, skipping intro and quiz');
  await page.click('#settings summary'); await page.click('#settings .names summary'); await page.fill('#name-group', 'Flat Seven'); await page.waitForTimeout(1200);
  await page.click('#settings summary'); await home(page);
  assert.equal((await tiles(page))[0], 'Flat Seven'); ok('a rename on a reopened chat is kept');
  assert.ok(!A.sent.slice(sentBefore).some(r => r.url.includes('/e/ref')), 'no referral ping without a link');

  // Favourites: the heart, the shelf, the viewer.
  await page.click('.lib-open[aria-label^="Open Flat Seven"]'); await page.waitForSelector('#result:not([hidden])', { state: 'attached' }); await page.waitForTimeout(600);
  await page.click('.story-fave'); await page.waitForTimeout(500);
  assert.equal(await page.getAttribute('.story-fave', 'aria-pressed'), 'true'); assert.equal(await count(page, 'faves'), 1);
  await page.click('.story-fave'); await page.waitForTimeout(400);
  assert.equal(await page.getAttribute('.story-fave', 'aria-pressed'), 'false'); assert.equal(await count(page, 'faves'), 0);
  await page.click('.story-fave'); await page.waitForTimeout(400);
  await page.click('#next'); await page.waitForTimeout(700); assert.equal(await page.getAttribute('.story-fave', 'aria-pressed'), 'false');
  await page.click('#prev'); await page.waitForTimeout(700); assert.equal(await page.getAttribute('.story-fave', 'aria-pressed'), 'true'); ok('heart toggles, is stored, and follows the card in front');
  await home(page);
  assert.deepEqual(await takeGems(page), ['Keeper']); ok('first favourite gem waits for home');
  assert.equal(await page.$$eval('.fave-thumb', items => items.length), 1);
  await page.click('.fave-thumb'); await page.waitForSelector('.fave-view[open]');
  assert.ok(await page.$eval('.fave-view img', img => img.complete && img.naturalWidth === 1080)); ok('shelf opens the full-size card in the viewer');
  await page.click('.fave-save'); await page.waitForTimeout(400);
  await page.click('.fave-unheart'); await page.waitForTimeout(400); assert.equal(await count(page, 'faves'), 0);
  await page.click('.fave-close'); await page.waitForTimeout(300);
  assert.equal(await page.$$eval('.fave-thumb', items => items.length), 0); ok('viewer: save, then un-favourite removes it from the shelf');
  assert.deepEqual(await takeGems(page), ['Town Crier']); ok('saving a favourite earns the share gem, shown after the viewer closes');

  // Remove one, then clear all, each with a second tap.
  await page.click('.lib-remove[aria-label="Remove Big Talkers"]'); assert.equal(await count(page, 'chats'), 3);
  await page.click('.lib-remove[aria-label="Remove Big Talkers"], .lib-remove.armed'); await page.waitForTimeout(300);
  assert.deepEqual((await tiles(page)).sort(), ['Flat Seven', 'The Crew']); assert.equal(await count(page, 'messages'), 2); ok('remove asks twice, then deletes the chat and its messages');
  await page.click('.lib-clear'); assert.equal(await count(page, 'chats'), 2); await page.click('.lib-clear'); await page.waitForTimeout(300);
  assert.equal(await count(page, 'chats'), 0); assert.equal(await count(page, 'messages'), 0); assert.equal(await page.isVisible('.lib-empty'), true);
  assert.equal(Object.keys((await gems(page)).earned).length, 8); ok('clear all empties My chats; gems stay');
}

// 3. Invites: the id, ?r= capture, one {r} ping with nothing else, the count and the friend gem.
{
  const id = await A.page.evaluate(() => localStorage.getItem('yapstats-ref'));
  assert.match(id, /^[a-z0-9]{12}$/); assert.equal(await A.page.inputValue('.invite-link'), `yapstats.tech/?r=${id}`); ok('every device has a random 12-character invite id in its link');
  await A.page.goto(`${base}?r=${id}`); await A.page.waitForTimeout(500);
  assert.equal(await A.page.evaluate(() => localStorage.getItem('yapstats-ref-from')), null); ok('a device opening its own link is not a referral');
  const B = await open();
  await B.page.goto(`${base}?r=${id}#sample`); await B.page.waitForTimeout(800);
  assert.equal(await B.page.evaluate(() => location.search), ''); assert.equal(await B.page.evaluate(() => localStorage.getItem('yapstats-ref-from')), id);
  ok('?r= is remembered and dropped from the address bar');
  await B.page.goto(base); await B.page.waitForTimeout(500);
  await upload(B.page, files.crew); await B.page.waitForTimeout(800); await home(B.page);
  await upload(B.page, files.big); await B.page.waitForTimeout(800);
  const pings = B.sent.filter(r => r.url.endsWith('/e/ref'));
  assert.equal(pings.length, 1); assert.equal(pings[0].method, 'POST'); assert.equal(pings[0].body, JSON.stringify({ r: id }));
  for (const request of B.sent) if (request !== pings[0]) assert.ok(!request.body, `${request.url} sent a body`);
  ok('one referral ping per device, its body only {"r":"…"}; no other request carries data');
  await B.ctx.close();
  await A.page.click('.invite-share'); await A.page.waitForTimeout(300);
  await A.page.reload(); await A.page.waitForTimeout(1500);
  assert.match(await A.page.textContent('.invite-friends'), /^1friend made a recap from your link$/);
  assert.deepEqual(await takeGems(A.page), ['Plus One']); ok('the inviter sees 1 friend and earns Plus One');
  assert.equal(await A.page.evaluate(() => globalThis.stackedSheets || false), false); ok('never two full-screen sheets at once');
  await A.ctx.close();
}

// 4. The app: 8 gems (no invite gems), the invite link, nothing sent anywhere.
{
  const C = await open(true);
  await C.page.waitForTimeout(1500);
  assert.equal(await C.page.$$eval('.gem-row button', items => items.length), 8);
  await upload(C.page, files.flat); await toFinale(C.page); await takeGems(C.page); await C.page.click('#backHome'); await C.page.waitForTimeout(600);
  assert.equal(await C.page.isVisible('.invite-link'), true); assert.equal(await C.page.isVisible('.invite-friends'), false);
  assert.ok(!C.sent.some(r => r.url.includes('/e/')), JSON.stringify(C.sent)); ok('app: invite link, no invite gems, no count, nothing sent');
  await C.ctx.close();
}

// 5. Gem art: real stones (lit facets, a table, a glint), frosted locked ones, ids that never clash, a landing burst.
{
  const D = await open(true);
  const { page } = D;
  await page.evaluate(() => { localStorage.setItem('yapstats-gems', JSON.stringify({ earned: { first: 1, three: 1, big: 1, crowd: 1, shared: 1, quiz: 1, fave: 1 }, shown: ['first', 'three', 'big', 'crowd', 'shared', 'quiz', 'fave'], chats: [] })); localStorage.setItem('yapstats-look', JSON.stringify({ pick: 'classic', seen: ['holo', 'midnight'] })); }); // looks already celebrated (rewards.mjs)
  await page.reload(); await page.waitForTimeout(1500);
  const art = await page.evaluate(() => {
    const cells = [...document.querySelectorAll('.gem-grid .gem-cell')];
    const ids = [...document.querySelectorAll('[id]')].map(node => node.id);
    const refs = [...document.querySelectorAll('.gem-svg *')].flatMap(node => ['fill', 'clip-path'].map(name => node.getAttribute(name)?.match(/url\(#(.+)\)/)?.[1]).filter(Boolean));
    return {
      earned: cells.filter(cell => cell.classList.contains('earned')).map(cell => ({ facets: cell.querySelectorAll('.gem-body polygon').length, table: cell.querySelectorAll('.gem-table').length, glint: cell.querySelectorAll('.gem-glint').length, fills: new Set([...cell.querySelectorAll('.gem-body polygon')].map(node => node.style.fill)).size })),
      locked: cells.filter(cell => cell.classList.contains('locked')).map(cell => ({ off: Boolean(cell.querySelector('.gem-svg.gem-off')), shine: cell.querySelectorAll('.gem-glint, .gem-twinkle, .gem-glow').length })),
      clash: ids.length - new Set(ids).size, missing: refs.filter(id => !document.getElementById(id)),
    };
  });
  assert.equal(art.earned.length, 7); assert.equal(art.locked.length, 1);
  for (const gem of art.earned) { assert.ok(gem.facets >= 12 && gem.table === 1 && gem.glint === 1 && gem.fills >= 6, JSON.stringify(gem)); }
  ok('earned gems: lit facets in several shades, a table and a glint');
  assert.deepEqual(art.locked, [{ off: true, shine: 0 }]); ok('locked gem: frosted, no glow, glint or twinkle');
  assert.equal(art.clash, 0); assert.deepEqual(art.missing, []); ok('every gem has its own gradient and clip ids, all found');
  await page.evaluate(() => { globalThis.burst = 0; new MutationObserver(list => { for (const m of list) for (const node of m.addedNodes) if (node.classList?.contains('gem-ring') || node.classList?.contains('gem-spark')) globalThis.burst++; }).observe(document.body, { childList: true, subtree: true }); });
  await page.click('.gem-cell.earned'); await page.waitForTimeout(700);
  assert.ok(await page.evaluate(() => globalThis.burst > 3)); await page.click('.gem-go'); await page.waitForTimeout(300); ok('opening a gem lands it with a ring and sparkles');
  await D.ctx.close();
  const R = await browser.newContext({ ...ctxOptions, reducedMotion: 'reduce' });
  await R.addInitScript(() => { globalThis.Capacitor = { isNativePlatform: () => true, Plugins: {} }; localStorage.setItem('yapstats-gems', JSON.stringify({ earned: { first: 1 }, shown: [], chats: [] })); });
  const quiet = await R.newPage(); quiet.on('pageerror', e => errors.push(String(e)));
  await quiet.goto(base); await quiet.waitForSelector('.gem-reveal:not(.rw-sheet)[open]', { timeout: 8000 }); await quiet.waitForTimeout(600);
  assert.equal(await quiet.$$eval('.gem-spark, .gem-ring', nodes => nodes.length), 0);
  assert.equal(await quiet.$eval('.gem-big .gem-glint', node => getComputedStyle(node).animationName), 'none'); ok('reduced motion: the gem fades in, no burst, no glint');
  await R.close();
}

// Screenshots for review (app mode, 2x).
if (process.env.SHOTS) {
  const S = await open(true, 2);
  const { page } = S;
  await page.waitForTimeout(1500);
  for (const file of [files.flat, files.big, files.crew]) {
    await upload(page, file); await toFinale(page);
    await page.waitForSelector('.gem-reveal[open]', { timeout: 6000 });
    if (file === files.big) { await page.waitForTimeout(1500); await page.screenshot({ path: join(process.env.SHOTS, 'library-gem-reveal.png') }); }
    while (await revealOpen(page)) { await page.click('.gem-reveal:not(.rw-sheet) .gem-go'); await page.waitForTimeout(250); }
    if (file === files.crew) {
      await page.keyboard.press('Home'); await page.waitForTimeout(600);
      for (const step of [1, 2, 1]) { for (let i = 0; i < step; i++) { await page.evaluate(() => document.getElementById('next').click()); await page.waitForTimeout(2300); } await page.click('.story-fave'); await page.waitForTimeout(300); }
    }
    await page.click('#backHome'); await page.waitForTimeout(700);
    while (await revealOpen(page)) { await page.click('.gem-reveal:not(.rw-sheet) .gem-go'); await page.waitForTimeout(250); }
  }
  await page.waitForTimeout(2500);
  while (await revealOpen(page)) { await page.click('.gem-reveal:not(.rw-sheet) .gem-go'); await page.waitForTimeout(250); }
  await page.evaluate(() => document.getElementById('library').scrollIntoView());
  await page.waitForTimeout(600);
  await page.screenshot({ path: join(process.env.SHOTS, 'library-home.png'), fullPage: true });
  await page.click('.fave-thumb'); await page.waitForTimeout(1000);
  await page.screenshot({ path: join(process.env.SHOTS, 'library-favourite.png') });
  await S.ctx.close();
  ok('screenshots saved');
}

await browser.close();
assert.deepEqual(errors, []); console.log(n, 'checks passed, 0 page errors');
