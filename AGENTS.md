# Maintaining repronote — guide for AI agents (and humans)

Read this before changing anything. Then [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for how the pieces fit and [docs/releases.md](docs/releases.md) for branches and releases.

repronote is an alternative Pronote frontend: a local Node server that logs in through the school's ENT in a real browser, keeps the student's data on their own device, and serves a French web UI (also packaged as a desktop app and an Android app). Its users are students. **Their data is personal: privacy and security rules below are not optional.**

## Ground rules

1. **Privacy first.**
   - Data never leaves the device except to Pronote/the ENT, the optional GitHub update check, and what the user explicitly installs or shares.
   - Never add analytics, remote logging, CDNs or web fonts (the UI must work offline).
   - Never log or store passwords. The ENT password is typed by the user in the login window only.
   - Never put real student data in the repo, tests, screenshots or issues: use `node scripts/demo-data.mjs` (Camille Dupont, fake school).
2. **Keep the security model intact** (see "Security invariants").
3. **Branches:**
   - Work on `dev` (or a branch from `dev`).
   - `main` is stable and only gets `dev` merged when releasing, or a hotfix.
   - Commit, push, merge, tag or release **only when the maintainer asks**.
   - Never force-push `main` or `dev`.
4. **Small, readable code.**
   - No framework, no build step for the UI, few dependencies.
   - Every module starts with a comment saying what it is for. Comments explain *why*.
   - UI text is French; code, comments and docs for maintainers are English (user docs are French).
   - Readable over clever (contributors asked for it, issue #15):
     - Split a view's `render()` into one function per card/section (`personalInfoCard()`, `lockerCard()`…); `render()` just lists them. See `web/views/account.js`.
     - Name magic numbers and strings: `FILE_KIND.LINK`, not `kind === 0`.
     - No nested ternaries: use an `if`/`return` helper (e.g. `contactEmail()` in `account.js`). One level of `a ? b : null` is fine.
   - **Keep useful comments** (issue #19): never delete a comment that states an assumption, a reason or a Pronote quirk, even when tidying code. Remove a comment only when it is wrong or just repeats the code.
5. **Verify what you change, in the real UI** (see "Checks"), and say plainly what was and wasn't tested.

## Commands

| Command | |
|---|---|
| `npm install` | dependencies (Node ≥ 24; Chromium at `/usr/bin/chromium` or `CHROMIUM_PATH`) |
| `npm run typecheck` | TypeScript check. Run it after every change in `src/` |
| `for f in web/*.js web/*/*.js; do node --check "$f"; done` | syntax check of the UI modules (CI does the same) |
| `node scripts/demo-data.mjs /tmp/demo && REPRONOTE_DATA_DIR=/tmp/demo PORT=4180 npm run serve` | the app with fake data, no login, at http://localhost:4180 |
| `npm run serve` | the real server (needs a Pronote login: `npm run login -- <url>` or the UI's welcome screen) |
| `npm run build` | bundles in `dist/` (esbuild) |
| `npm run dist:linux` / `dist:win` / `dist:mac` / `dist:server` / `dist:android` | packages (`dist:mac` needs a Mac; Android needs the SDK + NDK; CI builds both) |
| `node scripts/screenshots.mjs http://localhost:4180 docs/screenshots` | README/site screenshots (demo data only) |

Tests (`npm test`, all run by `npm run gauntlet` and CI):
- `test/*.test.ts` (`node:test`): unit tests, « Amis » end to end (`friends.test.ts`: three servers and a test relay that can go offline), and every page in a browser (`ui.test.ts`: errors, overflow, contrast);
- `npm run screens [ref]`: every page compared with another branch, as pictures (CI does it for pull requests).

Also:
- the type check;
- driving the UI with Playwright (`playwright-core` is a dependency; launch `/usr/bin/chromium`) against the demo server;
- for Android, the CI emulator job (`android-smoke`: installs the APK and logs in to Pronote's public demo).

Write throwaway test scripts in a scratch folder, not in the repo.

## The contribution loop

Follow [CONTRIBUTING.md](CONTRIBUTING.md): change with its test → `npm run gauntlet` until it passes → « look again » review pass → back to the start for anything found. Done only when a full gauntlet run passes **and** the review pass after it finds nothing. The details below are what the gauntlet and the review check.

## Checks before saying "done"

- `npm run typecheck` passes and every `web/**/*.js` passes `node --check`.
- **UI changes:**
  - Load the page in the demo server.
  - Check for console errors.
  - Screenshot at desktop (1360 px) and phone (390 px, `isMobile`) widths, in light and dark themes if colours changed.
  - Look at the screenshots.
- **Interactions:**
  - Actually click/type them in Playwright.
  - For touch features, send touch events (CDP `Input.dispatchTouchEvent`).
- **Server routes:**
  - `curl` them on the demo server.
  - Add them to `API_INDEX` in `src/server.ts` and to the README's API table.
- **Login/sync changes:**
  - The maintainer's real account is the only real test.
  - Ask before running anything that logs in, and never open the login window without being asked.

## Security invariants

- The server listens on `127.0.0.1` by default. `allowedRequest` (server.ts) blocks foreign Host headers (DNS rebinding) and cross-origin non-GET requests (CSRF). Don't weaken it; new state-changing routes must not be GET.
- Android: other apps can reach localhost, so every request needs the `repronote_token` cookie, and the Java bridge needs its token. Keep both.
- Static files are served only from `web/` (path normalisation check). Uploaded/generated content goes through `/api/download/:id` with `Content-Disposition: attachment`.
- `cacheFromURL` only fetches URLs of the configured Pronote instance.
- Webhook URLs must be https (or http to localhost).
- **Extensions** (`web/plugins/extensions.js`, kind `extension` in `web/plugins/github.js`) are *trusted* code loaded into the app without a sandbox (full data and network access). Only repositories of `TRUSTED_OWNERS` (the maintainers) can be installed; keep it that way, and never load an extension that isn't pinned to a commit. Each extension documents its own network use (e.g. `AnCarsenat/repronote-canthoche`: canteen menus from a Cant'Hoche site, at most once an hour, no cookies, no referrer).
- **« Amis »** (`src/friends/`): data shared with a group is AES-256-GCM encrypted with the group key before it reaches a Nostr relay; the key travels only inside invite codes (never to a relay, never in `/api/state`, never logged or exported), and so does `friendsSecret`. Only what the user ticked for that group is posted (`buildShared`), and everything received is re-validated (`cleanShared`). Leaving or unticking must take the data off the relays right away (`left` message / re-post, retried when offline). The creator leaving deletes the group for everyone (`closed`), and each member then takes their own data off.
- **Cryptology declaration.** The encryption is declared to ANSSI (file no. 36294530, [docs/legal.md](docs/legal.md)). The declaration only covers the current algorithms and their uses: don't add or change any (new cipher, encrypting something new, a different key exchange) without the maintainer filing a new declaration first.
- **« Discussion »** (`src/friends/chat.ts`, `web/views/friends-chat.js`): closed groups only, text only, off until the creator opens it and each member joins, erased after 30 days. Never add public or open groups, people search, invite links that let anyone in, or files: that changes the app's legal status and its risk for minors. Read [docs/legal.md](docs/legal.md) before changing it. Messages are rendered as text, never HTML, and never logged.
- The « Page web » widget (`web/widgets/embed.js`) frames only https pages, never our own origin, with no `allow-top-navigation`, and sends only the origin as referrer (`referrerpolicy="origin"`, no path). Keep those checks.
- **Community plugins/widgets are untrusted code.** They run only in `web/plugins/sandbox.js`: their code in a Worker (no `location`, so it can't navigate the frame to leak data), the frame runs only our nonce'd bootstrap, which sanitizes the HTML they render. Never:
  - add `allow-same-origin` (or other sandbox flags);
  - run plugin code in the frame itself, or let rendered HTML keep scripts, `on…` attributes, `href`, forms, frames or external URLs;
  - loosen the iframe CSP (no network);
  - pass data kinds beyond the approved manifest permissions;
  - give them access to the API.

  They are pinned to a commit; updating them is the user's explicit action.
- The ENT session cookies (`data/ent-session-cookies.json`) and the Chromium profile are secrets: mode 0600/0700, never logged, never exported.
- The Android signing key (repository secrets) must never change or leak (see docs/releases.md).
- Self-updates install only files whose SHA-256 matches the `digest` GitHub publishes, downloaded from GitHub hosts. Installers replace the program, never the data folder.
- The e-mail search (`searchEmail` in `src/core/webmail.ts`) is one user-typed query at a time: at most 2 directory requests per search, spaced, capped per 10 minutes, nothing stored. Don't turn it into a bulk or automatic lookup.

## Traps (each one has bitten this project)

- **TypeScript is run directly by Node** (`erasableSyntaxOnly`):
  - no `enum`, no parameter properties (`constructor(private x)`), no `namespace`;
  - import with the `.ts` extension.
- **Android runs Node 18** (nodejs-mobile):
  - no `node:sqlite` (the store falls back to JSON);
  - no newer APIs in code reached by `dist/android.mjs`;
  - `zlib.crc32` doesn't exist (see `src/core/zip.ts`).
  - no regex *literal* with a Unicode property escape (`/[\p{L}]/u`): the whole bundle then fails to parse on the phone (desktop Node 18 is fine), and the app dies with no message. Spell the characters out. CI checks it (`scripts/node18-check.mjs`), along with starting the server on Node 18.
- **`h()` in `web/lib.js`** sets string values as *attributes*:
  - a `<textarea>`'s text must be a child (`h("textarea", {}, text)`), not `value`;
  - `null`/`false` children are skipped, arrays are flattened.
- **`replaceChildren(...)`** must get nodes. Passing `null` or an array renders the text "null" or "[object …]".
- **The whole view is re-rendered** on every state change and every minute:
  - keep transient UI state in module variables;
  - give inputs a stable `id` so `app.js` can restore focus/caret;
  - debounce server saves (`state.js` keeps unsaved values across refreshes);
  - never re-create an iframe you want to keep: return the same node, wrapped in `keepAlive()` (`web/lib.js`) so the rebuild moves it without reloading it.
- **CSS:**
  - `web/style.css` is one long file, and an unclosed `@media` block once made a whole section phone-only. Check braces after editing.
  - Class names are global: a new generic one (`.unread` for a counter) restyled every element already using it (unread news turned into purple, centred, unreadable buttons). Grep `web/` for a class before adding it; prefer a specific name (`.count-badge`).
  - Later rules win: a generic `.segmented { display: … }` defined later overrode an earlier `.tt-span { display: none }`. Prefer more specific selectors to fix precedence.
- **Pronote ids change every session.** Match homework, news and grades by content keys, never by `id` across syncs.
- **The ENT keeps you logged in with session cookies.** Closing the login browser drops them; `session-cookies.ts` saves and restores them. Don't remove it.
- **Sandboxed environments** (like the one an agent may run in) can intercept HTTPS with their own CA: Node's `fetch` then fails with `SELF_SIGNED_CERT_IN_CHAIN` while `curl` works. School networks do the same (Île-de-France lycées: "RIDF Lycees - Root CA"), so `src/core/system-ca.ts` (imported first by `server.ts`) adds the system certificates to Node's list. Keep it first.
- **Downloads:** `blob:` downloads don't work in the Android WebView. Use `downloadFile()` from `web/state.js` (goes through `/api/download`).
- **Mobile layout:** test at 390 px. The tab bar is one row that scrolls sideways (no « Plus » menu: it cost a click per tab); the timetable shows 1/3/5 days; widgets move by touch-dragging the ⋮⋮ grip.
- **Accessibility:**
  - Keep keyboard access (buttons, not clickable divs) and `aria-*` labels.
  - Respect `data-motion="reduce"`.
  - In colour-blind mode (`data-colorblind`), information must not rely on colour alone.

## Where things are

| Need | Look at |
|---|---|
| A new Pronote data kind | `src/store/sync.ts` (task), then a view in `web/views/` |
| A new API route | `src/server.ts` (route + `API_INDEX`), `web/state.js` (client call), README API table |
| A new page | `web/views/<name>.js` (`{ id, title, render }`), add it to `views` in `web/app.js` |
| A new home widget | `web/widgets/<name>.js`, list it in `web/widgets/index.js` |
| A new built-in plugin | `web/plugins/<name>.js` (`{ id, title, description, icon, render }`), list it in `web/plugins/index.js` |
| A per-device setting | `web/settings.js` (`DEFAULTS`, `applySettings`), `web/index.html` (first paint), `web/views/settings.js` (UI) |
| Notifications | `src/notify/notifications.ts`, `web/views/settings.js` (Notifications) |
| Login problems | `src/core/browser-session.ts`, `*-driver.ts`, `session-cookies.ts`; `REPRONOTE_DEBUG=1` prints login steps |
| Updates, versions | `src/core/updates.ts` (check, download, digest), installers `src/core/server-update.ts`, `src/electron/update.ts`, `android/…/Updater.java`; `src/core/version.ts`, `scripts/ci-version.mjs`, `web/updates.js` |
| What's new (shown in the app's « Nouvelle version » window) | `CHANGELOG.md` (French, one `## X.Y.Z` section per version: add a line when a change matters to students), `scripts/release-notes.mjs` |
| CI, releases, pages | `.github/workflows/`, `docs/releases.md`, `site/index.html` |

## Writing style

- **User-facing text** (French): short, concrete and friendly.
  - Say what will happen and what to do.
  - No jargon ("synchronisation", "serveur local" are fine; "endpoint", "payload" are not).
- **Commit messages:** conventional style, for example `feat(web): …`, `fix(android): …`, `docs: …`. The body says why.
- **When reporting to the maintainer:**
  - What changed and what was verified, with the evidence (command output, screenshots).
  - What wasn't tested and what needs their action.
  - No overstatement.
