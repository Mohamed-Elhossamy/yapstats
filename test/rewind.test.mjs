import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';

// The counting and card code lives in the page. Run the part before the DOM code, as the page itself would.
const page = await readFile(new URL('../public/index.html', import.meta.url), 'utf8');
const core = page.slice(page.indexOf("'use strict';"), page.indexOf('/* ---------- page ---------- */'));
const { parseChat, computeStats, buildCards, chatBooks, paceTier, rewindFacts, textsLike } = vm.runInNewContext(
  core + '\n({ parseChat, computeStats, buildCards, chatBooks, paceTier, rewindFacts, textsLike });', { TextDecoder, TextEncoder, Blob, URL, Intl });

// [day/month/year, hh:mm, sender, text]
const chat = rows => rows.map(([d, t, a, x]) => `[${d}, ${t}:00] ${a}: ${x}`).join('\n');
const stats = rows => computeStats(parseChat(chat(rows)).messages, 0);
const meta = { group: 'Test chat', period: '2026', when: 'in 2026' };
const titles = (S, pack) => Array.from(buildCards(S, meta, a => a, pack), card => card.title);

test('books: total words ÷ 90,000, to one decimal place', () => {
  assert.equal(chatBooks(0), '0.0');
  assert.equal(chatBooks(90_000), '1.0');
  assert.equal(chatBooks(225_000), '2.5');
  assert.equal(chatBooks(134_999), '1.5');
  assert.equal(chatBooks(130_499), '1.4');
  assert.equal(chatBooks(4_500), '0.1');
  const S = stats([['01/03/2026', '10:00', 'Jo', 'one two three'], ['01/03/2026', '10:01', 'Sam', 'four five'], ['01/03/2026', '10:02', 'Sam', '<Media omitted>']]);
  assert.equal(S.wordCount, 5, 'words come from text messages only');
});

test('the messages-per-day verdict uses the listed thresholds', () => {
  const calm = ['Calm. Suspiciously calm.', 'Healthy. Weirdly healthy.', 'Chill. Almost too chill.'];
  assert.ok(calm.includes(paceTier(0)) && calm.includes(paceTier(24.9, 'Jo\nSam')));
  assert.equal(paceTier(24.9, 'Jo\nSam'), paceTier(24.9, 'Jo\nSam'), 'the same chat always gets the same line');
  assert.equal(paceTier(25), 'Lowkey never shuts up');
  assert.equal(paceTier(99.9), 'Lowkey never shuts up');
  assert.equal(paceTier(100), 'Is this a full-time job?');
  assert.equal(paceTier(300), 'Respectfully, go outside');
});

// Jo's joke gets a laugh from Sam on `laughs` days. On `quiet` days Ali's message is followed by 7 hours of silence.
// Each day ends with a different person, so the overnight gap never gives anyone else 3.
function laughAndQuiet(laughs, quiet) {
  const rows = [];
  for (let d = 1; d <= 6; d++) {
    const day = `${String(d).padStart(2, '0')}/03/2026`;
    rows.push([day, '08:00', 'Ali', 'anyone up'], [day, d <= quiet ? '15:00' : '08:01', 'Jo', 'I fell in the canal'],
      [day, d <= quiet ? '15:01' : '08:02', 'Sam', d <= laughs ? 'hahaha' : 'oh no'], [day, d <= quiet ? '15:02' : '08:03', `Guest ${d}`, 'bye']);
  }
  return stats(rows);
}

test('Most laughed at needs 3 or more, and so does its locked teaser', () => {
  const two = laughAndQuiet(2, 0), three = laughAndQuiet(3, 0);
  assert.equal(Math.max(...two.members.map(p => p.laughedAt)), 2);
  assert.ok(!titles(two, 'full').includes('Most laughed at 💀'));
  assert.ok(!titles(two, 'sample').includes('Someone’s actually funny'));
  assert.equal(three.members.find(p => p.a === 'Jo').laughedAt, 3);
  assert.ok(titles(three, 'full').includes('Most laughed at 💀'));
  assert.ok(titles(three, 'sample').includes('Someone’s actually funny'));
});

