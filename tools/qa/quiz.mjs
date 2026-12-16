// The chat quiz before the cards: a full-screen lesson with a combo streak. Wrong and right answers, the combo and its
// lightning, the score screen and its hook, closing to card 1, the keys, and reduced motion. Run after `node mkchat.mjs`.
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
const require = createRequire(process.env.PW_MODULES || '/opt/npm-tools/node_modules/');
const { chromium } = require(process.env.PW_PACKAGE || 'playwright');
const browser = await chromium.launch({ executablePath: process.env.CHROME || '/usr/bin/google-chrome', args: ['--no-sandbox'] });
const SITE = `http://127.0.0.1:${process.env.QA_PORT || 8788}/`;
const errors = []; let n = 0; const ok = name => { n++; console.log('ok', name); };

const GOOD = 'rgb(60, 207, 110)', BAD = 'rgb(255, 90, 95)';
async function open(options = {}) {
  const ctx = await browser.newContext({ viewport: { width: 393, height: 852 }, hasTouch: true, isMobile: true, ...options });
  await ctx.addInitScript(() => {
    globalThis.Capacitor = { isNativePlatform: () => true, Plugins: {} };
    window.__quizDone = []; { let real; Object.defineProperty(globalThis, 'yapstatsQuizDone', { configurable: true, get: () => result => { globalThis.__quizDone.push(result); real?.(result); }, set: fn => { real = fn; } }); } // records the call and still runs the page's own handler (the library)
    window.__audio = { tones: 0 };
    const Real = window.AudioContext, osc = Real.prototype.createOscillator;
    Real.prototype.createOscillator = function () { window.__audio.tones++; return osc.call(this); };
  });
  const page = await ctx.newPage(); page.on('pageerror', e => errors.push(String(e)));
  await page.goto(SITE); await page.waitForTimeout(400);
  await page.tap('h1'); // a tap first, so sounds can start
  await page.setInputFiles('#file', 'flat7-chat.txt');
  await page.waitForSelector('#rewind:not([hidden])', { timeout: 20000 });
  await page.click('#rewindSkip');
  await page.waitForSelector('#prediction[open]', { timeout: 8000 });
  await page.waitForTimeout(700);
  return { ctx, page };
}
const tones = page => page.evaluate(() => window.__audio.tones);
const names = page => page.$$eval('#guessChoices button', tiles => tiles.map(tile => tile.dataset.name));
const bg = (page, selector) => page.$eval(selector, el => getComputedStyle(el).backgroundColor);
// Waits out the tile's colour transition, then reads the colour.
const settled = (page, selector, colour) => page.waitForFunction(([s, c]) => getComputedStyle(document.querySelector(s)).backgroundColor === c, [selector, colour], { timeout: 3000 }).then(() => bg(page, selector), () => bg(page, selector));
const has = async (page, selector) => Boolean(await page.$(selector));
const pick = async (page, name) => { await page.click(`#guessChoices button[data-name="${name}"]`); await page.waitForSelector('#quizSheet:not([hidden])'); await page.waitForTimeout(250); };
const next = async page => { await page.click('#guessReveal'); await page.waitForTimeout(350); };
const count = page => page.textContent('#storyCount');

