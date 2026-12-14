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
    IN_APP: false,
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

// iPhone and iPad drop the image when text comes with it (WebKit bug 251500), so the group chat would get a line of
// text and no card. Apple touch devices share the image alone; everyone else keeps the caption with the link.
function payloadOn(userAgent, maxTouchPoints, inApp = false) {
  return vm.runInNewContext(page.slice(start, end) + '\ncardShareData(card)', {
    navigator: { canShare: () => true, userAgent, maxTouchPoints },
    IN_APP: inApp,
    card: { file: { name: 'recap.png' } },
  });
}

test('iPhone, iPad and iPad desktop mode share the card image with no text', () => {
  for (const ua of [
    'Mozilla/5.0 (iPhone; CPU iPhone OS 26_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.1 Mobile/15E148 Safari/604.1',
    'Mozilla/5.0 (iPad; CPU OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.6 Mobile/15E148 Safari/604.1',
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.1 Safari/605.1.15',
    'Mozilla/5.0 (iPhone; CPU iPhone OS 26_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 musical_ly_46.4.0 BytedanceWebview/d8a21c6',
  ]) assert.deepEqual(Object.keys(payloadOn(ua, 5)), ['files'], ua);
});

test('Android phones and computers keep the caption with the link', () => {
  for (const [ua, touch] of [
    ['Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Mobile Safari/537.36', 5],
    ['Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.1 Safari/605.1.15', 0],
  ]) {
    const result = payloadOn(ua, touch);
    assert.deepEqual(Object.keys(result), ['files', 'title', 'text'], ua);
    assert.match(result.text, /https:\/\/yapstats\.tech\//);
  }
});

test('the card image itself carries the site address, so an image-only share still names Yapstats', () => {
  assert.match(page, /const SITE_URL = 'yapstats\.tech';/);
  assert.match(page, /text\(c, `Made with \$\{SITE_URL\}`/);
});

test('the app shares the image alone on every device, the Mac included', () => {
  const macApp = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)';
  assert.deepEqual(Object.keys(payloadOn(macApp, 0, true)), ['files']);
  assert.deepEqual(Object.keys(payloadOn(macApp, 0, false)), ['files', 'title', 'text']);
});

test('the app hides the Android step in the quick export guide, as it does in the full guide', () => {
  assert.match(page, /\.is-app \.howto \.panel:nth-child\(2\), \.is-app \.quick-guide li:nth-child\(2\)[^{]*\{ display: none; \}/);
  const quick = page.slice(page.indexOf('<details class="quick-guide"'), page.indexOf('</details>', page.indexOf('<details class="quick-guide"')));
  const items = quick.match(/<li>[\s\S]*?<\/li>/g);
  assert.match(items[1], /^<li><b>Android:<\/b>/);
  assert.doesNotMatch(items[0] + items[2], /Android/);
});
