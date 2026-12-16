// Card art: renders the whole Full recap deck for tools/qa/flat7-chat.txt and checks every card image.
// Needs `QA_PORT=<port> node local-worker.mjs` running (it signs test licences) and `node mkchat.mjs` run first.
// `SHOTS=<folder> node cards.mjs` also saves a contact sheet of every card and three close-ups there.
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import assert from 'node:assert/strict';
const require = createRequire(process.env.PW_MODULES || '/opt/npm-tools/node_modules/');
const { chromium } = require(process.env.PW_PACKAGE || 'playwright');
const browser = await chromium.launch({ executablePath: process.env.CHROME || '/usr/bin/google-chrome', args: ['--no-sandbox'] });
const errors = []; let n = 0; const ok = name => { n++; console.log('ok', name); };
const site = `http://127.0.0.1:${process.env.QA_PORT || 8788}`;

// The deck for flat7-chat.txt, in order. Card art may change; which cards exist, their order and their words may not.
const TITLES = ['Messages sent', 'The day the chat lost it', 'Top talkers', 'Busiest hour', 'Favourite emojis', 'Most-used words',
  'Chat status', 'Your chat texts like it’s…', 'Group awards', 'Most laughed at 💀', 'Left on delivered 🫥', 'What you lot talk about',
  'Fastest replier', 'Longest streak', 'Power duo', 'The squad', 'Texting twins', 'Where your chat lives', 'Then vs now',
  'First & last word', 'Chat starter', 'Double texter', 'Message eraser', 'Slowest replier', 'Night owl', 'Biggest laugher',
  'Question asker', 'Longest monologue', 'The receipt', 'Amara', 'Bilal K', 'Chloe', 'Dev', 'Finn', 'Ellie-Mae'];
// sha256 of every card's alt text joined with newlines, recorded before the card art redesign (Dec 2026).
const ALT_HASH = 'ce137be2e9f45ca7b198427a9857f3df3a807ed23d21e6a5218d3175ebd3dae7';
// Cards whose biggest drawn text must be their headline number (the brag stays the largest thing on the card).
const NUMBER_LEADS = ['Messages sent', 'The day the chat lost it', 'Top talkers', 'Favourite emojis', 'Longest streak',
  'Most laughed at 💀', 'Left on delivered 🫥', 'Fastest replier', 'Power duo', 'Chat starter', 'Double texter', 'Message eraser',
  'Slowest replier', 'Night owl', 'Biggest laugher', 'Question asker', 'Longest monologue', 'Amara', 'Bilal K', 'Chloe', 'Dev', 'Finn', 'Ellie-Mae'];

const ctx = await browser.newContext({ viewport: { width: 393, height: 852 }, hasTouch: true, isMobile: true });
// Record what each 1080×1920 card draws: every fillText string with its font size, and the time from the background fill
// (the first thing frame() draws) to toBlob (the PNG encode, which is not counted).
await ctx.addInitScript(() => {
  const P = CanvasRenderingContext2D.prototype, fillRect = P.fillRect, fillText = P.fillText, toBlob = HTMLCanvasElement.prototype.toBlob;
  globalThis.__cards = [];
  let current = null;
  P.fillRect = function (x, y, w, h) {
    if (this.canvas.width === 1080 && x === 0 && y === 0 && w === 1080 && h === 1920) {
      current = { start: performance.now(), texts: [] }; globalThis.__cards.push(current);
    }
    return fillRect.apply(this, arguments);
  };
  P.fillText = function (value) {
    if (current && this.canvas.width === 1080) current.texts.push({ value: String(value), size: parseFloat(this.font.match(/(\d+(?:\.\d+)?)px/)?.[1] || 0) });
    return fillText.apply(this, arguments);
  };
  HTMLCanvasElement.prototype.toBlob = function () {
    if (current && this.width === 1080 && !current.ms) current.ms = performance.now() - current.start;
    return toBlob.apply(this, arguments);
  };
});
const page = await ctx.newPage(); page.on('pageerror', e => errors.push(String(e)));
page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
await page.goto(site + '/');
await page.evaluate(async () => { const d = crypto.randomUUID(); localStorage.setItem('yapstats-device', d); localStorage.setItem('yapstats-licence', await (await fetch('/__test/licence?device=' + d)).text()); });
await page.reload(); await page.waitForTimeout(500);
await page.evaluate(() => { globalThis.__cards.length = 0; });
await page.setInputFiles('#file', 'flat7-chat.txt'); await page.waitForSelector('#result:not([hidden])', { state: 'attached' });
await page.addStyleTag({ content: '#hook { display: none !important; }' });
await page.click('#rewindSkip'); if (await page.isVisible('#prediction')) await page.click('#guessClose');
await page.waitForSelector('html:not(.deck-waiting)', { state: 'attached' });
for (const end = Date.now() + 20000; ; await page.waitForTimeout(200)) {
  const ready = await page.evaluate(() => { const imgs = [...document.querySelectorAll('#cards img.card')]; return imgs.length > 30 && imgs.every(i => (i.dataset.real || i.src).startsWith('blob:')); });
  if (ready) break; assert.ok(Date.now() < end, 'cards never finished drawing');
}

const images = await page.evaluate(() => [...document.querySelectorAll('#cards img.card')].map(img => ({ alt: img.alt, url: img.dataset.real || img.src })));
const cards = images.slice(0, -1); // the last image is the Group Chat Rewind finale
assert.match(images.at(-1).alt, /^That was your/);
assert.equal(cards.length, TITLES.length, `${cards.length} cards`);
ok(`unlocked deck has ${cards.length} cards, then the finale`);

