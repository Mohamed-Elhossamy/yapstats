import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
const require = createRequire(process.env.PW_MODULES || '/opt/npm-tools/node_modules/');
const { chromium } = require(process.env.PW_PACKAGE || 'playwright');
const browser = await chromium.launch({ executablePath: process.env.CHROME || '/usr/bin/google-chrome', args: ['--no-sandbox'] });
// The recap opens with the Group Chat Rewind intro and, for 3+ people, the quiz. Skip both. Hook screens are checked in rewind.mjs.
async function enterRecap(page) {
  await page.addStyleTag({ content: '#hook { display: none !important; }' });
  await page.click('#rewindSkip');
  if (await page.isVisible('#prediction')) await page.click('#guessClose'); await page.waitForSelector('html:not(.deck-waiting)', { state: 'attached' });
}
const errors = []; let n = 0; const ok = name => { n++; console.log('ok', name); };
const ctx = await browser.newContext({ viewport: { width: 390, height: 700 }, hasTouch: true, isMobile: true });
const page = await ctx.newPage(); page.on('pageerror', e => errors.push(String(e)));
await page.goto(`http://127.0.0.1:${process.env.QA_PORT || 8788}/`); await page.waitForTimeout(600);
assert.equal(await page.isVisible('#inApp'), false); ok('no in-app notice in a normal browser');
// phone order: upload button, then sample cards, then the paid offer
const order = await page.evaluate(() => ['pick', 'fan', 'fullOption'].map(id => Math.round(document.getElementById(id).getBoundingClientRect().top)));
assert.ok(order[0] < order[1] && order[1] < order[2], String(order)); ok('phone: sample cards sit between the upload button and the offer');
assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true); ok('landing has no sideways overflow');
// a file that is not a chat gives a readable error and stays on the landing page
await page.setInputFiles('#file', 'junk.txt'); await page.waitForSelector('#error:not([hidden])', { timeout: 15000 });
console.log('   error text:', await page.textContent('#error')); assert.equal(await page.isVisible('#hero'), true); ok('junk file: error shown on the landing page');
// first visit: the main button opens the guided export (home.mjs checks the steps); Instagram help jumps to the full guide
await page.click('#pick'); await page.waitForSelector('#guide[open]'); assert.match(await page.textContent('#guideTitle'), /Open your group chat/); ok('first visit: the main button opens the guided export');
await page.click('#guideStage .glink'); await page.waitForTimeout(800);
assert.ok(await page.evaluate(() => document.getElementById('guide').open && /Accounts Centre/.test(document.getElementById('guideTitle').textContent))); ok('"Instagram instead?" switches the guide to Instagram steps, no jump down the page');
await page.click('#guideBack'); await page.waitForTimeout(500);
// recap
await page.setInputFiles('#file', 'flat7-chat.txt'); await page.waitForSelector('#result:not([hidden])', { state: 'attached' }); await enterRecap(page); await page.waitForTimeout(2600);
assert.equal(await page.isVisible('#packCue'), false); ok('no price cue on the first card');
const total = await page.evaluate(() => document.getElementById('cards').children.length);
for (let i = 0; i < total - 4; i++) { await page.click('#next'); await page.waitForTimeout(430); }
assert.match(await page.textContent('#storyCount'), new RegExp(`^${total - 3} of ${total - 2}`)); assert.equal(await page.isVisible('#packCue'), true);
assert.equal((await page.textContent('#packCueText')).trim(), 'Get this card for 5 others too · £2.99'); ok('price cue appears on the free sample personal card');
// The locked teaser ("Who? That's in the Full recap.") comes last, right before the offer it points to.
await page.click('#next'); await page.waitForTimeout(430);
assert.match(await page.textContent('#storyCount'), new RegExp(`^${total - 2} of ${total - 2} — Someone’s actually funny`));
assert.equal((await page.textContent('#packCueText')).trim(), 'See who it is · £2.99'); ok('the teaser is the last card before the offer');
await page.click('#packCue'); await page.waitForTimeout(900);
assert.equal(await page.textContent('#storyCount'), 'Full recap'); assert.equal(await page.isVisible('#packCue'), false); ok('cue opens the offer slide');
assert.match(await page.textContent('#cards .pack-note'), /Polar/); assert.match(await page.textContent('#emailRecapTitle'), /£2\.99/); ok('offer names the payment company and the price');
// the offer is the true end: no card after it, and tapping its words does not skip anywhere
assert.equal(await page.isDisabled('#next'), true);
await page.click('#cards .slide--offer h3'); await page.waitForTimeout(600);
assert.equal(await page.textContent('#storyCount'), 'Full recap'); ok('the offer is the last slide');
// the finale comes just before the offer, with Send it to the chat and a way to start again
await page.click('#prev'); await page.waitForTimeout(600);
assert.equal(await page.textContent('#storyCount'), 'Group Chat Rewind'); assert.equal(await page.textContent('#send'), 'Send it to the chat');
assert.equal(await page.isVisible('#another'), true); await page.click('#another'); await page.waitForTimeout(400);
assert.equal(await page.isVisible('#hero'), true); assert.equal(await page.isVisible('#result'), false); ok('Recap another chat returns to upload');
// unlocked browser: no cue, no offer, all cards
await page.goto(`http://127.0.0.1:${process.env.QA_PORT || 8788}/`); await page.evaluate(async () => { const d = crypto.randomUUID(); localStorage.setItem('yapstats-device', d); localStorage.setItem('yapstats-licence', await (await fetch('/__test/licence?device=' + d)).text()); }); await page.reload(); await page.waitForTimeout(500); // needs node tools/qa/local-worker.mjs
await page.setInputFiles('#file', 'flat7-chat.txt'); await page.waitForSelector('#result:not([hidden])', { state: 'attached' }); await enterRecap(page); await page.waitForTimeout(2600);
const full = await page.evaluate(() => ({ slides: document.getElementById('cards').children.length, pack: !document.getElementById('pack').hidden, offer: !!document.querySelector('.slide--offer') }));
assert.ok(full.slides > total && !full.pack && !full.offer, JSON.stringify(full)); ok(`unlocked: ${full.slides} slides, no offer shown`);
await page.keyboard.press('End'); await page.focus('#cards'); await page.keyboard.press('End'); await page.waitForTimeout(900);
assert.equal(await page.isVisible('#packCue'), false); ok('unlocked: no price cue anywhere at the end');
await ctx.close(); await browser.close();
assert.deepEqual(errors, []); console.log(n, 'checks passed, 0 page errors');
