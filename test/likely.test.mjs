import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';

// The counting code lives in the page. Run the part before the DOM code, as the page itself would.
const page = await readFile(new URL('../public/index.html', import.meta.url), 'utf8');
const core = page.slice(page.indexOf("'use strict';"), page.indexOf('/* ---------- page ---------- */'));
const { parseChat, computeStats, mostLikely } = vm.runInNewContext(core + '\n({ parseChat, computeStats, mostLikely });', { TextDecoder, TextEncoder, Blob, URL });

// [day, hh:mm, sender, text]
const chat = rows => rows.map(([d, t, a, x]) => `[${String(d).padStart(2, '0')}/03/2026, ${t}:00] ${a}: ${x}`).join('\n');
const stats = rows => computeStats(parseChat(chat(rows)).messages, 0);
const who = (S, name) => S.members.find(p => p.a === name);

test('a laugh credits the message it answers, once', () => {
  const S = stats([
    [1, '10:00', 'Jo', 'I fell in the canal'], [1, '10:01', 'Sam', 'hahaha'], [1, '10:02', 'Ali', 'lol'],
    [1, '10:30', 'Sam', 'ok see you at 7pm'], [1, '10:31', 'Jo', 'nah'],
  ]);
  assert.equal(who(S, 'Jo').laughedAt, 1); // Ali's lol answers Sam's laugh, not a new joke
  assert.equal(who(S, 'Sam').laughedAt, 0);
  assert.equal(who(S, 'Sam').plans, 1);
  assert.equal(who(S, 'Jo').nah, 1);
});

test('the last message before 6+ hours of quiet counts as left hanging', () => {
  const S = stats([[1, '10:00', 'Jo', 'anyone?'], [1, '18:00', 'Sam', 'sorry'], [1, '18:01', 'Jo', 'fine']]);
  assert.equal(who(S, 'Jo').hanging, 1);
  assert.equal(who(S, 'Sam').hanging, 0);
});

test('power duo counts answers between two people inside a conversation', () => {
  const S = stats([
    [1, '10:00', 'Jo', 'a'], [1, '10:01', 'Sam', 'b'], [1, '10:02', 'Jo', 'c'], [1, '10:03', 'Ali', 'd'],
    [1, '20:00', 'Sam', 'e'], // after 6+ hours: a new conversation, not an answer to Ali
  ]);
  assert.equal(S.duos[0].n, 2);
  assert.deepEqual([S.duos[0].a, S.duos[0].b].sort(), ['Jo', 'Sam']);
  assert.equal(S.duos.reduce((n, d) => n + d.n, 0), 3);
});

test('every Most likely to row goes to whoever is really top for its number', () => {
  const rows = [];
  for (let d = 1; d <= 20; d++) {
    rows.push([d, '10:00', 'Jo', 'what time tomorrow'], [d, '10:01', 'Sam', 'hahaha'], [d, '10:02', 'Jo', 'ok'], [d, '10:03', 'Ali', 'nah worst idea']);
    rows.push([d, '02:00', 'Ali', 'still up']);
  }
  const S = stats(rows);
  const picked = mostLikely(S);
  assert.ok(picked.length >= 3);
  const score = { 'Plan the whole holiday': 'plans', 'Say “nah”': 'nah', 'Start a debate at 3am': 'night', 'Make the chat laugh': 'laughedAt' };
  for (const row of picked) {
    const key = score[row.title];
    if (!key) continue;
    const topScore = Math.max(...S.members.map(p => p[key]));
    assert.equal(who(S, row.a)[key], topScore, row.title);
  }
  const counts = new Map(); picked.forEach(r => counts.set(r.a, (counts.get(r.a) || 0) + 1));
  assert.ok([...counts.values()].every(n => n <= 2), 'nobody gets more than two rows');
});
