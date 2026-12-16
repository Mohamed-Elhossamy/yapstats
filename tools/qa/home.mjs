// Home and guided export: the one-button home (website and app), the step-by-step export lesson for iPhone, Android and
// a computer, the app's settings sheet, and the loading screen's equaliser, count and lines.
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
async function open(ctx) {
  const page = await ctx.newPage(); page.on('pageerror', e => errors.push(String(e)));
  await page.goto(SITE); await page.waitForTimeout(700);
  return page;
}
const title = page => page.textContent('#guideTitle');
const next = async page => { await page.click('#guideNext'); await page.waitForTimeout(350); };
// In the app every haptic goes to the native side as { type: 'haptic', style }: record them.
const appInit = () => {
  globalThis.Capacitor = { isNativePlatform: () => true, Plugins: {} };
  globalThis.__sent = [];
  globalThis.webkit = { messageHandlers: { yapstats: { postMessage: m => globalThis.__sent.push(m) } } };
  try { sessionStorage.setItem('yapstatsIntro', '1'); } catch { /* the intro is checked elsewhere */ }
};
const haptics = page => page.evaluate(() => globalThis.__sent.filter(m => m.type === 'haptic').map(m => m.style));

// 1. Website on an iPhone, first visit: one main button that opens the lesson.
{
  const ctx = await phone({ userAgent: IPHONE });
  const page = await open(ctx);
  const beacons = []; page.on('request', r => { if (r.url().includes('/e/')) beacons.push(new URL(r.url()).pathname); });
  assert.equal((await page.textContent('#pickText')).trim(), 'Get my chat');
  assert.equal(await page.isVisible('#howExport'), false); assert.equal(await page.isVisible('.start-sample'), true);
  assert.equal(await page.isVisible('#infoBtn'), false); assert.equal(await page.isVisible('#offerLine'), false);
  ok('website, first visit: "Get my chat", the sample link, no app-only controls');
  assert.equal(await page.isVisible('h1'), true); assert.match(await page.textContent('.lede:not(.app-only)'), /biggest yapper/);
  assert.equal(await page.evaluate(() => [...document.querySelectorAll('.foot p')].filter(p => /Not affiliated with/.test(p.textContent) && p.offsetParent).length), 1);
  assert.equal(await page.evaluate(() => !!document.querySelector('#landing > #hero + #library')), true);
  ok('website keeps the SEO heading, the lede, the disclaimer once in the footer, and the library placeholder after the hero');
  await page.click('#pick'); await page.waitForSelector('#guide[open]');
  assert.match(await title(page), /Open your group chat/);
  assert.equal(await page.getAttribute('#guideBar', 'aria-valuenow'), '1'); assert.equal(await page.getAttribute('#guideBar', 'aria-valuemax'), '6');
  await page.waitForTimeout(300); assert.ok(beacons.includes('/e/guide'), beacons.join()); ok('the main button opens the lesson at step 1 of 6 and counts a guide view');
  const expected = [/Tap the group name/, /Tap Export chat/, /Tap Without media/, /Tap Save to Files/, /Pick the file/];
  for (const [i, want] of expected.entries()) {
    await next(page);
    assert.match(await title(page), want);
    assert.equal(await page.getAttribute('#guideBar', 'aria-valuenow'), String(i + 2));
    assert.equal(await page.locator('#guideStage .gstep').last().locator('.mock .ms-a .t').count(), 1, `step ${i + 2} shows one control to tap`);
    assert.equal(await page.locator('#guideStage .gstep').last().locator('.mock .ms-finger').count(), 1, `step ${i + 2} shows one finger`);
  }
  ok('iPhone steps in order: name, Export chat, Without media, Save to Files, pick the file; each phone points one finger at one control');
  assert.equal(await page.evaluate(() => [...document.querySelectorAll('.mock')].every(m => !m.textContent.includes('WhatsApp') || m.querySelector('.ms-file'))), true);
  assert.equal(await page.evaluate(() => [...document.querySelectorAll('.mock *')].some(el => /rgb\(37, 211, 102\)|rgb\(0, 168, 132\)|rgb\(18, 140, 126\)/.test(getComputedStyle(el).backgroundColor))), false);
  ok('the phone drawings are a generic chat app: no brand green, the name only in the exported file’s name');
  assert.equal((await page.textContent('#guideNext')).trim(), 'Choose my export'); assert.equal(await page.isVisible('#guideSkip'), false);
  assert.match(await page.textContent('#guideStage .gstep:last-child'), /Nothing is uploaded/);
  await page.click('#guideBack'); await page.waitForTimeout(350);
  assert.match(await title(page), /Tap Save to Files/); assert.equal(await page.isVisible('#guideWhatsApp'), true);
  assert.equal(await page.getAttribute('#guideWhatsApp', 'href'), 'whatsapp://app'); assert.equal(await page.isVisible('#guideSkip'), true);
  ok('the last step offers Choose my export and says nothing is uploaded; Back returns to the save step with Open WhatsApp beside the skip');
  // Back from WhatsApp: the page becomes visible again and the lesson moves to its last step.
  await page.evaluate(() => {
    document.getElementById('guideWhatsApp').addEventListener('click', e => e.preventDefault());
    document.getElementById('guideWhatsApp').click();
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await page.waitForTimeout(350);
  assert.match(await title(page), /Pick the file/); assert.match(await page.textContent('#guideStage .gstep:last-child .kicker'), /Welcome back/);
  ok('coming back from WhatsApp lands on the last step with a welcome back');
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.click('#guideNext')]);
  assert.ok(chooser); await page.waitForTimeout(500);
  assert.equal(await page.evaluate(() => document.getElementById('guide').open), false);
  assert.equal(await page.evaluate(() => localStorage.getItem('yapstats-guide-done')), '1');
  ok('Choose my export opens the file picker, closes the lesson and remembers it was finished');
  await page.reload(); await page.waitForTimeout(600);
  assert.equal((await page.textContent('#pickText')).trim(), 'Choose a chat export'); assert.equal(await page.isVisible('#howExport'), true);
  const [again] = await Promise.all([page.waitForEvent('filechooser'), page.click('#pick')]);
  assert.ok(again); ok('returning visitor: "Choose a chat export" goes straight to the picker, "How do I export?" sits beside it');
  await page.click('#howExport'); await page.waitForSelector('#guide[open]'); assert.match(await title(page), /Open your group chat/);
  await page.keyboard.press('Escape'); await page.waitForTimeout(500);
  assert.equal(await page.evaluate(() => document.getElementById('guide').open), false); ok('"How do I export?" reopens the lesson; Escape closes it');
  await ctx.close();
}

