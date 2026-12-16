// Group Chat Rewind: the intro, hook screens, the finale's Send button and its share count, the yapstats.tech mark on
// every image, a two-person chat, and the main paths at 375px and on a desktop. Run after `node mkchat.mjs`.
import { createRequire } from 'node:module';
import { readFileSync, writeFileSync } from 'node:fs';
import assert from 'node:assert/strict';
const require = createRequire(process.env.PW_MODULES || '/opt/npm-tools/node_modules/');
const { chromium } = require(process.env.PW_PACKAGE || 'playwright');
const browser = await chromium.launch({ executablePath: process.env.CHROME || '/usr/bin/google-chrome', args: ['--no-sandbox'] });
// Gems (library.mjs) are revealed on the finale card, over its buttons. This suite taps those buttons, so every gem starts out earned and seen.
const plainContext = browser.newContext.bind(browser);
browser.newContext = async options => {
  const ctx = await plainContext(options);
  await ctx.addInitScript(() => { const all = ['first', 'three', 'big', 'crowd', 'shared', 'allcards', 'quiz', 'fave', 'friend', 'friends']; localStorage.setItem('yapstats-gems', JSON.stringify({ earned: Object.fromEntries(all.map(k => [k, 1])), shown: all, chats: [] })); });
  return ctx;
};
const SITE = `http://127.0.0.1:${process.env.QA_PORT || 8788}/`;
const errors = []; let n = 0; const ok = name => { n++; console.log('ok', name); };
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

// A made-up two-person chat across 2025 and 2026.
let seed = 11; const rnd = () => { seed = seed * 16807 % 2147483647; return seed / 2147483647; };
const duoLines = ['on my way', 'did you see the match', 'running late sorry', 'lol', 'what are we eating', 'pizza?', 'night 💤', 'haha same'];
const duo = []; const pad = v => String(v).padStart(2, '0');
for (let t = Date.UTC(2025, 9, 1, 9); t < Date.UTC(2026, 10, 30); t += (rnd() < .1 ? 20 : rnd() * .8) * 36e5) {
  const d = new Date(t);
  duo.push(`[${pad(d.getUTCDate())}/${pad(d.getUTCMonth() + 1)}/${d.getUTCFullYear()}, ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:00] ${rnd() < .55 ? 'Rae' : 'Tomasz'}: ${duoLines[Math.floor(rnd() * duoLines.length)]}`);
}
writeFileSync('duo-chat.txt', duo.join('\n') + '\n');

const bodies = file => [...new Set(readFileSync(file, 'utf8').split('\n').map(line => line.replace(/^\[[^\]]*\] [^:]*: /, '').trim()))]
  .filter(text => text.length >= 6);
const stageText = page => page.evaluate(() => { const r = document.getElementById('rewind'); return r.hidden || r.classList.contains('is-done') ? null : document.getElementById('rewindStage').innerText.replace(/\s+/g, ' ').trim(); });

// Watches the intro from upload to the end, keeping every screen it showed.
async function watchIntro(page, file) {
  const screens = [];
  await page.setInputFiles('#file', file);
  await page.waitForSelector('#rewind:not([hidden])', { timeout: 20000 });
  const started = Date.now();
  for (let text; (text = await stageText(page)) !== null; await wait(60)) {
    const same = text && screens.length && text.replace(/[\d,]+/g, '#') === screens.at(-1).replace(/[\d,]+/g, '#');
    if (same) screens[screens.length - 1] = text; // the count going up is one screen
    else if (text) screens.push(text);
    if (Date.now() - started > 15000) throw new Error('the intro never ended');
  }
  return { screens, ms: Date.now() - started };
}
// Every card image has "Made with yapstats.tech" at the bottom: ink in the band where it is drawn.
const markInk = page => page.evaluate(async () => {
  const urls = [...new Set([...document.querySelectorAll('#cards img.card')].map(img => img.dataset.real || img.src))]; // a hook card shows a plain face until its hook plays
  const counts = [];
  for (const url of urls) {
    const img = new Image(); img.src = url; await img.decode();
    const c = new OffscreenCanvas(1080, 1920).getContext('2d', { willReadFrequently: true }); c.drawImage(img, 0, 0);
    const bg = c.getImageData(40, 1840, 1, 1).data, band = c.getImageData(240, 1812, 600, 56).data;
    let ink = 0;
    for (let i = 0; i < band.length; i += 4) if (Math.abs(band[i] - bg[0]) + Math.abs(band[i + 1] - bg[1]) + Math.abs(band[i + 2] - bg[2]) > 90) ink++;
    counts.push(ink);
  }
  return counts;
});
const cardAlts = page => page.evaluate(() => [...document.querySelectorAll('#cards img.card')].map(img => img.alt));
const count = page => page.textContent('#storyCount');