// 1. From the intro: the lesson layout, then the first tile every time, to learn the answers.
const answers = [];
{
  const { ctx, page } = await open();
  const box = await page.$eval('#prediction', el => { const r = el.getBoundingClientRect(); return [r.width, r.height, getComputedStyle(el).backgroundColor]; });
  assert.deepEqual(box, [393, 852, 'rgb(255, 251, 241)']); ok('the quiz fills the screen, on cream');
  assert.ok(await page.isVisible('#guessClose')); assert.equal(await page.getAttribute('#guessClose', 'aria-label'), 'Close the quiz');
  assert.equal(await page.getAttribute('#quizBar', 'aria-valuenow'), '0'); assert.equal(await page.getAttribute('#quizBar', 'aria-valuemax'), '5');
  assert.equal(await page.textContent('#guessStatus'), 'Question 1 of 5'); assert.equal(await page.textContent('#predictionTitle'), 'Who sent the most messages?');
  ok('top bar: close button and a progress bar; "Question 1 of 5" and the question');
  const tiles = await page.$$eval('#guessChoices button', list => list.map(tile => [tile.getBoundingClientRect().height, tile.querySelector('.quiz-avatar')?.textContent, tile.dataset.name[0].toUpperCase(), getComputedStyle(tile.querySelector('.quiz-avatar')).backgroundColor]));
  assert.ok(tiles.length >= 3 && tiles.every(([h, initial, first]) => h >= 56 && initial === first), JSON.stringify(tiles));
  assert.ok(new Set(tiles.map(t => t[3])).size === tiles.length); ok(`${tiles.length} answer tiles, 56px+, each with its own coloured initial`);
  assert.equal(await page.isVisible('#quizCombo.is-on'), false);
  let right = 0;
  for (let q = 0; q < 5; q++) {
    const [first] = await names(page);
    const before = await tones(page);
    await pick(page, first);
    if (q === 0) { assert.ok(await tones(page) > before); ok('a tap on an answer makes a sound'); }
    const answer = await page.getAttribute('#guessChoices .is-right', 'data-name');
    answers.push(answer); if (answer === first) right++;
    assert.ok((await page.textContent('#quizFact')).length > 3);
    await next(page);
  }
  await page.waitForTimeout(1600);
  assert.match(await page.textContent('#quizResult .quiz-score'), new RegExp(`^${right}/5$`)); ok(`score screen counts up to ${right}/5`);
  assert.deepEqual(await page.evaluate(() => window.__quizDone), [{ score: right, total: 5 }]); ok('yapstatsQuizDone gets the score once');
  assert.equal(await page.textContent('#guessReveal'), 'See the cards');
  await next(page); await page.waitForTimeout(400);
  assert.equal(await page.isVisible('#prediction'), false); assert.match(await count(page), /^1 of \d+/);
  assert.equal(await page.$eval('#result', el => getComputedStyle(el).visibility), 'visible'); ok('See the cards closes the quiz on card 1, and the cards show');
  await ctx.close();
}
console.log('   answers:', answers.join(', '));