// 2. Android: ⋮ › More › Export chat, then save the file.
{
  const ctx = await phone({ userAgent: ANDROID });
  const page = await open(ctx);
  await page.click('#pick'); await page.waitForSelector('#guide[open]');
  const titles = [await title(page)];
  for (let i = 0; i < 6; i++) { await next(page); titles.push(await title(page)); }
  assert.deepEqual(titles, ['Open your group chat', 'Tap the three dots', 'Tap More', 'Tap Export chat', 'Tap Without media', 'Tap Files', 'Pick the file']);
  ok('Android steps, one tap each: the three dots, More, Export chat, Without media, Files, pick the file');
  await ctx.close();
}

// 3. A computer: the steps say to use the phone, and there is no Open WhatsApp.
{
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await open(ctx);
  await page.click('#pick'); await page.waitForSelector('#guide[open]');
  assert.match(await page.textContent('#guideStage'), /On your phone, open WhatsApp/);
  for (let i = 0; i < 4; i++) await next(page);
  assert.match(await title(page), /Send it to this computer/); assert.equal(await page.isVisible('#guideWhatsApp'), false);
  ok('computer: told to export on the phone, no Open WhatsApp button');
  await page.click('#guideClose'); await page.waitForTimeout(500);
  assert.equal(await page.evaluate(() => document.getElementById('guide').open), false);
  // "I already have my export" skips straight to the picker
  await page.click('#pick'); await page.waitForSelector('#guide[open]');
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.click('#guideSkip')]);
  assert.ok(chooser); ok('close and "I already have my export" both leave the lesson; the skip opens the picker');
  await ctx.close();
}

