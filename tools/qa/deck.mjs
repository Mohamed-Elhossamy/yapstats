// Deck & reveals: the card back and its flip, the swipe-1-2-3 charge reveal, the springy land and its haptics,
// "Swipe up (like TikTok)", the Haptics switch, and reduced motion. Run after `node mkchat.mjs`.
// SHOTS=<folder> also saves screenshots (card back, mid-charge, burst, vertical mode) at 2x.
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
const require = createRequire(process.env.PW_MODULES || '/opt/npm-tools/node_modules/');
const { chromium } = require(process.env.PW_PACKAGE || 'playwright');
const browser = await chromium.launch({ executablePath: process.env.CHROME || '/usr/bin/google-chrome', args: ['--no-sandbox'] });
const SITE = `http://127.0.0.1:${process.env.QA_PORT || 8788}/`;
const SHOTS = process.env.SHOTS;
const errors = []; let n = 0; const ok = name => { n++; console.log('ok', name); };
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

async function open(options = {}, { app = false, chat = 'flat7-chat.txt', storage = {} } = {}) {
  const ctx = await browser.newContext({ viewport: { width: 393, height: 852 }, hasTouch: true, isMobile: true, deviceScaleFactor: SHOTS ? 2 : 1, ...options });
  await ctx.addInitScript(([app, storage]) => {
    if (app) globalThis.Capacitor = { isNativePlatform: () => true, Plugins: {} };
    // What the app's native side is asked to do (haptics), and which cards the library would hear about.
    globalThis.__haptics = []; globalThis.__shown = [];
    globalThis.webkit = { messageHandlers: { yapstats: { postMessage: m => { if (m?.type === 'haptic') globalThis.__haptics.push(m.style); } } } };
    { let real; Object.defineProperty(globalThis, 'yapstatsCardShown', { configurable: true, get: () => index => { globalThis.__shown.push(index); real?.(index); }, set: fn => { real = fn; } }); } // records the call and still runs the page's own handler (the library)
    if (!sessionStorage.getItem('seeded')) { sessionStorage.setItem('seeded', '1'); for (const [k, v] of Object.entries(storage)) localStorage.setItem(k, v); }
  }, [app, storage]);
  const page = await ctx.newPage();
  page.on('pageerror', e => errors.push(String(e)));
  page.on('console', m => { if (m.type() === 'error' && !/404/.test(m.text())) errors.push(m.text()); });
  await page.goto(SITE);
  await page.setInputFiles('#file', chat);
  await page.waitForSelector('#rewind:not([hidden])', { timeout: 20000 });
  await page.click('#rewindSkip');
  await page.waitForTimeout(400);
  if (await page.isVisible('#prediction')) await page.click('#guessClose');
  await page.waitForSelector('html:not(.deck-waiting)', { state: 'attached' });
  await page.waitForTimeout(400);
  return page;
}
const count = page => page.textContent('#storyCount');
const next = page => page.$eval('#next', b => b.click()); // the app hides the arrows from sight (VoiceOver still has them)
const haptics = page => page.evaluate(() => globalThis.__haptics.splice(0));
const hookUp = page => page.evaluate(() => !document.getElementById('hook').hidden);
const shot = async (page, name) => { if (SHOTS) await page.screenshot({ path: `${SHOTS}/deck-${name}.png` }); };
// A swipe made with the pointer (mouse events are pointer events too): from one point to another over a few moves.
async function swipe(page, selector, dx, dy) {
  const b = await page.locator(selector).boundingBox();
  const x = b.x + b.width / 2, y = b.y + b.height * .6;
  await page.mouse.move(x, y); await page.mouse.down();
  await page.mouse.move(x + dx, y + dy, { steps: 6 }); await page.mouse.up();
}
// Every frame from now until `ms`: is the real card (not the back) showing, and how flat are the card and its back?
const watchFrames = (page, index, ms) => page.evaluate(([index, ms]) => new Promise(resolve => {
  const img = document.querySelectorAll('#cards .slide')[index].querySelector('img'), hook = document.getElementById('hook'), frames = [];
  const flat = el => { const t = getComputedStyle(el).transform; if (t === 'none') return 1; const m = new DOMMatrix(t); return Math.abs(m.m11); };
  const end = performance.now() + ms;
  (function frame() {
    frames.push({ real: !img.src.startsWith('data:'), back: !hook.hidden && getComputedStyle(hook).opacity > .05, img: flat(img), cover: hook.hidden ? 0 : flat(hook) });
    if (performance.now() < end) requestAnimationFrame(frame); else resolve(frames);
  })();
}), [index, ms]);

