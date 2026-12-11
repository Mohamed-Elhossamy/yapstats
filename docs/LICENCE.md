# Full recap licences (website)

The website unlocks the Full recap with a licence signed by the Worker. The page can check a licence but cannot make one.

## How it works

1. Both checkouts send the buyer back with Polar's placeholder:
   - **Just unlock:** the Polar checkout link's Success URL is `https://yapstats.tech/?checkout_id={CHECKOUT_ID}`.
   - **Email my cards:** the Worker creates the checkout with `/?checkout_id={CHECKOUT_ID}&recap-email=return#<delivery keys>`.
2. The page posts `{ checkout, device }` to `/licence/activate`. `device` is a random ID the page keeps in `localStorage` (`yapstats-device`).
3. `licence.mjs` asks Polar's API for that checkout. Only `status: "succeeded"` for `POLAR_PRODUCT_ID` counts. `open` and `confirmed` return 202 and the page retries for 30 seconds.
4. A `LicenceLedger` Durable Object per checkout remembers that Polar confirmed it and the devices it has unlocked. A 4th device gets 409. A device already on the list can ask again at no cost.
5. The licence is `base64url(JSON payload) + "." + base64url(Ed25519 signature)`. The payload is `{ v: 1, c: checkout, d: device, p: product, t: issuedAt }`. The page stores it as `yapstats-licence` and checks it on every load with WebCrypto against `LICENCE_PUBLIC_KEY`, and that `d` matches its own device ID.
6. Browsers without Ed25519 in WebCrypto ask `/licence/verify`, which checks the same signature in the Worker.

The iPhone app is not affected: it unlocks through Apple.

## Keys

- `LICENCE_PRIVATE_KEY` is a Cloudflare secret: the Ed25519 private key as PKCS #8 DER, base64. Without it, `/licence/*` answers 503 and nothing unlocks.
- `LICENCE_PUBLIC_KEY` in `public/index.html` is the matching raw 32-byte public key, base64url.
- To rotate: make a new pair, set the secret, put the new public key in the page, run `node tools/qa/hash.mjs`, deploy. Every existing licence stops working. A buyer whose browser still has its device ID can re-activate at `/?checkout_id=<their checkout>` without using a slot, but Polar's receipt doesn't contain that link, so most will need support. Rotate only if the private key leaks.

Make a pair:

```sh
node -e "const {generateKeyPairSync:g}=require('node:crypto');const k=g('ed25519');console.log('private (secret):',k.privateKey.export({type:'pkcs8',format:'der'}).toString('base64'));console.log('public (page):',k.publicKey.export({format:'jwk'}).x)"
```

## Limits worth knowing

- A licence is tied to a device ID, not to hardware. Someone who copies both `localStorage` entries to another browser copies the unlock. That is the trade-off of checking in the browser without asking the server on every load.
- Clearing site data loses the licence. Revisiting `/?checkout_id=<id>` from the same browser gets a new device ID, which uses one of the 3 slots. Support can reset a ledger if a buyer runs out.

## Testing

- `node --test test/*.mjs` includes `test/licence.test.mjs` (fake Polar, in-memory ledger).
- `node tools/qa/licence-e2e.mjs --mock` runs the real page in headless Chrome and the real Worker in Node against a fake Polar.
- `node tools/qa/licence-e2e.mjs` does the same against the **Polar sandbox**. Put `POLAR_SANDBOX_TOKEN=<sandbox organization token>` in `~/.yapstats/polar-sandbox.env` (scopes: `products:read`, `products:write`, `checkouts:read`, `checkouts:write`, `checkout_links:write`). Add `--headed` to type the test card yourself. Each run uses a throwaway key pair, so the production key is never needed.
