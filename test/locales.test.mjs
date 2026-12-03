import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';

// Every line here is made up. Exports from phones set to other languages write their notices in that language.
const page = await readFile(new URL('../public/index.html', import.meta.url), 'utf8');
const core = page.slice(page.indexOf("'use strict';"), page.indexOf('/* ---------- page ---------- */'));
const { parseChat, computeStats } = vm.runInNewContext(core + '\n({ parseChat, computeStats });', { TextDecoder, TextEncoder, Blob, URL });

const LRM = '‎';
const iphone = lines => lines.map(([who, text], i) => `[01/03/26, 10:${String(i % 60).padStart(2, '0')}:00] ${who}: ${text}`).join('\n');
const android = lines => lines.map(([who, text], i) => `1/3/26, 10:${String(i % 60).padStart(2, '0')} - ${who}: ${text}`).join('\n');
const types = chat => Array.from(parseChat(chat).messages, m => m.type);
const topWords = chat => Array.from(computeStats(parseChat(chat).messages, 0).words, ([word]) => word);

test('iPhone media and deleted notices are recognised in five languages', () => {
  const notices = [
    [`${LRM}imagen omitida`, 'media'], [`${LRM}audio omitido`, 'media'], [`${LRM}Se eliminó este mensaje.`, 'deleted'],
    [`${LRM}imagem ocultada`, 'media'], [`${LRM}Esta mensagem foi apagada`, 'deleted'],
    [`${LRM}immagine omessa`, 'media'], [`${LRM}Questo messaggio è stato eliminato`, 'deleted'],
    [`${LRM}Bild weggelassen`, 'media'], [`${LRM}Diese Nachricht wurde gelöscht.`, 'deleted'],
    [`${LRM}image absente`, 'media'], [`${LRM}Ce message a été supprimé`, 'deleted'],
  ];
  assert.deepEqual(types(iphone(notices.map(([text]) => ['Lucía', text]))), notices.map(([, type]) => type));
});

test('Android deleted notices in other languages are not counted as words', () => {
  const chat = android([
    ['Javi', 'Se eliminó este mensaje.'], ['Javi', 'Eliminaste este mensaje.'], ['Ana', 'Você apagou esta mensagem'],
    ['Ana', '<Multimedia omitido>'], ['Ana', '<Mídia oculta>'], ['Javi', 'pizza el sábado'],
  ]);
  assert.deepEqual(types(chat), ['deleted', 'deleted', 'deleted', 'media', 'media', 'text']);
  assert.ok(!topWords(chat).includes('eliminó'));
});

test('translated "message edited" tags are removed from the text', () => {
  const messages = parseChat(android([['Javi', 'nos vemos a las 9 <Se editó este mensaje.>'], ['Ana', 'ok <Mensagem editada>']])).messages;
  assert.deepEqual(Array.from(messages, m => m.text), ['nos vemos a las 9', 'ok']);
});

test('Spanish grammar words stay out of Most-used words in a Spanish chat', () => {
  const lines = ['que hay para cenar el sábado', 'pues yo creo que pizza', 'para mí pizza también', 'vale pizza para todos', 'que no, sushi'];
  const words = topWords(iphone(lines.map((text, i) => [i % 2 ? 'Javi' : 'Lucía', text])));
  assert.equal(words[0], 'pizza');
  for (const stop of ['que', 'para', 'pues', 'también', 'todos', 'creo']) assert.ok(!words.includes(stop), stop);
});

test('an English chat keeps words that are grammar words in other languages', () => {
  const lines = ['I could die for pizza', 'the war on pizza', 'son you are late', 'die hard is on tonight', 'my son loves pizza'];
  const words = topWords(iphone(lines.map((text, i) => [i % 2 ? 'Sam' : 'Jo', text])));
  for (const kept of ['die', 'son', 'war']) assert.ok(words.includes(kept), kept);
});

test('jaja, kkkk and rsrs count as laughs', () => {
  const chat = iphone([['Jo', 'jajaja'], ['Jo', 'jaja no'], ['Sam', 'kkkkkk'], ['Sam', 'rsrsrs'], ['Ana', 'ahahah'], ['Ana', 'mdr']]);
  const people = computeStats(parseChat(chat).messages, 0).members;
  assert.deepEqual(Array.from(people, p => [p.a, p.laughs]).sort(), [['Ana', 2], ['Jo', 2], ['Sam', 2]]);
});

test('a Spanish group event with a colon in the new subject is not read as a message', () => {
  const chat = android([['Javi', 'hola'], ['Lucía cambió el asunto de "Piso" a "Plan', 'viernes"']]);
  assert.deepEqual(Array.from(parseChat(chat).messages, m => m.a), ['Javi']);
});