// 1. The app: card back, flip, charge reveal, haptics on every landing.
{
  const page = await open({}, { app: true });
  assert.match(await count(page), /^1 of \d+/);
  await haptics(page);
  // the card back: an inline SVG on the hooked cards until their hook plays
  const backs = await page.evaluate(() => [...document.querySelectorAll('#cards img.card')].filter(i => i.dataset.real).map(i => i.src.slice(0, 19)));
  assert.ok(backs.length >= 3 && backs.every(s => s === 'data:image/svg+xml,'), JSON.stringify(backs)); ok(`${backs.length} cards wait face down behind the Yapstats card back`);
  await next(page); await page.waitForTimeout(700);
  assert.match(await count(page), /^2 of/); assert.ok(await hookUp(page));
  assert.deepEqual(await haptics(page), ['soft']); ok('a card landing is a soft tap');
  const fit = await page.evaluate(() => { const a = document.getElementById('hook').getBoundingClientRect(), b = document.querySelectorAll('#cards .slide')[1].querySelector('img');
    const r = b.getBoundingClientRect(); return [a.left - r.left, a.top - r.top, a.width - r.width, a.height - r.height].map(v => Math.round(Math.abs(v))); });
  assert.ok(fit.every(v => v <= 1), JSON.stringify(fit)); ok('the card back sits exactly over its card');
  assert.equal(await page.evaluate(() => document.querySelectorAll('#cards .slide')[1].querySelector('img').src.startsWith('data:')), true); ok('under the back the card is still face down');
  await page.waitForTimeout(500); await shot(page, 'card-back');
  // tap: it flips early. The real card never shows while the back is still flat over it.
  const watching = watchFrames(page, 1, 1100);
  await page.locator('#hook p').click();
  const frames = await watching;
  const leaks = frames.filter(f => f.real && f.img > .15 && f.back && f.cover > .15);
  const before = frames.findIndex(f => f.real);
  assert.ok(before >= 0 && frames.slice(0, before).every(f => !f.real), 'real only after the flip starts');
  assert.deepEqual(leaks, []); assert.ok(frames.some(f => f.real && f.img < .3), 'the card turns in from edge-on');
  ok(`tap flips the back over: ${frames.length} frames, the real card never beside a flat back`);
  assert.equal(await hookUp(page), false); assert.equal(await page.evaluate(() => document.querySelectorAll('#cards .slide')[1].querySelector('img').src.startsWith('blob:')), true);
  assert.ok((await haptics(page)).includes('heavy')); ok('the flip lands heavy, and the real card is up');
  // a plain hook turns over by itself
  await next(page); await page.waitForTimeout(700);
  assert.match(await count(page), /^3 of \d+ — Top talkers/); assert.ok(await hookUp(page));
  assert.equal(await page.textContent('#hook p'), 'Who runs this chat?');
  assert.equal(await page.locator('#hook .hook-pips i').count(), 3); assert.equal(await page.textContent('#hook .hook-how'), 'Tap it 3 times');
  ok('Top talkers: "Who runs this chat?" on a chest, "Tap it 3 times", three pips');
  await page.waitForTimeout(2400); assert.ok(await hookUp(page)); ok('the charge waits for you (no timer)');
  await haptics(page);
  // three swipes up: pips, shake, then the burst
  await swipe(page, '#hook', 0, -140); await page.waitForTimeout(450);
  assert.equal(await page.locator('#hook .hook-pips i.on').count(), 1); assert.equal(await page.textContent('#hook .hook-how'), 'Again!');
  await swipe(page, '#hook', 0, -140); await page.waitForTimeout(140);
  await shot(page, 'mid-charge'); await page.waitForTimeout(300);
  assert.equal(await page.locator('#hook .hook-pips i.on').count(), 2); assert.ok(await hookUp(page)); assert.match(await count(page), /Top talkers/);
  assert.equal(await page.evaluate(() => document.querySelectorAll('#cards .slide')[2].querySelector('img').src.startsWith('data:')), true);
  ok('two swipes: two pips lit, still face down');
  await swipe(page, '#hook', 0, -140);
  await page.waitForSelector('.burst', { state: 'attached', timeout: 1500 });
  if (SHOTS) { // screenshots are slower than the burst: hold it at a moment worth seeing, then let it run on
    await page.evaluate(() => { for (const a of document.getAnimations()) { a.pause(); const t = a.effect.target;
      if (t.closest?.('.burst')) a.currentTime = 260; else if (t.matches?.('#cards img')) a.currentTime = a.effect.getTiming().delay + 170; } });
    await shot(page, 'burst');
    await page.evaluate(() => document.getAnimations().forEach(a => a.play()));
  }
  await page.waitForTimeout(1400);
  assert.equal(await hookUp(page), false); assert.match(await count(page), /Top talkers/);
  assert.equal(await page.evaluate(() => document.querySelectorAll('#cards .slide')[2].querySelector('img').src.startsWith('blob:')), true);
  await page.waitForSelector('.burst', { state: 'detached', timeout: 2500 });
  assert.deepEqual(await haptics(page), ['rigid', 'heavy', 'heavy', 'success']); ok('third swipe bursts into the card: rigid, heavy, heavy, success');
  // the personal card: charge again, and swiping sideways moves on (never a trap)
  for (let i = 0; i < 30 && !/Amara$/.test(await count(page)); i++) { await next(page); await page.waitForTimeout(450); }
  assert.match(await count(page), /Amara$/); await page.waitForTimeout(400);
  assert.equal(await page.textContent('#hook p'), 'Who’s the main character?'); ok('the top talker’s own card gets the charge too');
  const at = await count(page);
  await swipe(page, '#hook', -150, 0); await page.waitForTimeout(800);
  assert.notEqual(await count(page), at); assert.equal(await hookUp(page), false); ok('swiping sideways on a charge card moves on');
  await page.focus('#cards'); await page.keyboard.press('ArrowLeft'); await page.waitForTimeout(800);
  assert.equal(await count(page), at); assert.equal(await hookUp(page), false);
  assert.equal(await page.evaluate(() => document.querySelectorAll('#cards .slide:not([aria-hidden]) img')[0].src.startsWith('blob:')), true); ok('coming back shows the card face up, once per recap');
  // the finale lands with a success
  await page.keyboard.press('End'); await page.waitForTimeout(900);
  assert.equal(await count(page), 'Full recap'); // the offer is last; the finale sits just before it
  await page.keyboard.press('ArrowLeft'); await page.waitForTimeout(900);
  assert.equal(await count(page), 'Group Chat Rewind'); assert.equal((await haptics(page)).at(-1), 'success'); ok('the finale lands with a success');
  const shown = await page.evaluate(() => globalThis.__shown);
  assert.equal(shown[0], 0); assert.ok(shown.includes(2) && shown.at(-1) >= 10, JSON.stringify(shown)); ok('yapstatsCardShown(index) is called for every card shown');
  // Skip on a fresh recap: turns over without the burst
  await page.click('#settings summary'); await page.click('#settings summary');
  await page.locator('.year', { hasText: '2025' }).tap(); await page.waitForTimeout(1500);
  for (let i = 0; i < 4 && !/Top talkers/.test(await count(page)); i++) { await next(page); await page.waitForTimeout(700); }
  assert.ok(await hookUp(page)); await page.click('#hook .hook-skip'); await page.waitForTimeout(1100);
  assert.equal(await hookUp(page), false); assert.equal(await page.locator('.burst').count(), 0); ok('Skip turns it over, no burst');
  await page.context().close();
}

