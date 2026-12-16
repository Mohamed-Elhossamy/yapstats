# Browser checks

These scripts drive the real page in headless Chrome. They were written in a Claude cloud workspace and assume:

- Playwright at `/opt/npm-tools/node_modules/` and Chrome at `/usr/bin/google-chrome`. Elsewhere set `PW_MODULES` (the `node_modules/` folder holding Playwright), `PW_PACKAGE` (for example `playwright-core`) and `CHROME` (the Chrome binary)
- the site served at `http://127.0.0.1:8788/`

Run from this folder:

```sh
(cd ../../public && python3 -m http.server 8788 --bind 127.0.0.1 &)
node mkchat.mjs && node demo.mjs && printf 'not a chat\n' > junk.txt   # synthetic test files, all made up
node hash.mjs        # REQUIRED after every edit to the inline script: updates the CSP hash in public/index.html
node interact.mjs    # 22 checks: taps, drags, keyboard, year chips, gallery, reduced motion, resize
node wheel2.mjs      # 10 checks: trackpad swipes, including hard swipes that must turn one card only
node checks2.mjs     # 13 checks: offer cue, phone layout, error state, end actions, unlocked state
node mktiktok.mjs && node tiktok.mjs   # 3 checks: the website refuses TikTok files (the import is app-only, checked in app/test)
node polish.mjs      # 7 checks: sample chat, loading cards, unlock lands on the first new card, no TikTok wording on the website
node rewind.mjs      # 27 checks: Group Chat Rewind intro (steps, 8 s cap, tap, Skip, reduced motion, no message text), hook screens,
                     # Send it to the chat + the share count, yapstats.tech on every image, a two-person chat, 375px/390px/desktop,
                     # and no card painted in any frame before the quiz closes
node home.mjs        # 23 checks: one-button home (website and app), the guided export on iPhone, Android and a computer,
                     # the app's settings sheet, the loading screen's equaliser, count, lines and haptics, reduced motion
node sound.mjs       # 9 checks: sounds only after a tap, intro/quiz/swipe sounds, the off switch is remembered, no audio files
node library.mjs     # 28 checks: My chats kept/listed/sorted/reopened/removed, the sample keeps nothing, favourites, gems revealed once at a
                     # calm moment, invite ?r= capture and the one {r} ping, the app sends nothing (SHOTS=<folder> saves screenshots)
```

The other scripts skip the intro and hide hook screens (`enterRecap`), so they test what they tested before. `interact.mjs`, `checks2.mjs`
and `polish.mjs` need the local worker (`node local-worker.mjs`) for `/__test/licence`, not the plain file server.

`*.txt` files and the TikTok test files here are generated and ignored by git.
