// Website polish shared with the app: sample chat, the loading cards, landing on the first new card after an unlock,
// and no TikTok wording on the website. Needs `node tools/qa/local-worker.mjs` running (it signs test licences).
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
const require = createRequire(process.env.PW_MODULES || '/opt/npm-tools/node_modules/');
const { chromium } = require(process.env.PW_PACKAGE || 'playwright');
const browser = await chromium.launch({ executablePath: process.env.CHROME || '/usr/bin/google-chrome', args: ['--no-sandbox'] });
const errors = []; let n = 0; const ok = name => { n++; console.log('ok', name); };
const ctx = await browser.newContext({ viewport: { width: 390, height: 780 }, hasTouch: true, isMobile: true });
const page = await ctx.newPage(); page.on('pageerror', e => errors.push(String(e)));
const site = `http://127.0.0.1:${process.env.QA_PORT || 8788}`;
// Store a licence for this browser, as the return from Polar would. Other open tabs pick it up through the storage event.
const unlockHere = async () => { const d = crypto.randomUUID(); localStorage.setItem('yapstats-device', d); localStorage.setItem('yapstats-licence', await (await fetch('/__test/licence?device=' + d)).text()); };
await page.goto(site + '/'); await page.waitForTimeout(700);

// TikTok import is app-only. The website may name TikTok only to point to the iPhone app (and in the disclaimer).
for (const path of ['/', '/about/', '/privacy/', '/terms/', '/export-whatsapp-chat/', '/export-instagram-messages/']) {
  const sub = await ctx.newPage(); await sub.goto(site + path);
  const rest = await sub.evaluate(() => {
    document.querySelectorAll('.app-note, .tiktok-guide.web-only, .foot p:first-child, a[href*="tiktok.com/@"]').forEach(el => el.remove());
    return document.body.innerText.replace('the TikTok, Instagram or Facebook in-app browser', ''); // the privacy page names the kinds of browser it counts
  });
  assert.doesNotMatch(rest, /tiktok/i, path); await sub.close();
}
ok('the website names TikTok only in the iPhone app note');
{
  const sub = await ctx.newPage(); await sub.goto(site + '/');
  assert.ok(await sub.isVisible('.app-note'), 'app note shows on the website');
  assert.match(await sub.innerText('.app-note'), /iPhone/);
  await sub.evaluate(() => document.documentElement.classList.add('is-app'));
  assert.ok(!(await sub.isVisible('.app-note')), 'app note hidden inside the app');
  await sub.close();
}
ok('the iPhone app note shows on the website and hides in the app');

await page.click('.start-sample');
for (let t = Date.now(); !(await page.evaluate(() => /\d/.test(document.querySelector('.loader-art span:last-child').dataset.count || ''))); await page.waitForTimeout(50))
  if (Date.now() - t > 5000) throw new Error('the loader never showed a count');
ok('loading screen counts the messages read on its front card');
await page.waitForSelector('#result:not([hidden])', { state: 'attached', timeout: 30000 });
await page.addStyleTag({ content: '#hook { display: none !important; }' });
await page.click('#rewindSkip'); if (await page.isVisible('#prediction')) await page.click('#guessClose'); await page.waitForSelector('html:not(.deck-waiting)', { state: 'attached' });
const free = Number((await page.textContent('#storyCount')).match(/^1 of (\d+)/)[1]);
assert.match(await page.evaluate(() => document.body.innerText), /Flat 12 \(sample\)/); ok(`the sample chat opens a ${free}-card recap`);
assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true); ok('recap has no sideways overflow');

// Paid in another tab while the recap is open: the new cards start where the free ones ended, not back at card 1.
await page.waitForTimeout(3200);
for (let i = 0; i < 3; i++) { await page.focus('#cards'); await page.keyboard.press('ArrowRight'); await page.waitForTimeout(700); }
assert.match(await page.textContent('#storyCount'), new RegExp(`^4 of ${free}\\b`));
const pay = await ctx.newPage(); await pay.goto(site + '/'); await pay.evaluate(unlockHere); await pay.waitForTimeout(400); await pay.close();
// The locked teaser and the sample personal card stand in for paid cards, so the first new card takes the teaser's place.
const teaser = await page.evaluate(() => [...document.querySelectorAll('#cards .slide img')].some(i => i.alt.startsWith('Someone’s actually funny')));
const landing = free - (teaser ? 1 : 0);
for (const end = Date.now() + 15000; ; await page.waitForTimeout(100)) {
  const [, at, of] = (await page.textContent('#storyCount')).match(/^(\d+) of (\d+)/) || [];
  if (Number(at) === landing && Number(of) > free) break;
  assert.ok(Date.now() < end, 'unlock did not land on the first new card');
}
const seen = await page.evaluate(() => document.querySelectorAll('#progress .seen').length);
assert.ok(seen >= 3, `seen ${seen}`); ok(`unlock mid-recap lands on the first new card (${(await page.textContent('#storyCount')).split(' — ')[0]}), earlier cards stay seen`);

assert.deepEqual(errors, []); ok('no page errors');
console.log(`${n} checks passed, ${errors.length} page errors`);
await browser.close();