const drawn = (await page.evaluate(() => globalThis.__cards)).filter(d => d.ms).slice(-cards.length - 1); // the deck, then the finale
const deck = drawn.slice(0, cards.length);
assert.equal(deck.length, cards.length, `drew ${drawn.length}`);
deck.forEach((d, i) => assert.ok(d.texts.some(t => t.value === TITLES[i] || t.value.startsWith(TITLES[i])), `card ${i + 1} draws its title ${TITLES[i]}: ${d.texts.slice(0, 4).map(t => t.value)}`));
ok('every card draws its title, in the same order');

const bad = /undefined|NaN|null|\[object|Infinity/;
for (const [i, d] of drawn.entries()) for (const t of d.texts) assert.doesNotMatch(t.value, bad, `card ${i + 1}: ${t.value}`);
for (const c of images) assert.doesNotMatch(c.alt, bad, c.alt);
ok('no undefined, NaN or null in any drawn text or alt text');

const altHash = createHash('sha256').update(cards.map(c => c.alt).join('\n')).digest('hex');
if (ALT_HASH) { assert.equal(altHash, ALT_HASH); ok('alt text is unchanged'); } else console.log('   alt hash', altHash);

for (const title of NUMBER_LEADS) {
  const d = deck[TITLES.indexOf(title)], biggest = Math.max(...d.texts.map(t => t.size));
  const lead = d.texts.filter(t => t.size === biggest);
  assert.ok(lead.every(t => /\d/.test(t.value) || (title === 'Favourite emojis')), `${title}: biggest text is ${lead.map(t => t.value)} at ${biggest}px`);
}
ok(`the headline number is the biggest text on ${NUMBER_LEADS.length} cards`);

// Footer: "Made with yapstats.tech" has ink against the card's own background (same sample as rewind.mjs).
const ink = await page.evaluate(async urls => {
  const out = [];
  for (const url of urls) {
    const img = new Image(); img.src = url; await img.decode();
    const c = new OffscreenCanvas(1080, 1920).getContext('2d', { willReadFrequently: true }); c.drawImage(img, 0, 0);
    const bg = c.getImageData(40, 1840, 1, 1).data, band = c.getImageData(240, 1812, 600, 56).data;
    let n = 0;
    for (let i = 0; i < band.length; i += 4) if (Math.abs(band[i] - bg[0]) + Math.abs(band[i + 1] - bg[1]) + Math.abs(band[i + 2] - bg[2]) > 90) n++;
    out.push(n);
  }
  return out;
}, images.map(c => c.url));
assert.ok(ink.every(v => v > 300), JSON.stringify(ink)); ok(`all ${ink.length} card images carry the yapstats.tech footer mark`);

const ms = deck.map(d => d.ms), total = ms.reduce((a, b) => a + b, 0);
if (process.env.SLOW) console.log(deck.map((d, i) => [d.ms.toFixed(1), TITLES[i]]).sort((a, b) => b[0] - a[0]).slice(0, 8));
console.log(`   drawing: ${total.toFixed(0)} ms for ${deck.length} cards (slowest ${Math.max(...ms).toFixed(1)} ms)`);
assert.ok(total < 1500, `drawing took ${total} ms`); ok('the deck draws in under 1.5 s');

if (process.env.SHOTS) {
  const dir = process.env.SHOTS.replace(/\/$/, '');
  const [sheet, ...close] = await page.evaluate(async ({ urls, picks }) => {
    const imgs = await Promise.all(urls.map(async url => { const img = new Image(); img.src = url; await img.decode(); return img; }));
    const cols = 9, w = 216, h = 384, gap = 18;
    const rows = Math.ceil(imgs.length / cols);
    const sheet = new OffscreenCanvas(cols * (w + gap) + gap, rows * (h + gap) + gap), c = sheet.getContext('2d');
    c.fillStyle = '#e9e5da'; c.fillRect(0, 0, sheet.width, sheet.height);
    imgs.forEach((img, i) => c.drawImage(img, gap + (i % cols) * (w + gap), gap + Math.floor(i / cols) * (h + gap), w, h));
    const out = [sheet];
    for (const group of picks) { // three cards side by side at half size
      const big = new OffscreenCanvas(3 * 540 + 4 * 24, 960 + 48), b = big.getContext('2d');
      b.fillStyle = '#e9e5da'; b.fillRect(0, 0, big.width, big.height);
      group.forEach((i, k) => b.drawImage(imgs[i], 24 + k * 564, 24, 540, 960));
      out.push(big);
    }
    const read = async canvas => { const blob = await canvas.convertToBlob(); const buf = new Uint8Array(await blob.arrayBuffer()); let s = ''; for (const x of buf) s += String.fromCharCode(x); return btoa(s); };
    return Promise.all(out.map(read));
  }, { urls: cards.map(c => c.url), picks: JSON.parse(process.env.PICKS || '[[24, 22, 25], [12, 23, 26], [29, 32, 33]]') });
  writeFileSync(`${dir}/cards-after-sheet.png`, Buffer.from(sheet, 'base64'));
  ['rankings-a', 'rankings-b', 'personal'].forEach((name, i) => writeFileSync(`${dir}/cards-after-${name}.png`, Buffer.from(close[i], 'base64')));
  ok(`saved the contact sheet and 3 close-ups to ${dir}`);
}

assert.deepEqual(errors, []); ok('no page errors');
console.log(`${n} checks passed, ${errors.length} page errors`);
await browser.close();