test('Left on delivered needs 3 or more and never talks about reading', () => {
  const two = laughAndQuiet(0, 2), three = laughAndQuiet(0, 3);
  assert.ok(!titles(two, 'full').includes('Left on delivered 🫥'));
  const cards = Array.from(buildCards(three, meta, a => a, 'full'));
  const card = cards.find(c => c.title === 'Left on delivered 🫥');
  assert.ok(card, 'shown at 3');
  assert.match(card.alt, /Ali, 3 messages, then 6\+ hours of silence/);
  assert.doesNotMatch(card.alt, /\b(read|seen|ignored)\b/i);
});

test('the free recap runs in the agreed order, and Fastest replier and Longest streak are Full only', () => {
  const rows = [];
  for (let d = 1; d <= 28; d++) {
    const day = `${String(d).padStart(2, '0')}/03/2026`;
    for (const [i, a] of ['Jo', 'Sam', 'Ali', 'Mo'].entries()) rows.push([day, `1${i}:0${i}`, a, i % 2 ? 'hahaha 😂 pizza tonight?' : 'lol football later 😂']);
  }
  rows.push(['29/03/2026', '01:30', 'Mo', 'still up']); // a night owl, so Busiest hour gets its hook
  const S = stats(rows);
  const free = titles(S, 'sample');
  const order = ['Messages sent', 'The day the chat lost it', 'Top talkers', 'Busiest hour', 'Favourite emojis', 'Most-used words', 'Chat status', 'Group awards'];
  assert.deepEqual(free.filter(t => order.includes(t)), order);
  assert.ok(!free.includes('Fastest replier') && !free.includes('Longest streak'));
  assert.ok(titles(S, 'full').includes('Fastest replier') && titles(S, 'full').includes('Longest streak'));
  const cards = Array.from(buildCards(S, meta, a => a, 'sample'));
  assert.deepEqual(cards.filter(c => c.hook).map(c => c.title), ['The day the chat lost it', 'Top talkers', 'Busiest hour', 'Group awards'], 'four hook screens at most');
  assert.ok(cards.at(-1).preview, 'the sample personal card comes last');
  for (const mode of ['sample','full']) {
    for (const card of buildCards(S, meta, a => a, mode)) {
      assert.doesNotMatch(card.title + ' ' + card.alt, /you lot|your chat’s accent/i);
    }
  }
});

test('the intro names who sent the first message of the latest year, and when, never what it said', () => {
  const rows = [
    ['30/12/2025', '23:59', 'Sam', 'old year'],
    ['01/01/2026', '00:07', 'Jo', 'SECRET first words of the year'],
    ['01/01/2026', '00:09', 'Sam', 'happy new year'],
  ];
  const facts = rewindFacts(parseChat(chat(rows)).messages);
  assert.deepEqual(JSON.parse(JSON.stringify(facts)), { total: 3, year: 2026, first: { a: 'Jo', day: 'Thu 1 Jan 2026', time: '12:07am' } });
  const shown = JSON.stringify(facts);
  for (const [, , , words] of rows) assert.ok(!shown.includes(words), words);
  // The intro code builds its screens from these facts only.
  const intro = page.slice(page.indexOf('function rewindSteps'), page.indexOf('function rewindStep('));
  assert.doesNotMatch(intro, /\.text\b/, 'the intro never reads message text');
});

test('texting style needs 30 text messages and shows the numbers it came from', () => {
  const few = stats([['01/03/2026', '10:00', 'Jo', 'lol']]);
  assert.equal(textsLike(few), null);
  const rows = Array.from({ length: 40 }, (_, i) => ['01/03/2026', `10:${String(i).padStart(2, '0')}`, i % 2 ? 'Jo' : 'Sam', 'that is so funny 💀']);
  const style = textsLike(stats(rows));
  assert.equal(style.laugh, '💀');
  assert.equal(style.laughs, 40);
  assert.equal(style.emojiRate, 1);
});
