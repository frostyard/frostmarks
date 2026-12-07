# The browser extension

Living document. Rationale:
[ADR-0010](../adr/0010-save-from-a-browser-extension-that-signs-in-through-lodge.md),
[ADR-0011](../adr/0011-finish-a-release-after-mozillas-review.md),
[lodge ADR-0026](https://github.com/frostyard/lodge/blob/main/docs/adr/0026-admit-browser-extension-origins-on-the-oauth-and-gateway-routes.md).
Contracts: lodge's
[oauth.md](https://github.com/frostyard/lodge/blob/main/docs/specs/oauth.md) and
[lodge-http.md](https://github.com/frostyard/lodge/blob/main/docs/specs/lodge-http.md#oauth-routes),
and the tools of [api.md](../specs/api.md).

## Overview

The extension saves the current tab as a bookmark from a toolbar popup. It
runs in Firefox and in Chromium, from 1 source tree. It is a client of
lodge, not of `frostmarksd`. It signs in with lodge's OAuth and calls
frostmarks' tools on lodge's MCP gateway.

```
popup ──▶ background ──https──▶ lodge /oauth/*        (register, token, revoke)
                          └────▶ lodge /gateway/mcp    marks_list_folders
                                                       marks_create_bookmark
                                         └─▶ /run/lodge/apps/marks.sock ─▶ frostmarksd
options page ──▶ web-auth flow ──▶ lodge /oauth/authorize ─▶ consent page
```

## Design

### Parts

| Part | Does |
| --- | --- |
| `manifest.json` (2 builds) | MV3. Permissions: `activeTab`, `storage`, `identity`. Optional host permissions: `https://*/*`, `http://127.0.0.1/*` and `http://localhost/*`. At setup the extension asks only for lodge's origin. Chromium: a background service worker and a fixed public `key`, so the ID is the same on every install. Firefox: background scripts, a fixed `browser_specific_settings.gecko.id`, `strict_min_version` 140, `gecko_android.strict_min_version` 142, and `data_collection_permissions` with `required: ["browsingActivity", "websiteContent"]`: Save sends the tab's URL and title out of the browser, to lodge. Firefox shows both at install. The 2 categories and the 2 versions are Mozilla's taxonomy (extensionworkshop.com, Firefox built-in data consent, page last updated 2026-10-18): desktop Firefox supports the key from 140, Firefox for Android from 142. The key and the ID are in the source tree. Neither is a secret. |
| background | Holds the setup state, the tokens and the MCP session. It is the only part that talks to lodge. A refresh runs only here, 1 at a time. |
| options page | lodge's address, Connect, the state of the setup, Open approval page, Check again, Sign out. |
| popup | The tab's title (editable) and URL, the folder picker, Save, and the result. |

### lodge's address

- An `https` origin, with any port and no path. `http` only on
  `127.0.0.1` or `localhost`, for lodge's development build. The exact
  origin, port included, is what the extension stores and sends requests
  to.
- Match patterns have no port, so the host permission asked for is the
  scheme and host (`https://lodge.example.com/*`). It covers every port of
  that host. The options page says so when it asks.
- Before every request to lodge, the background checks
  `permissions.contains` for that origin. Without the permission, the
  options page and the popup say "Needs permission for lodge", and Connect
  asks for it again. The tokens are kept.
- A new address first signs out of the old one, as Sign out does. The
  extension then removes its permission on the old host, unless the new
  address has the same scheme and host.

### Setup (once per browser)

The options page runs setup through the background. Each step's result is
saved in the local storage area before the next step starts, so a closed
tab or a restarted worker resumes at the first step not done.

1. **Address:** the user types lodge's address (`https://lodge.example.com`).
   The extension asks the browser for its host permission on that origin.
2. **Register:** `POST /oauth/register` with `client_name` "frostmarks
   extension (Firefox)" or "(Chromium)", the redirect URI from
   `identity.getRedirectURL()`, and `token_endpoint_auth_method` `none`. The
   client ID is kept with the origin and the redirect URI. It is reused only
   while both are the same. An `invalid_client` answer at a later step clears
   it, and setup registers again: lodge deletes a client that no consent
   binds after 24 hours.
3. **Sign in:** `identity.launchWebAuthFlow` opens `/oauth/authorize` with
   PKCE `S256`, a new `state` and verifier for each try, and scope `mcp`.
   The admin approves the sign-in on lodge's consent page, which redirects
   with the code. The background checks `state` before it swaps the code
   at `POST /oauth/token` for an access token (1 hour) and a refresh token
   (30 days).
   - **The client check.** A flow that ends closed or with no code may be
     a cancel, or a client that lodge has deleted or revoked: lodge's
     authorize page cannot send an unknown client back to its redirect
     URI, so both look the same to the extension. After such a flow, and
     only then, the background checks the client. A `state` mismatch and
     a failed code swap at `POST /oauth/token` are not this case, and get
     no check.
   - The check is 1 `POST /oauth/token` to the failed attempt's origin,
     for the failed attempt's client ID: `grant_type` `refresh_token`,
     `client_id`, and the fixed refresh token `frostmarks-client-check`.
     That value is outside the grammar of lodge's refresh tokens, which
     are `lgo_rt_` and fosite's HMAC form `<key>.<signature>`. It is never
     a token read from storage. The request goes
     through the same host-permission check as every other request.
     lodge checks the client before the token, so the check grants,
     changes and revokes nothing.
   - A Connect makes at most 1 client check, and permits at most 1
     replacement registration after an `invalid_client`, whether that
     answer comes from the code swap or from the client check. The
     registration needed before the first sign-in attempt is unchanged.
   - **When the client check gets an exact 401 whose JSON `error` is
     `invalid_client`**, lodge does not know the client. The background
     registers again
     (step 2) and saves the new client in place of the old one, then
     stops. It opens no second sign-in window on that click, and the
     options page says "lodge no longer knew this browser. Connect to sign
     in again." If the new registration fails, setup stays at Register.
   - Any other answer, a timeout, or a reply it cannot read keeps the old
     client and the original failure. `invalid_grant` (400) is the answer
     for a known client.
   - A result that comes back after the address or the client has
     changed is discarded.
   - lodge's OAuth library also answers `invalid_client` when it cannot
     read its client store. In that case the extension registers once
     too many. The cost is 1 more consent approval; no bookmark or grant
     is lost.
4. **Access:** the background opens an MCP session on `/gateway/mcp` and
   calls `request_access` for app `marks`, with the items `marks:read` and
   `marks:write`, each on the folder `/`. It keeps the returned consent
   link and its `expires` time, and opens the link in a tab. The admin
   approves or declines.
5. **Done when the tools are there.** The gateway lists only the tools whose
   permission the principal's grant holds. So `tools/list` shows what was
   approved: `marks_list_folders` for read, and `marks_create_bookmark` for
   write. The options page lists the tools again when it opens and on Check
   again. It does not poll, and it keeps no event stream open.
   - Both tools listed: "Ready".
   - Neither listed, before `expires`: "Waiting for approval". lodge does
     not tell a client that an admin declined, so this state also covers a
     declined request. It offers Open approval page, which opens the kept
     link in a tab and makes no new request, and Ask again, for a user who
     knows the request was declined.
   - Neither listed, after `expires`: "Request expired", with Ask again.
   - The extension only opens the consent link in a tab. It never fetches
     or reads the consent page.
   - Read only: "Can list folders but not save". Write only: "Can save but
     not list folders". Both say which approval is missing, with Ask again.
   - Ask again makes a new access request. It is the only way to make
     another one.

### Saving

1. The popup reads the active tab's URL and title. Save is off for a URL
   that is not `http` or `https`, and unless both `marks_list_folders` and
   `marks_create_bookmark` are in the tool list. The popup then says which
   approval is missing and links to the options page.
2. It asks the background for the folders (`marks_list_folders`, `/`,
   recursive). The picker starts on the folder used last, kept in the local
   storage area. If that folder is not in the list, the picker starts on
   `/`.
3. Save calls `marks_create_bookmark` with `url`, `title` and `folder`.
   The popup shows "Saved to `<folder>`", or the tool error's text, for
   example `the URL … is already bookmarked in …` or the gateway's
   `insufficient_scope: …`. On an error the popup stays open and reloads the
   folders.

### Tokens and the session

- The setup state, the tokens, the client ID and lodge's address are in
  the extension's local storage area, never in its synced area.
- Before a call, an access token that ends within 1 minute is refreshed.
  An end-to-end build (`E2E=1`, never released) sees each access token as
  ending 60 seconds after it was issued, with a refresh threshold of 10
  seconds, so a check can save once before the threshold and once after.
  The refresh is serialized in the background: lodge revokes a whole token
  family when a refresh token is used twice. The new access and refresh
  tokens are saved together in 1 storage write.
- If the refresh's reply is lost, or the worker stops before the write, the
  next refresh uses a spent token. lodge then revokes the family, and the
  user signs in again (setup step 3).
- The MCP session's `Mcp-Session-Id` is kept in memory. On a 404 for the
  session, or a new service worker, the background opens a new one.
- **Retries:** a call that gets a 401, or a 404 for its session, is sent
  again once, after a refresh or a new session. lodge refused it before the
  app saw it. A call whose connection fails after it was sent is not
  retried. For Save, the popup says "Not sure it was saved; check
  frostmarks". A second Save of the same URL in the same folder answers
  `already_exists`, so it saves no duplicate.
- A refused refresh, or a 401 after a refresh, clears the tokens. The popup
  then says "Sign in again" and links to the options page.
- **Sign out** calls `/oauth/revoke` on the refresh token, then clears the
  local state whether or not the call worked. If it failed, the options
  page says "Signed out here. lodge was not told: revoke the client on
  lodge's grants page."

### Build and release

- The source is in `extension/`, in TypeScript, with the toolchain of
  `web/` (pnpm, Biome, TypeScript, Vitest, Vite), and it runs only in the
  nsl machine. `make extension-build` writes `build/extension/firefox/`
  and `build/extension/chromium/`, unsigned, with no secret. Pull requests
  and local builds stop there.
- The extension's version is the release's `X.Y.Z`.
- A `vX.Y.Z` release signs the Firefox build as an unlisted add-on with
  Mozilla's API (`web-ext sign --channel unlisted`, plus
  `--upload-source-code` with the tagged commit's `extension/` and its
  `SOURCE.md`). The key and secret are CI secrets, read in the signing step
  alone as `WEB_EXT_API_KEY` and `WEB_EXT_API_SECRET`; that job checks out no
  code and runs nothing from the build, and its tools come from a secretless
  job's frozen-lockfile install with the package scripts off. It zips the
  Chromium build. The job then installs the signed `.xpi` in a normal headless
  Mozilla Firefox ESR profile, with signatures required, and goes on only if
  Firefox enables it; the ESR archive is pinned by its SHA-256, because the
  runner's own sources hold none. If signing is refused or fails without an
  observed awaiting-review version, or that check fails, the release fails
  before it builds the `.deb`, and it publishes nothing.
- **Mozilla may take a day to sign** ([ADR-0011](../adr/0011-finish-a-release-after-mozillas-review.md)).
  The signing step waits 15 minutes for approval. If the version still awaits
  it, the run ends pending: the install check, the package and the release do
  not run, nothing is published, and the run's summary names the add-on and the
  version. `release-finish.yml`, run by hand on `main` with the tag as its
  input, finishes that release once Mozilla has signed the version. Its build
  job holds no secret and refuses a tag that is not a `vX.Y.Z` tag, whose
  commit is not an ancestor of `origin/main`, or that already has a release. Its fetch job holds the key, checks out no
  code, submits nothing, and downloads the signed file of the version that has
  the tag's number, with the add-on owner's token, from Mozilla's own host only.
  The entries of that file, except `META-INF/`, must be the rebuilt Firefox
  build's entries, byte for byte, with 1 exception: Mozilla's signing drops the
  final line feed of the root `manifest.json`, so that 1 entry may be the
  rebuild's without it. Any other difference fails. The install check, the
  package and the release then run as in `release.yml`, from 1 shared workflow
  (`release-pipeline.yml`) that receives no secret and refuses a tag that
  already has a release; a run ends pending only on an awaiting-review version.
  The workflows run 1 at a time for a tag.
- A pull request lints the unsigned build (`web-ext lint --self-hosted`), in
  `make extension-lint` and so in `make ci`, with no secret. A manual workflow
  (`amo-validate.yml`, a commit SHA as its input) uploads 1 commit's archive to
  Mozilla for validation only, before a release is tagged: its first job holds
  no secret and refuses a SHA outside `main`, and its second job holds the key,
  checks out no code, and creates no version.
- The same workflow run passes the signed `.xpi` and the `.zip` to
  `make deb EXTENSION_DIR=…`, which refuses to build without them. That puts
  them, with `extension/files.json` (each file's name, size, SHA-256 and
  `signed`), under the web build's `extension/`.
  The `.deb` check fails on a missing file, a hash that differs, or
  `signed: false`. The release attaches the same 2 files. A development
  tree with the unsigned build, marked `signed: false`, exists only for
  browser checks.
- lodge serves the files at `/app/marks/extension/…` as
  `application/octet-stream`. lodge answers any missing path under
  `/app/marks/` with the web UI's `index.html`. So the web UI shows the
  download links only when `extension/files.json` loads and parses. The
  links are plain `<a download>` links that bypass the app's router.

## Operational notes

- **The extension needs lodge with ADR-0026.** An older lodge answers 403
  "browsers may not call lodge's OAuth routes" at registration.
- **A preflight 405 on `/oauth/register`** means that the host permission
  on lodge is missing. The extension checks it before each request, so
  this shows a bug or a browser that does not follow its permission.
- **Every sign-in and access request waits for an admin** on lodge's
  consent page. A client that no consent binds is deleted after 24 hours,
  and setup then starts again at Register.
- **Revoking:** lodge's grants page revokes the extension's client or one
  of its items. The next call fails, and the popup says so. A revoked
  client is unknown to lodge from then on, so the next sign-in finds this
  with the client check of setup step 3 and registers again. A revoked
  item leaves the client known: that check keeps it, and Ask again
  requests the item again. That check relies
  on lodge's `invalid_client` answer for an unknown client, which lodge's
  [OAuth spec](https://github.com/frostyard/lodge/blob/main/docs/specs/oauth.md)
  pins from plan step P2-S5.
- **Firefox install:** "Install Add-on From File" with the `.xpi`.
  **Chromium:** unzip the `.zip`, then "Load unpacked" in developer mode.

## References

- Rationale:
  [ADR-0010](../adr/0010-save-from-a-browser-extension-that-signs-in-through-lodge.md),
  [ADR-0011](../adr/0011-finish-a-release-after-mozillas-review.md),
  [lodge ADR-0026](https://github.com/frostyard/lodge/blob/main/docs/adr/0026-admit-browser-extension-origins-on-the-oauth-and-gateway-routes.md)
- Contracts: [specs/api.md](../specs/api.md),
  [specs/lodge-app.md](../specs/lodge-app.md)
- Fits in: [overview.md](overview.md)
- Built in: [plan 0002](../plans/0002-browser-extension.md)