// 2. From the card 1 button: wrong first, then four right: combo at 2, lightning at 3, score 4/5 with confetti.
{
  const { ctx, page } = await open();
  await page.click('#guessClose'); await page.waitForTimeout(500);
  assert.match(await count(page), /^1 of \d+/); ok('the close button leaves you on card 1');
  await page.click('#guessTalker'); await page.waitForSelector('#prediction[open]'); await page.waitForTimeout(500);
  assert.equal(await page.textContent('#guessStatus'), 'Question 1 of 5'); assert.equal(await page.getAttribute('#quizBar', 'aria-valuenow'), '0'); ok('the quiz starts again from question 1');

  const wrong = (await names(page)).find(name => name !== answers[0]);
  await pick(page, wrong);
  assert.equal(await settled(page, `#guessChoices button[data-name="${wrong}"]`, BAD), BAD);
  assert.equal(await settled(page, `#guessChoices button[data-name="${answers[0]}"]`, GOOD), GOOD);
  assert.equal(await page.getAttribute('#quizSheet', 'data-kind'), 'bad'); assert.equal(await page.textContent('#quizVerdict'), 'Not quite');
  assert.ok((await page.textContent('#quizFact')).startsWith(`${answers[0]}:`)); assert.equal(await page.getAttribute('#quizBar', 'aria-valuenow'), '1');
  assert.match(await page.textContent('#quizSay'), /^Not quite\./);
  ok('wrong: your pick turns red, the right answer green, a red sheet says "Not quite" with the real answer and fact');
  await page.screenshot({ path: '/tmp/quiz-wrong.png' });
  await next(page);

  for (let q = 1; q < 5; q++) {
    await pick(page, answers[q]);
    assert.equal(await settled(page, `#guessChoices button[data-name="${answers[q]}"]`, GOOD), GOOD);
    assert.equal(await page.getAttribute('#quizSheet', 'data-kind'), 'good');
    assert.ok(['Nailed it', 'Knew it', 'Chat expert', 'Spot on', 'Called it'].includes(await page.textContent('#quizVerdict')));
    if (q === 1) { assert.equal(await page.isVisible('#quizCombo.is-on'), false); ok('right: green tile and a green sheet with praise; one right is no combo yet'); }
    if (q === 2) {
      await page.waitForTimeout(150);
      assert.equal(await page.textContent('#quizComboN'), 'x2'); assert.ok(await has(page, '#quizCombo.is-on')); assert.ok(await has(page, '#prediction[data-combo]'));
      assert.notEqual(await page.textContent('#quizVerdict'), (await page.evaluate(() => window.__lastVerdict)) || '');
      ok('two right in a row: the bolt shows x2');
    }
    if (q === 3) {
      const crackle = await page.waitForSelector('.quiz-crackle', { state: 'attached', timeout: 1500 }).then(() => true, () => false);
      assert.ok(crackle); await page.waitForTimeout(300); assert.equal(await page.textContent('#quizComboN'), 'x3'); ok('three in a row: lightning runs along the bar, x3');
    }
    await page.evaluate(() => { window.__lastVerdict = document.getElementById('quizVerdict').textContent; });
    await page.waitForTimeout(700);
    await next(page);
  }
  assert.equal(await has(page, '.quiz-crackle'), false);
  await page.waitForTimeout(800);
  assert.ok(await has(page, '.quiz-confetti')); ok('4 of 5: confetti');
  await page.waitForTimeout(800);
  assert.equal(await page.textContent('#quizResult .quiz-score'), '4/5');
  assert.equal(await page.$$eval('.quiz-star.is-lit', s => s.length), 2); assert.equal(await page.textContent('#quizBest'), 'Best combo x4');
  assert.equal(await page.textContent('#predictionTitle'), 'You basically run this chat.');
  assert.deepEqual(await page.evaluate(() => window.__quizDone), [{ score: 4, total: 5 }]);
  ok('score screen: 4/5, two stars, best combo x4, "You basically run this chat."');
  await next(page); await page.waitForTimeout(500);
  assert.equal(await page.isVisible('#prediction'), false); assert.match(await count(page), /^2 of \d+/); ok('replayed from card 1, See the cards moves on to card 2, as before');

  // 3. Keys: arrows move between answers, a number picks, Enter goes on, Escape closes.
  await page.$eval('#prev', button => button.click()); await page.waitForTimeout(600);
  await page.click('#guessTalker'); await page.waitForSelector('#prediction[open]'); await page.waitForTimeout(400);
  await page.keyboard.press('ArrowDown'); await page.keyboard.press('ArrowDown');
  assert.equal(await page.evaluate(() => document.activeElement.dataset.name), (await names(page))[1]); ok('arrow keys move between the answers');
  await page.keyboard.press(String((await names(page)).indexOf(answers[0]) + 1)); await page.waitForSelector('#quizSheet:not([hidden])');
  assert.equal(await page.getAttribute('#quizSheet', 'data-kind'), 'good');
  assert.equal(await page.evaluate(() => document.activeElement.id), 'guessReveal'); ok('a number key picks; Continue takes the focus');
  await page.keyboard.press('Enter'); await page.waitForTimeout(300);
  assert.equal(await page.textContent('#guessStatus'), 'Question 2 of 5'); ok('Enter goes to the next question');
  await page.keyboard.press('Escape'); await page.waitForTimeout(400);
  assert.equal(await page.isVisible('#prediction'), false); assert.match(await count(page), /^1 of \d+/); ok('Escape closes the quiz on card 1');
  await ctx.close();
}

// 4. Reduced motion and a dark device: no flash, no lightning crackle, no confetti; the quiz stays light and works.
{
  const { ctx, page } = await open({ reducedMotion: 'reduce', colorScheme: 'dark' });
  assert.equal(await bg(page, '#prediction'), 'rgb(255, 251, 241)'); ok('dark device: the quiz stays light');
  for (let q = 0; q < 5; q++) {
    await pick(page, answers[q]);
    assert.equal(await has(page, '.quiz-flash, .quiz-crackle'), false);
    await page.waitForTimeout(700); assert.equal(await has(page, '.quiz-flash, .quiz-crackle'), false);
    await next(page);
  }
  assert.equal(await page.textContent('#quizResult .quiz-score'), '5/5'); assert.equal(await page.$$eval('.quiz-star.is-lit', s => s.length), 3);
  await page.waitForTimeout(500); assert.equal(await has(page, '.quiz-confetti'), false);
  assert.equal(await page.textContent('#predictionTitle'), 'Full marks. You basically run this chat.');
  ok('reduced motion: the score shows at once, 5/5 with three stars, no flash, lightning or confetti');
  await page.click('#guessReveal'); await page.waitForTimeout(400); assert.match(await count(page), /^1 of \d+/);
  await ctx.close();
}

await browser.close();
assert.deepEqual(errors, []); console.log(n, 'checks passed, 0 page errors');