// 2. Keyboard: ↑ and Space charge; ← and → still move.
{
  const page = await open({ viewport: { width: 1280, height: 800 }, hasTouch: false, isMobile: false });
  await page.focus('#cards');
  for (let i = 0; i < 2; i++) { await page.keyboard.press('ArrowRight'); await page.waitForTimeout(700); }
  assert.match(await count(page), /Top talkers/); assert.ok(await hookUp(page));
  assert.equal(await page.evaluate(() => document.activeElement.className), 'hook-go hook-chest'); ok('keyboard: the chest takes focus');
  await page.keyboard.press('ArrowUp'); await page.waitForTimeout(450); await page.keyboard.press('Space'); await page.waitForTimeout(450);
  assert.equal(await page.locator('#hook .hook-pips i.on').count(), 2); await page.keyboard.press('ArrowUp'); await page.waitForTimeout(1600);
  assert.equal(await hookUp(page), false); assert.match(await count(page), /Top talkers/); ok('↑ and Space charge three times, then it bursts open');
  await page.keyboard.press('ArrowRight'); await page.waitForTimeout(700); assert.doesNotMatch(await count(page), /Top talkers/); ok('→ still moves on afterwards');
  await page.context().close();
}

// 3. Swipe up (like TikTok): the deck moves up and down, by drags, taps, keys and the wheel, and it is remembered.
{
  const page = await open();
  await page.click('#settings summary'); await page.waitForTimeout(200);
  assert.equal(await page.getAttribute('#swipeToggle', 'aria-pressed'), 'false'); ok('Swipe up is off by default');
  await page.click('#swipeToggle'); await page.click('#settings summary'); await page.waitForTimeout(300);
  assert.equal(await page.evaluate(() => document.getElementById('cards').classList.contains('vertical') && localStorage.getItem('yapstats-swipe')), 'up'); ok('Swipe up turns on and is stored');
  assert.match(await count(page), /^1 of/);
  const b = await page.locator('#cards').boundingBox();
  // a drag up follows the finger, the card leaving moves up, the next waits underneath
  await page.mouse.move(b.x + b.width / 2, b.y + b.height * .75); await page.mouse.down(); await page.mouse.move(b.x + b.width / 2, b.y + b.height * .7, { steps: 2 });
  await page.mouse.move(b.x + b.width / 2, b.y + b.height * .45, { steps: 5 });
  const mid = await page.evaluate(() => { const s = document.getElementById('cards'); return { y: s.deckY, h: s.clientHeight, t0: s.children[0].firstElementChild.style.transform, t1: s.children[1].firstElementChild.style.transform, left: s.scrollLeft }; });
  assert.ok(Math.abs(mid.y - b.height * .3) < 3, JSON.stringify(mid)); assert.match(mid.t0, /^translateY\(-/); assert.match(mid.t1, /^translateY\(.*scale/); assert.equal(mid.left, 0);
  ok('a drag up tracks the finger 1:1: the card leaving rises, the next waits underneath');
  await shot(page, 'vertical');
  await page.mouse.up(); await page.waitForTimeout(800);
  assert.match(await count(page), /^2 of/); ok('drag up goes to the next card');
  await page.waitForTimeout(2300); // let the hook on card 2 turn over
  await page.mouse.move(b.x + b.width / 2, b.y + b.height * .3); await page.mouse.down(); await page.mouse.move(b.x + b.width / 2, b.y + b.height * .32, { steps: 2 });
  await page.mouse.move(b.x + b.width / 2, b.y + b.height * .55, { steps: 5 }); await page.mouse.up(); await page.waitForTimeout(800);
  assert.match(await count(page), /^1 of/); ok('drag down goes back');
  await page.touchscreen.tap(b.x + b.width / 2, b.y + b.height * .8); await page.waitForTimeout(800);
  assert.match(await count(page), /^2 of/); ok('tap the bottom half goes on');
  await page.touchscreen.tap(b.x + b.width / 2, b.y + b.height * .2); await page.waitForTimeout(800);
  assert.match(await count(page), /^1 of/); ok('tap the top half goes back');
  await page.focus('#cards'); await page.keyboard.press('ArrowDown'); await page.waitForTimeout(800); assert.match(await count(page), /^2 of/);
  await page.keyboard.press('ArrowUp'); await page.waitForTimeout(800); assert.match(await count(page), /^1 of/); ok('↓ and ↑ move the deck');
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2); await page.mouse.wheel(0, 120); await page.waitForTimeout(800);
  assert.match(await count(page), /^2 of/); ok('a vertical wheel or trackpad swipe turns one card');
  const rest = await page.evaluate(() => { const s = document.getElementById('cards'); const i = 1; return { at: s.deckY === i * s.clientHeight, flat: s.children[i].firstElementChild.style.transform === '' }; });
  assert.deepEqual(rest, { at: true, flat: true }); ok('it lands exactly, card flat');
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true); ok('no sideways page overflow');
  // the charge in vertical mode: taps (a swipe up would move on)
  await page.waitForTimeout(2300); await page.keyboard.press('ArrowDown'); await page.waitForTimeout(800);
  assert.match(await count(page), /Top talkers/); assert.equal(await page.textContent('#hook .hook-how'), 'Tap it 3 times'); ok('vertical: the chest asks for 3 taps');
  for (let i = 0; i < 3; i++) { await page.locator('#hook .hook-go').click(); await page.waitForTimeout(450); }
  await page.waitForTimeout(1300); assert.equal(await hookUp(page), false); assert.match(await count(page), /Top talkers/); ok('vertical: three taps burst it open');
  await page.reload(); await page.waitForTimeout(400);
  assert.equal(await page.evaluate(() => document.getElementById('cards').classList.contains('vertical')), true); ok('Swipe up is remembered after a reload');
  await page.$eval('#swipeToggle', b => b.click()); // Settings sits on the recap screen; after a reload that is home
  assert.equal(await page.evaluate(() => !document.getElementById('cards').classList.contains('vertical') && localStorage.getItem('yapstats-swipe')), 'side'); ok('and turns off again');
  await page.context().close();
}

