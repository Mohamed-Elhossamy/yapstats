// Sound: made on the device (Web Audio), only after a tap, quiet moments only, and the off switch is remembered.
// Counts the oscillators and noise bursts the page starts; never listens to the audio itself.
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
const require = createRequire(process.env.PW_MODULES || '/opt/npm-tools/node_modules/');
const { chromium } = require(process.env.PW_PACKAGE || 'playwright');
const browser = await chromium.launch({ executablePath: process.env.CHROME || '/usr/bin/google-chrome', args: ['--no-sandbox'] });
const SITE = `http://127.0.0.1:${process.env.QA_PORT || 8788}/`;
const errors = []; let n = 0; const ok = name => { n++; console.log('ok', name); };
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
await ctx.addInitScript(() => {
  window.__audio = { contexts: 0, tones: 0, noises: 0 };
  const Real = window.AudioContext;
  window.AudioContext = class extends Real { constructor(...args) { super(...args); window.__audio.contexts++; } };
  const osc = Real.prototype.createOscillator, buf = Real.prototype.createBufferSource;
  Real.prototype.createOscillator = function () { window.__audio.tones++; return osc.call(this); };
  Real.prototype.createBufferSource = function () { window.__audio.noises++; return buf.call(this); };
});
const page = await ctx.newPage(); page.on('pageerror', e => errors.push(String(e)));
const requests = []; page.on('request', r => requests.push(new URL(r.url()).pathname));
const audio = () => page.evaluate(() => ({ ...window.__audio }));

await page.goto(SITE); await page.waitForTimeout(800);
assert.deepEqual(await audio(), { contexts: 0, tones: 0, noises: 0 }); ok('nothing is set up or played before a tap');

await page.tap('h1'); // a tap, as before choosing a file
await page.setInputFiles('#file', 'flat7-chat.txt'); await page.waitForSelector('#rewind:not([hidden])');
await page.waitForTimeout(5400); // Hold on, the count, the first message
const intro = await audio();
assert.equal(intro.contexts, 1);
assert.ok(intro.tones + intro.noises >= 10 && intro.noises >= 1, JSON.stringify(intro)); ok(`the intro plays its sounds (${intro.tones} tones, ${intro.noises} noise bursts)`);

await page.waitForSelector('#prediction[open]', { timeout: 6000 });
const before = await audio();
await page.click('#guessChoices button >> nth=0'); await page.waitForTimeout(200);
const answered = await audio(); assert.ok(answered.tones + answered.noises > before.tones + before.noises); ok('answering the quiz makes a sound');
await page.click('#guessClose'); await page.waitForTimeout(1500);

const swiped = await audio();
await page.focus('#cards'); await page.keyboard.press('ArrowRight'); await page.waitForTimeout(700);
assert.ok((await audio()).noises > swiped.noises); ok('turning a card makes a sound');

// off in Settings: silent from then on, and remembered
await page.click('#settings summary'); await page.waitForTimeout(200);
assert.equal((await page.textContent('.sound-setting.sound-toggle span')).trim(), 'Sounds on');
await page.click('.sound-setting.sound-toggle'); await page.waitForTimeout(150);
assert.equal((await page.textContent('.sound-setting.sound-toggle span')).trim(), 'Sounds off');
assert.equal(await page.evaluate(() => localStorage.getItem('yapstats-felt-sound')), 'off'); ok('Settings turns sounds off and remembers it');
await page.click('#settings summary');
const off = await audio();
for (let i = 0; i < 3; i++) { await page.focus('#cards'); await page.keyboard.press('ArrowRight'); await page.waitForTimeout(600); }
assert.deepEqual(await audio(), off); ok('with sounds off, nothing plays');

await page.reload(); await page.waitForTimeout(600);
await page.tap('h1'); await page.setInputFiles('#file', 'flat7-chat.txt'); await page.waitForSelector('#rewind:not([hidden])');
assert.equal(await page.getAttribute('#rewind .rewind-sound', 'aria-pressed'), 'false');
await page.waitForTimeout(2500);
assert.deepEqual(await audio(), { contexts: 0, tones: 0, noises: 0 }); ok('after a reload sounds stay off: no audio is even set up');
// the intro's speaker button turns them back on without moving the intro on
const screen = await page.evaluate(() => document.getElementById('rewindStage').innerText);
await page.tap('#rewind .rewind-sound'); await page.waitForTimeout(150);
assert.equal(await page.getAttribute('#rewind .rewind-sound', 'aria-pressed'), 'true');
assert.equal(await page.evaluate(() => document.getElementById('rewindStage').innerText), screen);
const enabled = await audio(); assert.ok(enabled.tones + enabled.noises > 0); ok('the intro speaker button turns sounds on, and the intro stays on its screen');

assert.ok(!requests.some(path => /\.(mp3|m4a|wav|ogg|aac)$/i.test(path))); ok('no audio files are downloaded');
await browser.close();
assert.deepEqual(errors, []); console.log(n, 'checks passed, 0 page errors');
