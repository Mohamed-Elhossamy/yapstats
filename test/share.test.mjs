import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';

const page = await readFile(new URL('../public/index.html', import.meta.url), 'utf8');
const start = page.indexOf('function cardShareData(');
const end = page.indexOf('async function shareCurrentCard(', start);

function payload(canShare) {
  return vm.runInNewContext(page.slice(start, end) + '\ncardShareData(card)', {
    navigator: { canShare },
    card: { file: { name: 'recap.png' }, title: 'Private group name', alt: 'Private participant name' },
  });
}

test('supported image sharing includes a public Yapstats link', () => {
  const result = payload(() => true);
  assert.equal(result.files[0].name, 'recap.png');
  assert.equal(result.title, 'Yapstats group chat recap');
  assert.match(result.text, /https:\/\/yapstats\.tech\//);
  assert.doesNotMatch(JSON.stringify(result), /Private/);
});

test('a destination that rejects text with an image keeps the image-only payload', () => {
  const result = payload(data => !data.text);
  assert.deepEqual(Object.keys(result), ['files']);
  assert.equal(result.files[0].name, 'recap.png');
});

test('missing sharing capability does not introduce text into the fallback', () => {
  assert.deepEqual(Object.keys(payload(undefined)), ['files']);
});
