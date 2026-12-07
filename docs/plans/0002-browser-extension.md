# Plan: The browser extension

This plan builds a toolbar extension for Firefox and Chromium. It saves the
current tab as a bookmark from a popup, with a folder picker, and opens no
window. It signs in with lodge's OAuth, and saves through frostmarks' tools on
lodge's MCP gateway. lodge first changes to admit an extension's origin on
those routes
([lodge ADR-0026](https://github.com/frostyard/lodge/blob/main/docs/adr/0026-admit-browser-extension-origins-on-the-oauth-and-gateway-routes.md)).
The design is [design/browser-extension.md](../design/browser-extension.md),
and the decisions are
[ADR-0010](../adr/0010-save-from-a-browser-extension-that-signs-in-through-lodge.md)
and [ADR-0011](../adr/0011-finish-a-release-after-mozillas-review.md).
It replaces the roadmap's "Later / ideas" line for an extension
([roadmap](0001-roadmap.md#later--ideas)). The bookmarklet stays.

**Browser checks.** The browser checks run in the Incus project
`openbot-sandbox` (remote `minideb`), in an ephemeral container that is
deleted after each run. They use Debian 13's Firefox ESR (153 or later) and
Chromium (156 or later), headless, with no Selenium. A run uses lodge's
development build (`make e2e-build`, `dev/e2e.sh`, its fixed admin identity).
A logging forwarder in front of lodge records each request's method, `Origin`
and fetch metadata, and lodge's status. Each run records
`permissions.contains` for lodge's origin before the first request and grants
the host permission the way a user does, except that P2-S4 uses the test-mode
grants described below.

## Phase 1 — lodge admits extension origins (M + M + S)

Implements
[lodge ADR-0026](https://github.com/frostyard/lodge/blob/main/docs/adr/0026-admit-browser-extension-origins-on-the-oauth-and-gateway-routes.md)
and changes lodge's
[lodge-http.md](https://github.com/frostyard/lodge/blob/main/docs/specs/lodge-http.md#oauth-routes).

| Step | Repo | Work | Stop condition | Size | Depends on |
| --- | --- | --- | --- | --- | --- |
| P1-S1 | frostyard/lodge | **A browser harness, with no change to lodge's code.** `dev/extension-e2e/`: a minimal MV3 extension, with 1 source and 2 manifests (Chromium with a fixed public `key`, Firefox with a fixed gecko ID), the forwarder, and a runner, `make extension-e2e` (in the Incus sandbox above). The extension's background does what the design's setup does: register, `launchWebAuthFlow` to `/oauth/authorize`, the consent POST (approved by the development build's admin), the callback, `state` and PKCE checks, token, refresh, MCP `initialize`, and `tools/list` (only `request_access`). Then `request_access` for app `notelite` with item `notelite:read`, approved through the consent link in the real browser, then `tools/list` again (`notelite_list_notes` present) and 1 `notelite_list_notes` call that succeeds, as `dev/mcp-e2e/pi-mcp.mjs` does. Then revoke. Both approvals are real browser navigations to the consent page, with the development build's admin identity, so the callback to each browser's exact HTTPS redirect URI and the page's `form-action` are exercised, not inferred from registration. Each manifest asks for lodge's host permission as the design's address rules say. The runner uses lodge on a port other than 443, and a second run changes the address to another port on the same host. The runner writes a report: for each browser and request, the method, path, `Origin`, `Sec-Fetch-Site`, status, and whether an `OPTIONS` was sent. | A run on `main` is in the PR body. It shows, for each browser, `permissions.contains` true for lodge's origin, and `POST /oauth/register` refused with 403 "browsers may not call lodge's OAuth routes". It also says whether either browser sent an `OPTIONS` with the permission granted. **If one did, the step stops there:** ADR-0026 is amended before P1-S2 starts. | M | – |
| P1-S2 | frostyard/lodge | **ADR-0026.** Step 2 of `oauthRequest` (`internal/gateway/oauth.go`) and of the gateway (`internal/gateway/connect.go`) admits exactly 1 `Origin` that matches `^chrome-extension://[a-p]{32}$` or `^moz-extension://[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`. Use 1 shared function, `extensionOrigin(string) bool`. Every other value, and more than 1 header, keeps today's 403 and line. The routes are exactly ADR-0026's list. `lodge-http.md` changes step 2 of the OAuth routes and of the gateway; `oauth.md` notes extension clients. ADR-0026 stays Proposed. Must not change: Host, method, peer and bearer checks, the consent and grants pages, `/oauth/authorize`, `/gateway/events`, `/nats`, `/app/…`, the content node. | `make ci` and `make mcp-e2e` green; `make extension-e2e` green in both browsers, from register through both approvals, the `notelite_list_notes` call and revoke, with no `OPTIONS` sent, on a port other than 443, its report in the PR body. Tests: `TestOAuthRoutesOriginRule` and `TestGatewayOriginRule`, each a table over every route of the list: no `Origin` passes; 1 valid `chrome-extension://` and 1 valid `moz-extension://` pass to the next check (a missing token is still 401 on the gateway); `https://example.com`, `null`, `chrome-extension://abc`, `chrome-extension://<32 a-p>/x`, an upper-case UUID, a UUID with a suffix, and 2 `Origin` headers are 403 with today's line; `OPTIONS` is still 405. `TestExtensionOriginStaysRefusedElsewhere`: a valid extension `Origin` on a consent POST, `/gateway/events`, `/nats` and `/app/<id>/connect/…` gets today's refusal. Reverting the change fails the passing cases. The PR carries `risk:high`. | M | P1-S1 |
| P1-S3 | frostyard/lodge | Ask Brian to tag the lodge release that holds P1-S2 (`make bump`). | Release `vX.Y.Z` observed on GitHub, with its `.deb`. | S | P1-S2 |

- **Done when:** against lodge's development build from the release tag,
  `make extension-e2e` shows both browsers registering, signing in through
  the consent page, refreshing, getting `notelite:read` approved, calling
  `notelite_list_notes` and revoking, with no `OPTIONS` request. In the same report, a request with
  `Origin: https://example.com` to `/oauth/register` gets 403.

## Phase 2 — The extension (M + S + M + M + S)

Implements [design/browser-extension.md](../design/browser-extension.md) and
[ADR-0010](../adr/0010-save-from-a-browser-extension-that-signs-in-through-lodge.md).
The steps use lodge's development build from P1-S2's merge onward, with
frostmarks staged as app `marks`, as the spike did.

| Step | Repo | Work | Stop condition | Size | Depends on |
| --- | --- | --- | --- | --- | --- |
| P2-S1 | frostyard/frostmarks | **Setup and the background.** `extension/`: a TypeScript project on `web/`'s toolchain, with its own `package.json`, in the nsl machine. Targets: `make extension-check` (Biome, tsc, Vitest), which joins `make ci`, and `make extension-build`, which writes `build/extension/{firefox,chromium}/`. The 2 manifests, with the permissions, the optional host permissions, the fixed Chromium `key` and the gecko ID, as the design's Parts table says. The background holds: lodge's address rules; setup steps 1 to 5, each saved before the next; the token store, with 1 storage write for each rotated pair and serialized refresh; an MCP client for Streamable HTTP (`initialize`, `tools/list`, `tools/call`, `Mcp-Session-Id`, a new session on 404); the retry rules; the client check after a closed or failed sign-in (the design's Setup, step 3); and Sign out. The options page shows the design's states. B13: `/extension` joins Dependabot's `npm` `directories`. B6: `extension/package.json` and its lock file join `.github/risk-paths.json` at `L1`, as `web/`'s do.<br>**Split under the 1,500-line cap,** as 5 stacked PRs: the scaffold (#32), the auth, the client check, the MCP client and the options page. The client check is its own PR, stacked directly on the auth. The auth and every later PR of the stack wait for `ready-for-human` until the client-check PR has its own Ready review and green required checks. | `make ci` green. Vitest tests: `setup resumes at the first step not done`, `client is reused only for the same origin and redirect URI`, `invalid_client clears the client and registers again`, `state mismatch refuses the code`, `concurrent calls refresh once`, `rotated pair is written in 1 storage write`, `401 is retried once after a refresh`, `a failure after send is not retried`, `tools/list decides Ready, Waiting, Read only and Write only`, `a pending request shows Waiting with Open approval page and Ask again until expires`, `after expires it shows Request expired with Ask again`, `the consent link is only passed to tabs.create and never fetched`, `the host permission pattern has no port and the stored origin keeps it`, `a new port on the same host keeps the permission`, `Open approval page reuses the stored link`, `sign out clears state when revoke fails`, `an http address is refused except on 127.0.0.1 and localhost`, `a closed sign-in with an unknown client registers again once`, `a closed sign-in with a known client keeps the client`, `a failed client check keeps the client`, `the client check sends no token of the user's`, `a state mismatch or a failed code swap makes no client check`, `a client check result after the address or client changed is discarded`, `registering again opens no second sign-in window`, `a failed new registration leaves setup at Register`, `a revoked item does not reset the client`. | M | P1-S2 |
| P2-S2 | frostyard/frostmarks | **The popup.** The title (editable) and URL of the active tab, the folder picker (`marks_list_folders` `/` recursive, starting on the last folder or on `/`), Save (`marks_create_bookmark`), and the result line, as in the design's Saving section. Save is off for a URL that is not http or https, and unless both `marks_list_folders` and `marks_create_bookmark` are in the tool list; the popup then says which approval is missing. | `make ci` green. Vitest tests: `save is off for a non-http tab`, `save is off when only read is approved`, `save is off when only write is approved`, `a missing last folder falls back to /`, `already_exists shows the tool's text`, `a failure after send says Not sure it was saved`, `an insufficient_scope error reloads the folders`. | S | P2-S1 |
| P2-S3 | frostyard/frostmarks | **Release and download.** `release.yml` builds the extension; signs the Firefox build with `web-ext sign --channel unlisted` and the secrets `AMO_JWT_ISSUER` and `AMO_JWT_SECRET`; zips the Chromium build; and passes both files to `make deb` in the same run. A failed or timed-out signing fails the release before the `.deb`. After signing, the job installs the signed `.xpi` in headless Firefox ESR as a normal (not temporary) add-on, with `xpinstall.signatures.required` true, and fails unless Firefox lists it enabled. `internal/cmd/stage` puts the 2 files and `extension/files.json` (name, size, SHA-256, and `signed`) under the web build's `extension/`; in a release, the `.xpi`'s SHA-256 is the one of the file that the signing step returned and Firefox accepted. `internal/cmd/stage -extension-unsigned` makes a development tree with the unsigned build and `signed: false`, for P2-S4; `make deb` never passes it. `internal/cmd/debcheck` fails on a missing file, a hash that differs, or `signed: false`. The Firefox manifest has `strict_min_version` 140 and declares `browser_specific_settings.gecko.data_collection_permissions` with `required: ["browsingActivity", "websiteContent"]`, because Save sends the tab's URL and title to lodge. The step checks these categories against Mozilla's taxonomy page at the time it is built and records the page's date in the PR body; no exception for a self-hosted server is assumed. A pull request runs `web-ext lint --self-hosted` on the unsigned build. A workflow `amo-validate.yml` (`workflow_dispatch`, input: a commit SHA) keeps the Mozilla key out of reach of the code it builds. It runs only when dispatched on `main`. A first job, with no secret, refuses a SHA that is not on `origin/main` (`git merge-base --is-ancestor`), builds that commit's Firefox archive, and uploads it as an artifact with its SHA-256. A second job holds `AMO_JWT_ISSUER` and `AMO_JWT_SECRET`, checks out nothing and runs nothing from the artifact: it downloads the archive, checks its SHA-256, and calls AMO's API v5 Upload Create (channel `unlisted`), then Upload Detail until validation ends. It creates no version. The run's name and summary carry the SHA, the archive's SHA-256 and the validation result. The release's signing follows the same split: its build job holds no secret, and its signing job checks out no code and only sends the built archive. The web UI shows the 2 download links (`<a download>`, outside the router) only when `extension/files.json` loads and parses. `site/content/` gains an install page: Firefox "Install Add-on From File", Chromium "Load unpacked". A pull request builds and checks the unsigned extension, with no secret. | `make ci` green. Go tests: `TestStagePutsExtensionFilesAndManifest`, `TestStageUnsignedTreeIsMarked`, `TestDebcheckRefusesUnsignedXPI` (a tree with `signed: false`), `TestDebcheckRefusesHashMismatch`. `web-ext lint` clean. Vitest: `download links hidden when files.json is the index fallback`. Workflow checks (`internal/workflowcheck`): `amo-validate.yml` and the release's signing job are the only jobs that read the AMO secrets, neither has an `actions/checkout` step, and the validation's build job refuses a SHA outside `main`. The PR carries `risk:high` (release workflow, `amo-validate.yml`, stage, debcheck). | M | P2-S1 |
| P2-S4 | frostyard/frostmarks | **The browser check.** `dev/extension-e2e/` runs the real extension (P2-S2's build, unsigned Firefox as a temporary add-on, Chromium unpacked with its fixed ID) against lodge's development build with frostmarks staged, in the Incus sandbox above. It runs setup with both approvals (`marks:read` and `marks:write` on `/`), lists `/` recursively, and saves into a nested folder from the popup.<br>**Test mode (Brian, 2026-12-04):** a headless browser can neither answer its own host-permission prompt nor click the toolbar, so the run grants lodge's host in a test-only way and drives the popup's page, not the toolbar button. Firefox: Connect is a trusted click with `extensions.webextOptionalPermissionPrompts` false. Chromium: the browser checks' manifest grants the loopback hosts at install. Both: the end-to-end build opens `popup.html` in an inactive tab, and the runner drives that page. The report names each of these. The real prompt and the toolbar click are Phase 3's check. An end-to-end build (`make extension-build E2E=1`, never released) makes the extension see each access token as ending 60 seconds after it was issued, with a refresh threshold of 10 seconds. The runner saves within 30 seconds of the token, then waits until more than 50 seconds have passed and saves again. The forwarder counts `POST /oauth/token` with `grant_type=refresh_token`: 0 before the first save, exactly 1 between the 2 saves, and it comes before the second save's tool call. This proves the extension's refresh against the real lodge, not lodge's 1-hour expiry. It signs out and checks that the refresh token is refused. It opens `/marks/` in the browser and checks that both bookmarks' titles show in the nested folder of frostmarks' web UI. From the lodge-hosted frostmarks frame, it follows both download links of a tree from `stage -extension-unsigned` and compares each downloaded file's name and SHA-256 with `files.json`. | Both browsers pass. The report, in the PR body, shows: the 2 saved bookmarks, both in the web UI's nested folder and in `marksctl list-bookmarks -folder / -recursive`; the refresh counts (0, then 1 before the second save); the revoke; the download hashes; and that no window opened after setup (the runner records the browser's window count before and after each save); and how each browser's host permission was granted and its popup page was opened (test mode). | M | P2-S2, P2-S3 |
| P2-S5 | frostyard/lodge | **Pin the token endpoint's answer to an unknown client.** The extension's client check (P2-S1) reads it. `docs/specs/oauth.md` gains a rule for 1 request: a well-formed public-client refresh grant (`grant_type=refresh_token`, `client_id`, and the refresh token `frostmarks-client-check`, outside lodge's token grammar). For a client ID that lodge does not know, a revoked client and an unbound client deleted after 24 hours included, lodge answers 401 with JSON `error` `invalid_client`. For a known client, it answers 400 `invalid_grant`. lodge already answers so (v0.7.1, observed 2026-12-03); this step adds the rule and its test, and changes no code. | `make ci` green. Go test `TestTokenAnswersInvalidClientForAnUnknownOrRevokedClient`, with that exact request for every case, on the existing clock and revocation fixtures: an unknown ID, a client revoked through `RevokeClient`, and an unbound client after the sweep each get 401 `invalid_client`; a known client gets 400 `invalid_grant`. No release is needed. | S | – |

- **Done when:** in the sandbox, a bookmark saved from each browser's popup
  page appears in a nested folder of frostmarks' web UI. Each was saved with
  a folder and Save, and no window opened. The run is in test mode (P2-S4):
  the host permission is granted without the browser's prompt, and the popup
  page is opened in a tab, since a headless browser has neither the prompt
  nor the toolbar. The browser's real prompt and the toolbar click are
  observed in Phase 3 (Brian, 2026-12-04).

## Phase 3 — Release and first use (S)

Brian acts here: before P3-S1, he creates a free Mozilla add-ons developer
account and adds its API key and secret to frostmarks' Actions secrets as
`AMO_JWT_ISSUER` and `AMO_JWT_SECRET`. In P3-S3 he runs `release-finish.yml`
once Mozilla has signed version 0.3.0.

**Release v0.3.0 (2026-12-07).** `amo-validate.yml` passed on the commit that
Brian tagged `v0.3.0`. The release's signing then met a version that Mozilla
held for review, and `web-ext sign` gave up after 9 minutes: no release was
published. A rerun cannot finish it, and Mozilla may take a day or more
([ADR-0011](../adr/0011-finish-a-release-after-mozillas-review.md)). P3-S2
lets a release end pending and adds the workflow that finishes it, and P3-S3
finishes `v0.3.0` with it. The tag stays.

| Step | Repo | Work | Stop condition | Size | Depends on |
| --- | --- | --- | --- | --- | --- |
| P3-S1 | frostyard/frostmarks | After the secrets exist, run `amo-validate.yml` on the `main` commit that will be tagged (Brian or the owner), then ask Brian to tag the frostmarks release that holds Phase 2 (`make bump`). | `amo-validate.yml` on the exact commit to be tagged reports no validation error and no data-collection warning, with its run linked. The release tag exists and peels to that commit. | S | P2-S4 |
| P3-S2 | frostyard/frostmarks | **A release can end pending, and a second workflow finishes it** ([ADR-0011](../adr/0011-finish-a-release-after-mozillas-review.md)).<br>**`release.yml`:** the signing job waits at most 15 minutes for Mozilla's approval, with no shorter wrapper around it. If the version is signed, the run goes on as today. If the wait ends with the version still awaiting approval, and only then, the job succeeds with the output `state` set to `pending` and writes the add-on's ID and the version number to the run summary; the install check, the package and the release jobs do not run, and nothing is published. Any other signing failure still fails the run.<br>**`release-finish.yml`:** `workflow_dispatch` with the input `tag`, which runs only on `main`. Its build job, with no secret, refuses a tag that does not match `^v[0-9]+\.[0-9]+\.[0-9]+$`, whose commit is not an ancestor of `origin/main`, or that already has a GitHub release, and builds the tag's commit with the same targets and version as `release.yml`. Its fetch job holds the AMO key, checks out no code, runs nothing from an artifact, and asks Mozilla's API v5 for the version whose number is the tag's number. It requires channel `unlisted` and a signed file, downloads the file, and submits nothing and creates no version. Every entry of the signed file except `META-INF/` must equal the rebuilt Firefox build's entry byte for byte. The install check, the package and the release then run as in `release.yml`, from 1 shared definition (a reusable workflow). If the rebuild does not reproduce the submitted entries, the step stops and reports it; it does not loosen the comparison.<br>**Also:** `AGENTS.md`'s release paragraph and the design's release text match the workflows, and a change a user can see updates `site/content/`. The PR carries `risk:high` (release workflows, signing). | `make ci` green. Workflow checks (`internal/workflowcheck`): `TestOnlyTheSigningAndFetchJobsReadTheAMOSecrets` (the release's signing job, the finish workflow's fetch job and `amo-validate.yml`'s second job, none with `actions/checkout`), `TestPendingSigningPublishesNothing` (the install check, the package and the release need `needs.sign.outputs.state == 'signed'`), `TestFinishRunsOnlyOnMainWithATag` (the dispatch ref, the tag pattern, the ancestor check, and the refusal of an existing release) and `TestFinishSubmitsNothing` (no `web-ext sign`, no Upload Create, no version create). Go tests of the comparison command: `TestXPICompareIgnoresOnlyMetaInf`, `TestXPICompareRefusesAChangedEntry` and `TestXPICompareRefusesAnExtraEntry`. The finish workflow's first live run is P3-S3. | M | P3-S1 |
| P3-S3 | frostyard/frostmarks | **Finish `v0.3.0`.** Mozilla has signed version 0.3.0 (the developer hub shows it approved). Brian runs `release-finish.yml` on `main` with the tag `v0.3.0`. If Mozilla rejects the version, the step waits for a plan revision, and the next tag carries the fix. | The finish run succeeded: its fetch job found version 0.3.0 signed, the entry comparison passed, and Firefox ESR enabled the signed `.xpi`. Release `v0.3.0` exists, its assets hold that `.xpi` and the Chromium `.zip`, and `dpkg -c` of its `.deb` lists both, with `extension/files.json`. | S | P3-S2 |

- **Done when:** Brian's lodge runs lodge `vX.Y.Z` from P1-S3 and frostmarks
  from P3-S3. Brian downloads the extension from frostmarks' page in lodge,
  installs it in Firefox and in Chromium, connects, grants lodge's host in the browser's own permission prompt, and approves twice. He
  then saves a page from each browser with 1 toolbar click, a folder and Save, and no window opens. The
  bookmarklet still saves through its window. Brian reports this. Deploying
  both releases to lodge's host is the host's usual update, outside this
  plan.

## Later / ideas

- Updates without a manual install: a Firefox `update_url` that lodge
  serves, and Chromium by enterprise policy.
- Tags and notes in the popup.
- A write grant narrower than `/`, if hearth gains a grant per tool.

## Open questions

- None. Brian's decisions of 2026-12-02 are in the docs PR body.

## References

- Implements: [design/browser-extension.md](../design/browser-extension.md),
  [ADR-0010](../adr/0010-save-from-a-browser-extension-that-signs-in-through-lodge.md),
  [specs/api.md](../specs/api.md) (the tools it calls),
  [specs/lodge-app.md](../specs/lodge-app.md) (the web build it ships in)
- lodge:
  [ADR-0026](https://github.com/frostyard/lodge/blob/main/docs/adr/0026-admit-browser-extension-origins-on-the-oauth-and-gateway-routes.md),
  [lodge-http.md](https://github.com/frostyard/lodge/blob/main/docs/specs/lodge-http.md#oauth-routes),
  [oauth.md](https://github.com/frostyard/lodge/blob/main/docs/specs/oauth.md)
- Roadmap: [0001](0001-roadmap.md)
