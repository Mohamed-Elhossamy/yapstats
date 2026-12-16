// The export guide, shown not told: every step is one action (a 2-5 word title, at most one short sentence under it),
// and a drawn phone plays the tap: camera in, spotlight, finger, ring, then the next screen. Covers iPhone, Android,
// a computer and the app, Open WhatsApp and the come-back, swipes, reduced motion, and the website's full guide films.
// Needs `node local-worker.mjs` (or any server of public/) on QA_PORT.
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
const require = createRequire(process.env.PW_MODULES || '/opt/npm-tools/node_modules/');
const { chromium } = require(process.env.PW_PACKAGE || 'playwright');
const browser = await chromium.launch({ executablePath: process.env.CHROME || '/usr/bin/google-chrome', args: ['--no-sandbox'] });
const SITE = `http://127.0.0.1:${process.env.QA_PORT || 8788}/`;
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1';
const ANDROID = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36';
const errors = []; let n = 0; const ok = name => { n++; console.log('ok', name); };
const phone = (extra = {}) => browser.newContext({ viewport: { width: 393, height: 852 }, hasTouch: true, isMobile: true, ...extra });
const appInit = () => {
  globalThis.Capacitor = { isNativePlatform: () => true, Plugins: {} };
  globalThis.__sent = [];
  globalThis.webkit = { messageHandlers: { yapstats: { postMessage: m => globalThis.__sent.push(m) } } };
  try { sessionStorage.setItem('yapstatsIntro', '1'); } catch { /* the intro is checked elsewhere */ }
};
async function open(ctx) {
  const page = await ctx.newPage(); page.on('pageerror', e => errors.push(String(e)));
  await page.goto(SITE); await page.waitForTimeout(700);
  await page.click('#pick'); await page.waitForSelector('#guide[open]'); await page.waitForTimeout(300);
  return page;
}
// What the current step shows: its words, and where the finger and the spotlight sit on the drawn screen.
const look = page => page.evaluate(() => {
  const step = document.querySelector('#guideStage .gstep:last-child'), ms = step.querySelector('.ms'), box = ms.getBoundingClientRect();
  const em = parseFloat(getComputedStyle(ms).fontSize) * box.width / ms.offsetWidth, v = name => parseFloat(ms.style.getPropertyValue(name)) * em;
  return {
    title: step.querySelector('h2').textContent, mark: step.querySelector('h2 mark')?.textContent || '',
    body: step.querySelector('.gbody')?.textContent || '', kicker: step.querySelector('.kicker').textContent,
    targets: ms.querySelectorAll('.ms-a .t').length, fingers: ms.querySelectorAll('.ms-finger').length, next: ms.querySelector('.ms-b')?.className || '',
    play: ms.classList.contains('play'), still: ms.classList.contains('still'),
    finger: [v('--px') / box.width, v('--py') / box.height], zoom: Number(ms.style.getPropertyValue('--z')),
    whatsapp: !!document.getElementById('guideWhatsApp').offsetParent && getComputedStyle(document.getElementById('guideWhatsApp')).visibility === 'visible',
    target: (t => (t.querySelector('b') || t).textContent.replace(/\s+/g, ' ').trim())(ms.querySelector('.ms-a .t')),
  };
});
const sentences = text => (text.match(/[.!?](\s|$)/g) || []).length;
async function walk(page, count) {
  const steps = [];
  for (let i = 0; i < count; i++) {
    steps.push(await look(page));
    if (i < count - 1) { await page.click('#guideNext'); await page.waitForTimeout(260); }
  }
  return steps;
}
function plain(steps, label) {
  for (const [i, s] of steps.entries()) {
    const words = s.title.trim().split(/\s+/).length;
    assert.ok(words >= 2 && words <= 5, `${label} step ${i + 1} title "${s.title}" is ${words} words`);
    assert.ok(sentences(s.body) <= 1 && s.body.length <= 60, `${label} step ${i + 1} body "${s.body}"`);
    assert.ok(s.mark && s.title.includes(s.mark), `${label} step ${i + 1} marks the thing to tap in its title`);
    assert.equal(s.targets, 1, `${label} step ${i + 1} has one control to tap`); assert.equal(s.fingers, 1);
    assert.ok(s.play && !s.still && s.zoom >= 1.25 && s.zoom <= 1.7, `${label} step ${i + 1} plays: ${JSON.stringify(s)}`);
    assert.ok(s.finger.every(f => f > .04 && f < .96), `${label} step ${i + 1}: once zoomed, the finger is still on screen (${s.finger})`);
    assert.match(s.next, /ms-b (push|up|pop|toast)/, `${label} step ${i + 1} shows what the tap opens`);
  }
}

