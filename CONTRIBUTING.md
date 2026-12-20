# Contributing to repronote: the gauntlet loop

The same loop for humans and AI agents. Read [AGENTS.md](AGENTS.md) first (privacy, security, traps).

```
   ┌──────────────► 1. Change (with its test)
   │                        │
   │                        ▼
   │   fix ◄── fails ── 2. Gauntlet: npm run gauntlet ──┐
   │    │                                               │ passes
   │    └──────────► back to 2 (from the start)         ▼
   │                                      3. Look again (review pass)
   │                                                    │
   └─── found something: fix it + a test that ◄─ yes ───┤
        would have caught it                            │ found nothing
                                                        ▼
                                      4. Show it, then 5. pull request to dev
```

You are done when **one full gauntlet run passes and the review pass after it finds nothing**. Not before: each « look again » in this project's history found real bugs (a group revived by its own creator, a member stuck on an old key, unreadable news).

## 1. Change, with its test

Work on `dev` or a branch from it. A change comes with the test that shows it works, where one fits:

| What you change | Test |
|---|---|
| Pure logic (`src/friends/*.ts`, parsing, limits) | `test/*.test.ts` with `node:test` |
| « Amis » behaviour between people | `test/friends.test.ts` (real servers + `test/helpers/relay.ts`, which can go offline) |
| Pages and styles | `test/ui.test.ts` checks every page; drive the new interaction in Playwright too |

## 2. The gauntlet

```
npm run gauntlet            # everything, about 2 minutes
npm run gauntlet -- --quick # while iterating: no browser, no end-to-end
```

Types, web syntax, the server on Node 18 (the Android app), unit tests, « Amis » end to end, then every page at 1360 and 390 px in light and dark: no errors, nothing wider than the screen, no text unreadable on its background. It stops at the first failure: fix it and **run it again from the start**, since a fix can break an earlier gate.

## 3. Look again

Re-read the whole diff, then the code around it, with these questions. Write down what you find; each finding goes back to 1.

- **Order and failure.** If the network or the disk fails halfway, is the saved state still coherent? (A key saved after a post that can fail left a creator outside their own group.) Is anything saved after an `await`, from data read before it?
- **Concurrency.** Two actions at once, an action during a sync, the same post twice in one second: does the later one win?
- **What comes from outside.** Network data, relays, invite codes, other members, Pronote, the user: checked, size-limited, rendered as text?
- **Coming back.** Leave then rejoin, close then reopen, remove then invite again, offline then online: does an old pending action undo a new one?
- **The screen.** Empty state, error, very long text, phone width, dark theme, colour-blind mode, keyboard only. The view is rebuilt every minute: is typed text kept, does an opened section stay open?
- **CSS.** Is a new class name already used elsewhere (`grep -rn "classname" web`)? Global names restyle everything that has them.
- **Android.** Node 18: no newer APIs, no regex literal with `\p{…}`.
- **Privacy.** Does anything new leave the device? Is it in AGENTS.md's rules?
- **Words.** French, plain, says what happens and what to do.

## 4. Show it

- UI: screenshots at 1360 and 390 px, and `npm run screens` to see every page that changed compared with `main` (`/tmp/repronote-screens/index.html`).
- Say plainly what was tested and what wasn't (real Pronote account, public relays, a real phone).

## 5. Pull request

To `dev`, with the checklist of the template filled in. CI runs the gauntlet again, builds every platform, tests the Android app in an emulator and attaches the page comparison (artifact « screens »). Releases go from `dev` to `main` ([docs/releases.md](docs/releases.md)).