// 4. Haptics switch: remembered, and nothing is sent to the app while it is off.
{
  const page = await open({}, { app: true });
  await page.click('#settings summary'); await page.waitForTimeout(200);
  assert.equal(await page.isVisible('#hapticsToggle'), true); assert.equal(await page.getAttribute('#hapticsToggle', 'aria-pressed'), 'true');
  await page.click('#hapticsToggle');
  assert.equal(await page.getAttribute('#hapticsToggle', 'aria-pressed'), 'false'); assert.equal(await page.textContent('#hapticsToggle span'), 'Haptics off');
  assert.equal(await page.evaluate(() => localStorage.getItem('yapstats-haptics')), 'off'); ok('Haptics switch turns off and is stored');
  await page.click('#settings summary'); await haptics(page);
  await next(page); await page.waitForTimeout(700); await page.locator('#hook p').click(); await page.waitForTimeout(1000);
  assert.deepEqual(await haptics(page), []); ok('with Haptics off nothing buzzes');
  await page.reload(); await page.waitForTimeout(300);
  assert.equal(await page.getAttribute('#hapticsToggle', 'aria-pressed'), 'false'); ok('Haptics off is remembered');
  await page.evaluate(() => localStorage.setItem('yapstats-haptics', 'on'));
  await page.context().close();
}