// 1. A 3+ person chat from a file: the full intro, then the quiz, then hooks, then Send on the finale.
{
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  await ctx.addInitScript(() => { Object.defineProperty(Navigator.prototype, 'share', { value: undefined }); Object.defineProperty(Navigator.prototype, 'canShare', { value: undefined }); });
  const page = await ctx.newPage(); page.on('pageerror', e => errors.push(String(e)));
  const beacons = []; page.on('request', r => { if (r.url().includes('/e/')) beacons.push(`${r.method()} ${new URL(r.url()).pathname} ${r.postData() ?? ''}`.trim()); });
  await page.goto(SITE); await page.waitForTimeout(500);

  const { screens, ms } = await watchIntro(page, 'flat7-chat.txt');
  console.log('   intro:', screens.join(' | '), `(${ms} ms)`);
  assert.equal(screens[0], 'Hold on…');
  assert.ok(screens.some(s => /^We just read [\d,]+ messages on this device\. Nobody else saw them\.$/.test(s)));
  assert.ok(!screens.some(s => /-\d/.test(s)), 'the count never goes below 0');
  assert.ok(screens.some(s => /^Rewind to the very first message of 2026 \S.* \d{1,2}:\d\d[ap]m (Mon|Tue|Wed|Thu|Fri|Sat|Sun) \d{1,2} \w{3} 2026$/.test(s)), 'who and when');
  assert.equal(screens.at(-1), 'Before we show you anything… quick quiz 👀');
  ok('intro: Hold on, the message count, the first message of the year, then the quiz screen');
  assert.ok(ms <= 8400, `${ms} ms`); ok('intro lasts 8 seconds at most');
  for (const text of bodies('flat7-chat.txt')) assert.ok(!screens.some(s => s.includes(text)), text);
  ok('intro never shows what any message said');
  await page.waitForSelector('#prediction[open]', { timeout: 3000 }); ok('the quiz follows the intro');
  await page.click('#guessClose'); await page.waitForTimeout(400);
  assert.match(await count(page), /^1 of \d+/); ok('closing the quiz leaves you on card 1');

  // hook screens: one line before a few cards, the first time each is reached going forwards
  const hooks = [];
  const total = Number((await count(page)).match(/of (\d+)/)[1]);
  // a card with a hook must not be readable before its hook: it shows the card back (an inline SVG) while it slides in or peeks
  const veiled = await page.evaluate(() => [...document.querySelectorAll('#cards img.card')].filter(i => i.dataset.real).map(i => i.src.startsWith('data:image/svg+xml')));
  assert.ok(veiled.length >= 1 && veiled.every(Boolean), JSON.stringify(veiled)); ok(`${veiled.length} hook cards hidden behind the card back until their hook`);
  for (let i = 1; i < total; i++) {
    await page.click('#next'); await page.waitForTimeout(700); // hooks show once the card has landed
    if (await page.isVisible('#hook')) hooks.push((await page.textContent('#hook p')).trim() + (await page.isVisible('#hook .hook-go') ? ' [charge]' : ''));
  }
  console.log('   hooks:', hooks.join(' | '));
  // 4 one-line hooks at most, plus the swipe-1-2-3 charge on the top talker's own card (Top talkers' hook becomes a charge)
  const charges = hooks.filter(h => h.endsWith('[charge]')).length;
  assert.ok(hooks.length >= 1 && hooks.length <= 5 && charges >= 1 && charges <= 2, String(hooks)); ok(`${hooks.length} hook screens (${charges} charge reveals), 5 at most`);
  await page.focus('#cards'); await page.keyboard.press('Home'); await page.waitForTimeout(900);
  for (let i = 1; i < total; i++) { await page.click('#next'); await page.waitForTimeout(700); assert.equal(await page.isVisible('#hook'), false, `card ${i + 1}`); }
  assert.equal(await page.isVisible('#hook'), false); ok('hooks show once, not on the way back');

  for (let i = 0; i < 3 && (await count(page)) !== 'Group Chat Rewind'; i++) { await page.click('#next'); await page.waitForTimeout(500); }
  assert.equal(await count(page), 'Group Chat Rewind');
  const send = await page.$('#send'); const box = await send.boundingBox();
  assert.ok(box.y + box.height <= 844, `Send at ${box.y}`); ok('finale: Send it to the chat is on screen without scrolling');
  assert.equal(beacons.filter(b => b.includes('/e/share')).length, 0);
  const [download] = await Promise.all([page.waitForEvent('download'), page.click('#send')]);
  assert.equal(download.suggestedFilename(), 'yapstats-group-chat-rewind.png'); await page.waitForTimeout(400);
  assert.match(await page.textContent('#sendNote'), /Attach it in the group chat/); ok('without file sharing, Send downloads the finale image');
  await page.click('#send'); await page.waitForTimeout(400);
  const shares = beacons.filter(b => b.includes('/e/share'));
  assert.deepEqual(shares, ['POST /e/share']); ok('share step counted once, empty POST, nothing about the chat');

  const ink = await markInk(page);
  assert.ok(ink.length >= 10 && ink.every(v => v > 300), JSON.stringify(ink)); ok(`all ${ink.length} card images carry the yapstats.tech mark`);
  await ctx.close();
}

