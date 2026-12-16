import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';

const page = await readFile(new URL('../public/index.html', import.meta.url), 'utf8');
const core = page.slice(page.indexOf("'use strict';"), page.indexOf('/* ---------- page ---------- */'));
const api = vm.runInNewContext(core + '\n({ parseChat, computeStats, chatStatus, chatHabitat, textingTwins, chatQuiz, buildCards });', { TextDecoder, TextEncoder, Blob, URL });
const { parseChat, computeStats, chatStatus, chatHabitat, textingTwins, chatQuiz, buildCards } = api;

const pad = n => String(n).padStart(2, '0');
// rows: [dayIndex from 1 Mar 2026, hour, minute, sender, text]
const line = ([d, h, m, a, x]) => {
  const date = new Date(Date.UTC(2026, 2, 1 + d));
  return `[${pad(date.getUTCDate())}/${pad(date.getUTCMonth() + 1)}/${date.getUTCFullYear()}, ${pad(h)}:${pad(m)}:00] ${a}: ${x}`;
};
const stats = rows => computeStats(parseChat(rows.map(line).join('\n')).messages, 0);

// Three people talking every day for 20 days, replies a minute apart.
const daily = (days = 20, who = ['Jo', 'Sam', 'Ali']) => {
  const rows = [];
  for (let d = 0; d < days; d++) for (let i = 0; i < 6; i++) rows.push([d, 20, i, who[i % who.length], `msg ${d} ${i}`]);
  return rows;
};

test('chat status: daily chat is Married, with the real day count', () => {
  const s = chatStatus(stats(daily()));
  assert.equal(s.title, 'Married');
  assert.equal(s.line, 'messages on 20 of 20 days');
});

test('chat status: one person with half the messages makes it One-sided', () => {
  const rows = daily();
  for (let d = 0; d < 20; d++) for (let i = 0; i < 6; i++) rows.push([d, 21, i, 'Jo', 'again']);
  const s = chatStatus(stats(rows));
  assert.equal(s.title, 'One-sided');
  assert.match(s.line, /^Jo sent \d+% of the messages$/);
});

test('chat status: slow typical reply makes it Long distance', () => {
  const rows = [];
  for (let d = 0; d < 40; d += 3) for (let i = 0; i < 5; i++) rows.push([d, 8 + i, 0, ['Jo', 'Sam', 'Ali'][i % 3], 'hey']);
  const s = chatStatus(stats(rows));
  assert.equal(s.title, 'Long distance');
  assert.equal(s.line, 'typical reply: 1 hr 0 min');
});

test('chat status: too little data gives no card', () => {
  assert.equal(chatStatus(stats(daily(3))), null);
});

test('habitat follows the busiest hour and weekend share', () => {
  const h = chatHabitat(stats(daily()));
  assert.equal(h.peak, 20);
  assert.equal(h.place, 'The sofa, two episodes in');
  const late = chatHabitat(stats(daily().map(([d, , m, a, x]) => [d, 2, m, a, x])));
  assert.equal(late.place, 'A chicken shop at 3am');
  assert.equal(late.night, 100);
});

test('texting twins: the two people who text in the same hours', () => {
  const rows = [];
  for (let d = 0; d < 20; d++) {
    rows.push([d, 9, 0, 'Jo', 'a'], [d, 9, 5, 'Sam', 'b'], [d, 22, 0, 'Jo', 'c'], [d, 22, 5, 'Sam', 'd'], [d, 14, 0, 'Ali', 'e'], [d, 14, 9, 'Ali', 'f']);
  }
  const t = textingTwins(stats(rows));
  assert.deepEqual([t.a.a, t.b.a].sort(), ['Jo', 'Sam']);
  assert.equal(t.percent, 100);
});

test('then vs now needs 90+ days and counts each 30-day window', () => {
  assert.equal(stats(daily()).thenNow, null);
  const rows = [...daily(30, ['Jo', 'Sam']), ...daily(100).filter(([d]) => d >= 70).map(([d, h, m, , x], i) => [d, h, m, i % 2 ? 'Ali' : 'Ali', x])];
  rows.push([10, 9, 0, 'Ali', 'hi']);
  const tn = stats(rows).thenNow;
  assert.equal(tn[0].n, 181);
  assert.equal(tn[0].leader[0][0], 'Jo');
  assert.equal(tn[1].n, 180);
  assert.equal(tn[1].leader[0][0], 'Ali');
});

test('first and last word are the earliest and latest messages', () => {
  const S = stats([[0, 0, 1, 'Sam', 'happy new year'], [0, 0, 2, 'Jo', 'hny'], [5, 23, 58, 'Ali', 'night']]);
  assert.equal(S.opener.a, 'Sam');
  assert.equal(S.opener.time, '12:01am');
  assert.equal(S.closer.a, 'Ali');
  assert.equal(S.closer.time, '11:58pm');
});

test('quiz asks only questions with a clear winner, answer always among the choices', () => {
  const S = stats(daily());
  const qs = chatQuiz(S);
  for (const q of qs) assert.ok(q.choices.includes(q.answer), q.question);
  assert.ok(!qs.some(q => q.question === 'Who sent the most messages?')); // a three-way tie is skipped
  const rows = daily();
  rows.push([3, 2, 0, 'Jo', 'up?'], [3, 2, 1, 'Jo', 'anyone?'], [3, 2, 2, 'Jo', 'hello?']);
  const q2 = chatQuiz(stats(rows));
  const top = q2.find(q => q.question === 'Who sent the most messages?');
  assert.equal(top.answer, 'Jo');
  assert.equal(q2.find(q => q.question === 'Who texts most after midnight?').fact, 'Jo: 3 messages between midnight and 5am');
});

test('full recap adds the new cards, free recap adds only Chat status', () => {
  const rows = daily(100);
  const S = computeStats(parseChat(rows.map(line).join('\n')).messages, 0);
  const meta = { group: 'Test', period: '2026', when: 'in 2026' };
  const free = buildCards(S, meta, a => a, 'sample').map(c => c.title);
  const full = buildCards(S, meta, a => a, 'full').map(c => c.title);
  assert.ok(free.includes('Chat status'));
  for (const t of ['The squad', 'Then vs now', 'First & last word', 'The receipt', 'Where your chat lives']) {
    assert.ok(!free.includes(t), t);
    assert.ok(full.includes(t), t);
  }
});