// 1. iPhone website: six one-tap steps, Open WhatsApp under each one, the come-back lands on the next step.
{
  const ctx = await phone({ userAgent: IPHONE });
  const page = await open(ctx);
  const steps = await walk(page, 6);
  assert.deepEqual(steps.map(s => s.title), ['Open your group chat', 'Tap the group name', 'Tap Export chat', 'Tap Without media', 'Tap Save to Files', 'Pick the file']);
  assert.deepEqual(steps.map(s => s.kicker), ['Step 1 of 6', 'Step 2 of 6', 'Step 3 of 6', 'Step 4 of 6', 'Step 5 of 6', 'Last step']);
  plain(steps, 'iPhone');
  assert.deepEqual(steps.map(s => s.target), ['Flat 12', 'Flat 12', 'Export chat', 'Without media', 'Save to Files', 'WhatsApp Chat - Flat 12']);
  assert.ok(steps.slice(0, 5).every(s => s.whatsapp) && !steps[5].whatsapp, 'Open WhatsApp sits under every step but the last');
  assert.doesNotMatch(steps.map(s => s.body).join(' '), /driving|can’t open it/);
  ok('iPhone: 6 steps, each a 2-5 word action with at most one sentence, the control marked in the title and played on the phone');
  assert.equal(await page.evaluate(() => [...document.querySelectorAll('#guideBar i')].map(i => i.classList.contains('on')).join()), 'true,true,true,true,true,true');
  ok('the progress bar is one pill per step, all lit on the last step');
  // swipe back, then forward
  const swipe = (from, to) => page.evaluate(([a, b]) => {
    const stage = document.getElementById('guideStage'), t = x => [new Touch({ identifier: 1, target: stage, clientX: x, clientY: 400 })];
    stage.dispatchEvent(new TouchEvent('touchstart', { touches: t(a), changedTouches: t(a), bubbles: true }));
    stage.dispatchEvent(new TouchEvent('touchend', { touches: [], changedTouches: t(b), bubbles: true }));
  }, [from, to]);
  await swipe(100, 300); await page.waitForTimeout(250); assert.equal((await look(page)).title, 'Tap Save to Files');
  await swipe(300, 100); await page.waitForTimeout(250); assert.equal((await look(page)).title, 'Pick the file');
  await swipe(300, 100); await page.waitForTimeout(250); assert.equal(await page.evaluate(() => document.getElementById('guide').open), true, 'swiping on the last step never opens the picker');
  ok('swipe right goes back a step, swipe left goes forward, and stops at the last step');
  // Open WhatsApp from step 2, come back: step 3 says welcome back.
  for (let i = 0; i < 4; i++) { await page.click('#guideBack'); await page.waitForTimeout(150); }
  assert.equal((await look(page)).title, 'Tap the group name');
  await page.evaluate(() => {
    document.getElementById('guideWhatsApp').addEventListener('click', e => e.preventDefault());
    document.getElementById('guideWhatsApp').click();
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await page.waitForTimeout(300);
  const back = await look(page);
  assert.equal(back.title, 'Tap Export chat'); assert.equal(back.kicker, 'Welcome back');
  await page.click('#guideNext'); await page.waitForTimeout(250); assert.equal((await look(page)).kicker, 'Step 4 of 6');
  ok('Open WhatsApp on step 2, come back: step 3 is waiting with a welcome back; moving on drops it');
  assert.equal(await page.evaluate(() => [...document.querySelectorAll('.mock *')].some(el => /rgb\(37, 211, 102\)|rgb\(0, 168, 132\)|rgb\(18, 140, 126\)/.test(getComputedStyle(el).backgroundColor))), false);
  ok('the drawn phone is a generic chat app: no brand green');
  await ctx.close();
}

// 2. Android: seven steps, ⋮ › More › Export chat each on its own.
{
  const ctx = await phone({ userAgent: ANDROID });
  const page = await open(ctx);
  const steps = await walk(page, 7);
  assert.deepEqual(steps.map(s => s.title), ['Open your group chat', 'Tap the three dots', 'Tap More', 'Tap Export chat', 'Tap Without media', 'Tap Files', 'Pick the file']);
  plain(steps, 'Android');
  assert.equal(steps[1].target, ''); assert.ok(steps[1].finger[0] > .6 && steps[1].finger[1] < .36, `the finger goes to the top right: ${steps[1].finger}`);
  assert.deepEqual(steps.slice(2).map(s => s.target), ['More', 'Export chat', 'Without media', 'Files', 'WhatsApp Chat - Flat 12']);
  assert.equal(await page.locator('.ms.android').count() > 0, true);
  ok('Android: 7 one-tap steps (three dots, More, Export chat, Without media, Files), the finger on each control');
  await ctx.close();
}

// 3. A computer: do it on the phone, send the file over; no Open WhatsApp.
{
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await open(ctx);
  const steps = await walk(page, 6);
  assert.deepEqual(steps.map(s => s.title), ['Open your group chat', 'Tap the group name', 'Tap Export chat', 'Tap Without media', 'Send it to this computer', 'Pick the file']);
  plain(steps, 'computer');
  assert.match(steps[0].body, /On your phone/); assert.equal(steps[4].target, 'Mail'); assert.ok(steps.every(s => !s.whatsapp));
  assert.equal(await page.isVisible('#guideWhatsApp'), false);
  ok('computer: the same taps on the phone, then mail it over; no Open WhatsApp');
  await ctx.close();
}

// 4. The app: Yapstats in the share row, haptics on step changes, and the full guide screen plays too.
{
  const ctx = await phone();
  await ctx.addInitScript(appInit);
  const page = await open(ctx);
  await page.evaluate(() => { globalThis.__sent.length = 0; });
  const steps = await walk(page, 6);
  assert.equal(steps[4].title, 'Tap Yapstats'); assert.equal(steps[4].target, 'Yapstats'); assert.match(steps[4].body, /Save to Files/);
  assert.match(steps[4].next, /pop/); plain(steps, 'app');
  const felt = (await page.evaluate(() => globalThis.__sent)).filter(m => m.type === 'haptic').map(m => m.style);
  assert.ok(felt.filter(s => s === 'pop').length >= 5, felt.join()); ok(`app: Tap Yapstats, which opens Yapstats; each step change is felt (${felt.join(', ')})`);
  await page.click('#guideBack'); await page.waitForTimeout(200);
  await page.evaluate(() => { globalThis.__sent.length = 0; });
  await page.waitForTimeout(1800);
  assert.ok((await page.evaluate(() => globalThis.__sent)).some(m => m.type === 'haptic' && m.style === 'soft'), 'the finger’s first press is a soft tick');
  ok('the finger’s first press on a step is felt as one soft tick');
  for (let i = 0; i < 4; i++) { await page.click('#guideBack'); await page.waitForTimeout(150); }
  await page.click('#guideStage .gstep:last-child .glink >> text=Instagram instead?'); await page.waitForTimeout(700);
  assert.ok(await page.evaluate(() => document.getElementById('guide').open)); assert.match(await page.textContent('#guideTitle'), /Accounts Centre/);
  assert.equal(await page.getAttribute('#guideWhatsApp', 'href'), 'instagram://app');
  ok('app: "Instagram instead?" swaps the guide to Instagram steps in place, with Open Instagram');
  await page.click('#guideBack'); await page.waitForTimeout(400);
  await page.evaluate(() => document.getElementById('exportLink').click()); await page.waitForTimeout(700);
  const screen = await page.evaluate(() => ({
    hero: !!document.getElementById('hero').offsetParent,
    panels: [...document.querySelectorAll('.howto .panel[data-os]')].filter(p => p.offsetParent).map(p => p.dataset.os),
    playing: document.querySelector('.panel[data-os="ios"] .howto-film .ms')?.classList.contains('play'),
    fifth: document.querySelector('.panel[data-os="ios"] li:nth-child(5)').innerText,
  }));
  assert.deepEqual(screen.panels, ['ios']); assert.equal(screen.hero, false); assert.equal(screen.playing, true); assert.match(screen.fifth, /Yapstats/);
  ok('app full guide: the home hero steps aside, only the iPhone panel, its film playing, step 5 says Yapstats');
  await ctx.close();
}

// 5. Website full guide: each phone panel plays its film beside its list; tap a step to play it; it moves on by itself.
{
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await ctx.newPage(); page.on('pageerror', e => errors.push(String(e)));
  await page.goto(SITE); await page.waitForTimeout(500);
  const counts = await page.evaluate(() => [...document.querySelectorAll('.howto .panel[data-os]')].map(p => [p.dataset.os, p.querySelectorAll('li').length, p.querySelectorAll('li button.howto-step').length, !!p.querySelector('.howto-film .mock')]));
  assert.deepEqual(counts, [['ios', 6, 6, true], ['android', 7, 7, true]]);
  await page.evaluate(() => document.getElementById('export-guide').scrollIntoView()); await page.waitForTimeout(600);
  const state = () => page.evaluate(() => [...document.querySelectorAll('.howto .panel[data-os]')].map(p => ({ on: [...p.querySelectorAll('li')].findIndex(li => li.classList.contains('on')), play: p.querySelector('.howto-film .ms').classList.contains('play') })));
  assert.deepEqual(await state(), [{ on: 0, play: true }, { on: 0, play: true }]);
  await page.click('.panel[data-os="android"] li:nth-child(3) button'); await page.waitForTimeout(300);
  assert.equal((await state())[1].on, 2);
  assert.equal(await page.textContent('.panel[data-os="android"] .howto-film .ms-a .t'), 'More');
  assert.equal(await page.getAttribute('.panel[data-os="android"] li:nth-child(3) button', 'aria-current'), 'step');
  ok('website guide: an iPhone film with 6 steps and an Android film with 7, playing on screen; tapping "Tap More" plays the More tap');
  await page.waitForTimeout(5800);
  assert.equal((await state())[1].on, 3); ok('the film moves on to the next step by itself after one loop');
  await page.evaluate(() => scrollTo(0, 0)); await page.waitForTimeout(400);
  assert.deepEqual((await state()).map(s => s.play), [false, false]); ok('off screen, the films stop');
  await ctx.close();
}

// 6. Reduced motion: the same frame, still: lit control, spotlight, finger; no autoplay on the website.
{
  const ctx = await phone({ reducedMotion: 'reduce', userAgent: ANDROID });
  const page = await open(ctx);
  await page.click('#guideNext'); await page.waitForTimeout(300);
  const s = await look(page);
  assert.ok(s.still && !s.play, JSON.stringify(s));
  const frame = await page.evaluate(() => {
    const ms = document.querySelector('#guideStage .gstep:last-child .ms');
    return { spot: getComputedStyle(ms.querySelector('.ms-spot')).opacity, finger: getComputedStyle(ms.querySelector('.ms-finger')).opacity, moving: ms.getAnimations({ subtree: true }).length };
  });
  assert.deepEqual(frame, { spot: '1', finger: '1', moving: 0 });
  await page.keyboard.press('Escape'); await page.waitForTimeout(200);
  await page.evaluate(() => document.getElementById('export-guide').scrollIntoView()); await page.waitForTimeout(400);
  await page.click('.panel[data-os="android"] li:nth-child(2) button'); await page.waitForTimeout(5800);
  assert.equal(await page.evaluate(() => [...document.querySelectorAll('.panel[data-os="android"] li')].findIndex(li => li.classList.contains('on'))), 1);
  ok('reduced motion: a still frame (spotlight and finger on the control, nothing moving), and the website films wait for a tap');
  await ctx.close();
}

await browser.close();
assert.deepEqual(errors, []);
console.log(n, 'checks passed, 0 page errors');
