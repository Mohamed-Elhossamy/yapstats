// Checkout hand-off on the website: the buy buttons open Polar in the same tab, the open recap is kept in this tab's
// session storage while the buyer pays and reopened on the way back, and the price shown matches what Polar charges.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';
import worker from '../worker.mjs';
import { priceFor } from '../licence.mjs';

const page = await readFile(new URL('../public/index.html', import.meta.url), 'utf8');
const script = page.match(/<script>([\s\S]*?)<\/script>/)[1];
const body = name => script.slice(script.indexOf(name), script.indexOf('\n}\n', script.indexOf(name)) + 2);

test('no buy button opens checkout in a new tab', () => {
  for (const tag of page.match(/<a class="(?:checkout-link|pack-buy)[^"]*"[^>]*>/g)) assert.doesNotMatch(tag, /target=/, tag);
  assert.equal(page.match(/<a class="(?:checkout-link|pack-buy)[^"]*"/g).length, 2); // the full-recap section and the offer card; the hero bar went (16 Dec)
});

test('every buy button counts the tap and goes through goToCheckout, which counts the checkout and keeps the recap', () => {
  const offer = body('function fillPackOffer(');
  assert.match(offer, /track\('buy'\);[\s\S]*else goToCheckout\(\);/);
  const links = script.slice(script.indexOf("for (const link of document.querySelectorAll('.checkout-link')) {\n  link.addEventListener"));
  assert.match(links.slice(0, 400), /if \(!emailDeliveryEnabled\) track\('buy'\);[\s\S]*else goToCheckout\(\);/);
  const go = body('async function goToCheckout(');
  assert.match(go, /track\('checkout'\);\n  await Promise\.race\(\[keepRecap\(\), pause\(2500\)\]\);\n  location\.assign\(CHECKOUT_URL\);/);
});

test('a kept recap survives the round trip through compression, and plain text still reads back', async () => {
  const code = body('async function compressText(') + body('async function expandText(') + '\n({ compressText, expandText })';
  const { compressText, expandText } = vm.runInNewContext(code, {
    CompressionStream, DecompressionStream, Response, Blob, Uint8Array, String, btoa, atob,
  });
  const messages = Array.from({ length: 3000 }, (_, i) => ({ t: 1.7e12 + i * 6e4, a: ['Aoife', 'Priya', 'Callum'][i % 3],
    type: 'text', text: `message ${i} 😂 “quotes” and émojis` }));
  const json = JSON.stringify({ messages, group: 'Flat 12', names: [['Aoife', 'Ifa']], year: 2026 });
  const packed = await compressText(json);
  assert.match(packed, /^g[A-Za-z0-9+/]+=*$/);
  assert.ok(packed.length < json.length / 4, `${packed.length} vs ${json.length}`);
  assert.equal(await expandText(packed), json);
  assert.equal(await expandText('t' + json), json);
});

test('the kept recap is only ever written to session storage, and is dropped once used', () => {
  assert.equal(script.match(/KEPT_KEY/g).length, 4); // declared, written, read, removed
  assert.match(body('async function keepRecap('), /sessionStorage\.setItem\(KEPT_KEY/);
  assert.doesNotMatch(script, /localStorage\.setItem\(KEPT_KEY/);
  assert.doesNotMatch(body('async function keepRecap('), /indexedDB|libWrite/);
  // IndexedDB belongs to the library section alone (My chats and Favourites, shown on the home screen and removable there).
  assert.ok(script.indexOf('indexedDB') > script.indexOf('/* ===== LIBRARY, FAVOURITES, BADGES, REFERRALS'));
  const back = body('async function returnFromCheckout(');
  assert.match(back, /const reopened = await reopenKeptRecap\(\);/);
  assert.match(back, /if \(unlocked !== null\) \{\n    history\.replaceState\(null, '', location\.pathname\);\n    forgetKeptRecap\(\);/);
  assert.match(body('async function reopenKeptRecap('), /Date\.now\(\) - kept\.at < KEPT_FOR/);
});

test('US visitors are shown the dollar price Polar charges them; everyone else sees pounds', async () => {
  assert.equal(priceFor('US'), '$3.99');
  assert.equal(priceFor('PR'), '$3.99');
  for (const country of ['GB', 'DE', 'HK', 'CA', undefined]) assert.equal(priceFor(country), '£2.99', String(country));
  const ask = async country => {
    const request = new Request('https://yapstats.tech/licence/price');
    if (country) Object.defineProperty(request, 'cf', { value: { country } });
    const response = await worker.fetch(request, { SITE_ORIGIN: 'https://yapstats.tech' });
    assert.match(response.headers.get('cache-control'), /no-store/);
    return (await response.json()).price;
  };
  assert.equal(await ask('US'), '$3.99');
  assert.equal(await ask('GB'), '£2.99');
  assert.equal(await ask(), '£2.99');
  assert.equal((await worker.fetch(new Request('https://yapstats.tech/licence/price', { method: 'POST' }), {})).status, 403);
});