// 2. The sample chat counts no share, and Skip and taps work.
{
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  const page = await ctx.newPage(); page.on('pageerror', e => errors.push(String(e)));
  const beacons = []; page.on('request', r => { if (r.url().includes('/e/')) beacons.push(new URL(r.url()).pathname); });
  await page.goto(SITE); await page.waitForTimeout(500);
  await page.click('.start-sample'); await page.waitForSelector('#rewind:not([hidden])');
  await page.waitForTimeout(200); const first = await stageText(page);
  await page.click('#rewindStage'); await page.waitForTimeout(450); // the old screen leaves, then the next comes in
  assert.notEqual(await stageText(page), first); ok('a tap moves the intro on');
  await page.click('#rewindSkip'); await page.waitForTimeout(200);
  assert.equal(await stageText(page), null); ok('Skip ends the intro');
  await page.waitForSelector('#prediction[open]'); await page.click('#guessClose'); await page.waitForTimeout(300);
  await page.click('#next'); await page.waitForTimeout(600); await page.click('#openGallery'); await page.waitForSelector('#gallery:not([hidden])');
  const [one] = await Promise.all([page.waitForEvent('download'), page.click('.gallery-item a >> nth=0')]);
  assert.match(one.suggestedFilename(), /\.png$/); ok('sample: View all cards, save one card');
  assert.equal(beacons.filter(b => b === '/e/share').length, 0); ok('the sample chat never counts as a share');
  await ctx.close();
}

// 3. Reduced motion: the intro only fades.
{
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, reducedMotion: 'reduce' });
  const page = await ctx.newPage(); page.on('pageerror', e => errors.push(String(e)));
  await page.goto(SITE); await page.waitForTimeout(300);
  await page.setInputFiles('#file', 'flat7-chat.txt'); await page.waitForSelector('#rewind:not([hidden])');
  await page.waitForTimeout(1200);
  const frames = await page.evaluate(() => document.getAnimations().filter(a => a.effect?.target?.closest?.('#rewind'))
    .flatMap(a => a.effect.getKeyframes()).map(k => Object.keys(k).filter(p => !['offset', 'computedOffset', 'easing', 'composite'].includes(p)).join()));
  assert.ok(frames.length && frames.every(p => p === 'opacity'), JSON.stringify(frames)); ok('reduced motion: intro animations are fades only');
  await page.click('#rewindSkip');
  await ctx.close();
}

// 4. A two-person chat: no quiz, no "undefined", no NaN, no empty names, every image marked.
{
  const ctx = await browser.newContext({ viewport: { width: 375, height: 812 }, hasTouch: true, isMobile: true });
  const page = await ctx.newPage(); page.on('pageerror', e => errors.push(String(e)));
  await page.goto(SITE); await page.waitForTimeout(400);
  const { screens } = await watchIntro(page, 'duo-chat.txt');
  console.log('   intro:', screens.join(' | '));
  assert.equal(screens.length, 3); assert.ok(!screens.some(s => /quiz/.test(s))); await page.waitForTimeout(500);
  assert.equal(await page.isVisible('#prediction'), false); ok('two people: the intro skips the quiz screen and no quiz opens');
  const alts = await cardAlts(page);
  const words = [...screens, ...alts, await page.innerText('#result')].join('\n');
  assert.doesNotMatch(words, /undefined|NaN|null\b|Wrapped/); ok(`two people: ${alts.length} cards, no undefined, NaN or Wrapped`);
  const bad = alts.filter(a => !a.trim() || /(^|[,:] )[,.]|\s{2}/.test(a)); assert.deepEqual(bad, []); ok('two people: no empty names in card text');
  const ink = await markInk(page);
  assert.ok(ink.every(v => v > 300), JSON.stringify(ink)); ok('two people: every image carries the yapstats.tech mark');
  await ctx.close();
}