// 5. Reduced motion: the back crossfades, no 3D turn, no confetti; the stacked deck crossfades too.
{
  const page = await open({ reducedMotion: 'reduce' }, { storage: { 'yapstats-swipe': 'up' } });
  assert.equal(await page.evaluate(() => document.getElementById('cards').classList.contains('vertical')), true);
  await page.keyboard.press('ArrowDown'); await page.focus('#cards'); await page.keyboard.press('ArrowDown'); await page.waitForTimeout(300);
  assert.match(await count(page), /^2 of/); assert.ok(await hookUp(page));
  const items = await page.evaluate(() => [...document.querySelectorAll('#cards .slide')].slice(0, 3).map(s => [s.firstElementChild.style.transform, s.firstElementChild.style.opacity]));
  assert.deepEqual(items, [['', '0'], ['', ''], ['', '0']]); ok('reduced motion: stacked cards only fade, never move');
  await page.locator('#hook p').click(); await page.waitForTimeout(80);
  const turning = await page.evaluate(() => document.querySelectorAll('#cards .slide')[1].querySelector('img').getAnimations().some(a => a.effect.getKeyframes().some(k => k.transform)));
  assert.equal(turning, false); await page.waitForTimeout(500); assert.equal(await hookUp(page), false); ok('reduced motion: the back crossfades away, no 3D turn');
  await page.focus('#cards'); await page.keyboard.press('ArrowDown'); await page.waitForTimeout(400);
  for (let i = 0; i < 3; i++) { await page.locator('#hook .hook-go').click(); await page.waitForTimeout(150); }
  assert.equal(await page.locator('.burst').count(), 0); await page.waitForTimeout(500); assert.equal(await hookUp(page), false); ok('reduced motion: the charge still opens, without confetti');
  await page.context().close();
}

await browser.close();
assert.deepEqual(errors, []); console.log(`\n${n} checks passed, 0 page errors`);