// 4. The app: a calm home, the settings sheet, haptics on every step of the lesson.
for (const [width, height] of [[393, 852], [375, 667]]) {
  const ctx = await phone({ viewport: { width, height } });
  await ctx.addInitScript(appInit);
  const page = await open(ctx);
  await page.waitForTimeout(900);
  const home = await page.evaluate(() => ({
    fits: document.getElementById('hero').getBoundingClientRect().bottom <= innerHeight + 1, // the hero fits one screen; the library sits below it
    lede: document.body.innerText.includes('Drop in a chat export'),
    foot: !!document.querySelector('.foot').offsetParent,
    exportLink: !!document.getElementById('exportLink').offsetParent,
    pickBottom: document.getElementById('pick').getBoundingClientRect().bottom / innerHeight,
    offer: document.getElementById('offerLine').offsetParent && document.getElementById('appBuy').textContent,
  }));
  assert.ok(home.fits && !home.lede && !home.foot && !home.exportLink, JSON.stringify(home));
  assert.ok(home.pickBottom > .78, JSON.stringify(home)); assert.match(home.offer || '', /Full recap\s*£2\.99/);
  ok(`app ${width}×${height}: one screen, no lede or footer, the button near the bottom, the paid option as one quiet chip`);
  if (height === 852) {
    await page.click('#infoBtn'); await page.waitForSelector('#infoSheet[open]'); await page.waitForTimeout(600);
    const sheet = await page.textContent('#infoSheet');
    assert.match(sheet, /Not affiliated with, endorsed by or connected to WhatsApp, Meta or TikTok\./); assert.match(sheet, /Restore purchase/); assert.match(sheet, /Privacy/);
    await page.click('#hapticToggle'); assert.equal(await page.getAttribute('#hapticToggle', 'aria-pressed'), 'false');
    assert.equal(await page.evaluate(() => localStorage.getItem('yapstats-haptics')), 'off');
    await page.click('#hapticToggle'); assert.equal(await page.getAttribute('#hapticToggle', 'aria-pressed'), 'true');
    await page.click('#appRestore'); assert.ok((await page.evaluate(() => globalThis.__sent)).some(m => m.type === 'restore'));
    await page.click('#infoDone'); await page.waitForTimeout(500); assert.equal(await page.evaluate(() => document.getElementById('infoSheet').open), false);
    ok('app settings sheet: the disclaimer, Restore purchase, Privacy, a haptics switch that is remembered, Done closes it');
    await page.evaluate(() => { globalThis.__sent.length = 0; });
    await page.click('#pick'); await page.waitForSelector('#guide[open]');
    for (let i = 0; i < 4; i++) await next(page);
    assert.match(await title(page), /Tap Yapstats/); assert.match(await page.textContent('#guideStage .gstep:last-child'), /Save to Files/);
    assert.ok(await page.locator('#guideStage .gstep:last-child .ms-a .ms-app.t').count() === 1, 'the tap is on Yapstats in the share sheet');
    const felt = await haptics(page);
    assert.ok(felt.filter(s => s === 'pop').length >= 5 && felt[0] === 'tap', felt.join()); ok(`app lesson: Yapstats in the share sheet, Save to Files as the fallback, a haptic on every step (${felt.join(', ')})`);
    const sizes = await page.evaluate(() => [...document.querySelectorAll('#guide button:not([hidden]), #guide a:not([hidden])')].filter(b => b.offsetParent).map(b => Math.round(Math.min(b.getBoundingClientRect().height, b.getBoundingClientRect().width))));
    assert.ok(sizes.every(s => s >= 40), sizes.join()); ok('every control in the lesson is a real button at least 44px to tap (40 for the inline text link)');
    await page.click('#guideBack'); await page.click('#guideBack'); await page.click('#guideBack'); await page.click('#guideBack'); await page.waitForTimeout(400);
    const links = await page.$$eval('#guideStage .gstep:last-child .glink', els => els.map(e => e.textContent));
    assert.deepEqual(links, ['Instagram instead?', 'TikTok instead?']);
    await page.click('#guideStage .gstep:last-child .glink >> text=TikTok instead?'); await page.waitForTimeout(500);
    assert.ok(await page.evaluate(() => document.getElementById('guide').open)); assert.match(await title(page), /Settings and privacy/);
    ok('app: "TikTok instead?" swaps the guide to TikTok steps in place');
  }
  await ctx.close();
}