// 5. Landing at 375px and 390px, and the desktop: export steps and the sample link under the upload button, no scrolling.
for (const [width, height, mobile] of [[390, 844, true], [375, 812, true], [1280, 800, false]]) {
  const ctx = await browser.newContext({ viewport: { width, height }, hasTouch: mobile, isMobile: mobile });
  const page = await ctx.newPage(); page.on('pageerror', e => errors.push(String(e)));
  await page.goto(SITE); await page.waitForTimeout(700);
  const spots = await page.evaluate(() => ['label[for=file]', '.quick-guide summary', '.start-sample'].map(s => document.querySelector(s).getBoundingClientRect()).map(r => [Math.round(r.top), Math.round(r.bottom)]));
  // on a phone they stack; on a wide screen the export steps and the sample link share a row
  assert.ok(spots[0][1] <= spots[1][0] && spots[0][1] <= spots[2][0] && Math.max(spots[1][1], spots[2][1]) <= height, JSON.stringify(spots));
  ok(`${width}px: upload, then export steps, then the sample link, all above the fold`);
  if (!mobile) { assert.equal(await page.isVisible('#desktopNote'), true); ok('desktop: the on-a-computer hint is still there'); }
  if (!mobile) {
    await page.setInputFiles('#file', 'flat7-chat.txt'); await page.waitForSelector('#rewind:not([hidden])'); await page.keyboard.press('Escape');
    await page.waitForSelector('#prediction[open]'); await page.click('#guessClose');
    await page.waitForTimeout(500);
    const b = await (await page.$('#cards')).boundingBox(), y = b.y + b.height / 2;
    await page.mouse.move(b.x + b.width * .7, y); await page.mouse.down(); await page.mouse.move(b.x + b.width * .2, y, { steps: 8 }); await page.mouse.up(); await page.waitForTimeout(800);
    assert.match(await count(page), /^2 of \d+/); ok('desktop: Escape skips the intro, a drag turns the card');
    // Save all images appears once every card has been opened, so step through them all
    for (let i = 0; i < 30 && (await count(page)) !== 'Group Chat Rewind'; i++) { await page.click('#next'); await page.waitForTimeout(450); }
    await page.waitForSelector('#save:not([disabled])', { timeout: 3000 });
    const downloads = []; page.on('download', d => downloads.push(d.suggestedFilename()));
    await page.click('#save'); await page.waitForTimeout(250 * 16 + 800);
    assert.ok(downloads.length >= 10 && downloads.includes('yapstats-group-chat-rewind.png'), downloads.join()); ok(`desktop: Save all images downloads ${downloads.length} files`);
  }
  await ctx.close();
}

// No flash: from upload until the quiz closes, the cards are never painted, not even for one frame behind the intro
// (Safari can paint a frame Chrome skips, so the cards must be invisible, not just covered).
{
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  await ctx.addInitScript(() => {
    window.__frames = [];
    const tick = () => {
      const result = document.getElementById('result'), quiz = document.getElementById('prediction');
      if (result) window.__frames.push({ cards: !result.hidden && getComputedStyle(result).visibility !== 'hidden', quiz: !!quiz?.open, closed: !!window.__quizClosed });
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  const page = await ctx.newPage(); page.on('pageerror', e => errors.push(String(e)));
  await page.goto(SITE); await page.waitForTimeout(500);
  await page.setInputFiles('#file', 'flat7-chat.txt');
  await page.waitForSelector('#prediction[open]', { timeout: 20000 });
  await page.evaluate(() => { window.__quizClosed = true; });
  await page.click('#guessClose'); await page.waitForTimeout(900);
  const frames = await page.evaluate(() => window.__frames);
  assert.ok(frames.length > 100, `${frames.length} frames`);
  assert.equal(frames.filter(f => f.cards && !f.closed).length, 0);
  assert.ok(frames.at(-1).cards); ok(`no card painted in ${frames.filter(f => !f.closed).length} frames before the quiz closes, then they appear`);
  await ctx.close();
}

await browser.close();
assert.deepEqual(errors, []); console.log(n, 'checks passed, 0 page errors');