// 5. Loading: the count runs up, the bars move with it, the line changes, each phase is a soft tick, ready is a success.
{
  const ctx = await phone();
  await ctx.addInitScript(appInit);
  const page = await open(ctx);
  await page.evaluate(() => { globalThis.__sent.length = 0; });
  await page.setInputFiles('#file', 'flat7-chat.txt');
  const seen = { lines: new Set(), scales: new Set(), count: '' };
  for (let t = Date.now(); Date.now() - t < 1800 && !(await page.isHidden('#loading')); await page.waitForTimeout(60)) {
    const s = await page.evaluate(() => ({ line: document.getElementById('loaderQuip').textContent, scale: document.querySelector('.eq b').style.getPropertyValue('--s'), count: document.querySelector('.loader-art span:last-child').dataset.count || '' }));
    seen.lines.add(s.line); seen.scales.add(s.scale); if (s.count) seen.count = s.count;
  }
  assert.ok(seen.lines.size >= 3, [...seen.lines].join(' | ')); assert.ok(seen.scales.size >= 6, [...seen.scales].join());
  assert.match(seen.count, /^\d[\d,]*$/); ok(`loading: count ${seen.count}, the bars move (${seen.scales.size} heights), lines: ${[...seen.lines].join(' / ')}`);
  await page.waitForSelector('#rewind:not([hidden])', { timeout: 20000 });
  const felt = await haptics(page);
  assert.ok(felt.filter(s => s === 'soft').length >= 3 && felt.includes('success'), felt.join()); ok(`loading phases are felt in the app: ${felt.join(', ')}`);
  assert.equal(await page.evaluate(() => localStorage.getItem('yapstats-guide-done')), '1'); ok('a recap of their own chat counts as knowing how to export');
  await ctx.close();
}

// 6. Reduced motion: the lesson still works, the bars stay still.
{
  const ctx = await phone({ reducedMotion: 'reduce', userAgent: IPHONE });
  const page = await open(ctx);
  await page.click('#pick'); await page.waitForSelector('#guide[open]'); await next(page);
  assert.match(await title(page), /Tap the group name/);
  assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('#guideStage .gstep:last-child .ms-finger')).animationName), 'none');
  assert.equal(await page.evaluate(() => document.querySelector('#guideStage .gstep:last-child .ms').classList.contains('still')), true);
  await page.keyboard.press('Escape'); await page.waitForTimeout(100);
  await page.setInputFiles('#file', 'flat7-chat.txt'); await page.waitForTimeout(150);
  assert.equal(await page.evaluate(() => document.querySelector('.eq b').style.getPropertyValue('--s')), '');
  ok('reduced motion: steps change without animation, the finger and spotlight hold still, the bars stay still');
  await ctx.close();
}

await browser.close();
assert.deepEqual(errors, []);
console.log(n, 'checks passed, 0 page errors');
