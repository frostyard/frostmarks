# Plan: The browser extension

This plan builds a toolbar extension for Firefox and Chromium. It saves the
current tab as a bookmark from a popup, with a folder picker, and opens no
window. It signs in with lodge's OAuth, and saves through frostmarks' tools on
lodge's MCP gateway. lodge first changes to admit an extension's origin on
those routes
([lodge ADR-0026](https://github.com/frostyard/lodge/blob/main/docs/adr/0026-admit-browser-extension-origins-on-the-oauth-and-gateway-routes.md)).
The design is [design/browser-extension.md](../design/browser-extension.md),
and the decision is
[ADR-0010](../adr/0010-save-from-a-browser-extension-that-signs-in-through-lodge.md).
It replaces the roadmap's "Later / ideas" line for an extension
([roadmap](0001-roadmap.md#later--ideas)). The bookmarklet stays.

**Browser checks.** The browser checks run in the Incus project
`openbot-sandbox` (remote `minideb`), in an ephemeral container that is
deleted after each run. They use Debian 13's Firefox ESR (153 or later) and
Chromium (156 or later), headless, with no Selenium. A run uses lodge's
development build (`make e2e-build`, `dev/e2e.sh`, its fixed admin identity).
A logging forwarder in front of lodge records each request's method, `Origin`
and fetch metadata, and lodge's status. Each run grants the host permission
the way a user does, and records `permissions.contains` for lodge's origin
before the first request.

## Phase 1 — lodge admits extension origins (M + M + S)

Implements
[lodge ADR-0026](https://github.com/frostyard/lodge/blob/main/docs/adr/0026-admit-browser-extension-origins-on-the-oauth-and-gateway-routes.md)
and changes lodge's
[lodge-http.md](https://github.com/frostyard/lodge/blob/main/docs/specs/lodge-http.md#oauth-routes).

| Step | Repo | Work | Stop condition | Size | Depends on |
| --- | --- | --- | --- | --- | --- |
| P1-S1 | frostyard/lodge | **A browser harness, with no change to lodge's code.** `dev/extension-e2e/`: a minimal MV3 extension, with 1 source and 2 manifests (Chromium with a fixed public `key`, Firefox with a fixed gecko ID), the forwarder, and a runner, `make extension-e2e` (in the Incus sandbox above). The extension's background does what the design's setup does: register, `launchWebAuthFlow` to `/oauth/authorize`, the consent POST (approved by the development build's admin), the callback, `state` and PKCE checks, token, refresh, MCP `initialize`, `tools/list`, 1 tool call to the development build's hearth app `notelite`, and revoke. The runner writes a report: for each browser and request, the method, path, `Origin`, `Sec-Fetch-Site`, status, and whether an `OPTIONS` was sent. | A run on `main` is in the PR body. It shows, for each browser, `permissions.contains` true for lodge's origin, and `POST /oauth/register` refused with 403 "browsers may not call lodge's OAuth routes". It also says whether either browser sent an `OPTIONS` with the permission granted. **If one did, the step stops there:** ADR-0026 is amended before P1-S2 starts. | M | – |
| P1-S2 | frostyard/lodge | **ADR-0026.** Step 2 of `oauthRequest` (`internal/gateway/oauth.go`) and of the gateway (`internal/gateway/connect.go`) admits exactly 1 `Origin` that matches `^chrome-extension://[a-p]{32}$` or `^moz-extension://[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`. Use 1 shared function, `extensionOrigin(string) bool`. Every other value, and more than 1 header, keeps today's 403 and line. The routes are exactly ADR-0026's list. `lodge-http.md` changes step 2 of the OAuth routes and of the gateway; `oauth.md` notes extension clients. ADR-0026 stays Proposed. Must not change: Host, method, peer and bearer checks, the consent and grants pages, `/oauth/authorize`, `/gateway/events`, `/nats`, `/app/…`, the content node. | `make ci` and `make mcp-e2e` green; `make extension-e2e` green in both browsers, from register through revoke, with no `OPTIONS` sent, its report in the PR body. Tests: `TestOAuthRoutesOriginRule` and `TestGatewayOriginRule`, each a table over every route of the list: no `Origin` passes; 1 valid `chrome-extension://` and 1 valid `moz-extension://` pass to the next check (a missing token is still 401 on the gateway); `https://example.com`, `null`, `chrome-extension://abc`, `chrome-extension://<32 a-p>/x`, an upper-case UUID, a UUID with a suffix, and 2 `Origin` headers are 403 with today's line; `OPTIONS` is still 405. `TestExtensionOriginStaysRefusedElsewhere`: a valid extension `Origin` on a consent POST, `/gateway/events`, `/nats` and `/app/<id>/connect/…` gets today's refusal. Reverting the change fails the passing cases. The PR carries `risk:high`. | M | P1-S1 |
| P1-S3 | frostyard/lodge | Ask Brian to tag the lodge release that holds P1-S2 (`make bump`). | Release `vX.Y.Z` observed on GitHub, with its `.deb`. | S | P1-S2 |

- **Done when:** against lodge's development build from the release tag,
  `make extension-e2e` shows both browsers registering, signing in through
  the consent page, refreshing, calling a gateway tool and revoking, with no
  `OPTIONS` request. In the same report, a request with
  `Origin: https://example.com` to `/oauth/register` gets 403.

## Phase 2 — The extension (M + S + M + M)

Implements [design/browser-extension.md](../design/browser-extension.md) and
[ADR-0010](../adr/0010-save-from-a-browser-extension-that-signs-in-through-lodge.md).
The steps use lodge's development build from P1-S2's merge onward, with
frostmarks staged as app `marks`, as the spike did.

| Step | Repo | Work | Stop condition | Size | Depends on |
| --- | --- | --- | --- | --- | --- |
| P2-S1 | frostyard/frostmarks | **Setup and the background.** `extension/`: a TypeScript project on `web/`'s toolchain, with its own `package.json`, in the nsl machine. Targets: `make extension-check` (Biome, tsc, Vitest), which joins `make ci`, and `make extension-build`, which writes `build/extension/{firefox,chromium}/`. The 2 manifests, with the permissions, the optional host permissions, the fixed Chromium `key` and the gecko ID, as the design's Parts table says. The background holds: lodge's address rules; setup steps 1 to 5, each saved before the next; the token store, with 1 storage write for each rotated pair and serialized refresh; an MCP client for Streamable HTTP (`initialize`, `tools/list`, `tools/call`, `Mcp-Session-Id`, a new session on 404); the retry rules; and Sign out. The options page shows the design's states. B13: `/extension` joins Dependabot's `npm` `directories`. B6: `extension/package.json` and its lock file join `.github/risk-paths.json` at `L1`, as `web/`'s do. | `make ci` green. Vitest tests: `setup resumes at the first step not done`, `client is reused only for the same origin and redirect URI`, `invalid_client clears the client and registers again`, `state mismatch refuses the code`, `concurrent calls refresh once`, `rotated pair is written in 1 storage write`, `401 is retried once after a refresh`, `a failure after send is not retried`, `tools/list decides Ready, Waiting and Read only`, `tools/list_changed lists the tools again`, `Open approval page reuses the stored link`, `sign out clears state when revoke fails`, `an http address is refused except on 127.0.0.1 and localhost`. | M | P1-S2 |
| P2-S2 | frostyard/frostmarks | **The popup.** The title (editable) and URL of the active tab, the folder picker (`marks_list_folders` `/` recursive, starting on the last folder or on `/`), Save (`marks_create_bookmark`), and the result line, as in the design's Saving section. Save is off for a URL that is not http or https, and without `marks_create_bookmark` in the tool list. | `make ci` green. Vitest tests: `save is off for a non-http tab`, `save is off when only read is approved`, `a missing last folder falls back to /`, `already_exists shows the tool's text`, `a failure after send says Not sure it was saved`, `an insufficient_scope error reloads the folders`. | S | P2-S1 |
| P2-S3 | frostyard/frostmarks | **Release and download.** `release.yml` builds the extension; signs the Firefox build with `web-ext sign --channel unlisted` and the secrets `AMO_JWT_ISSUER` and `AMO_JWT_SECRET`; zips the Chromium build; and passes both files to `make deb` in the same run. A failed or timed-out signing fails the release before the `.deb`. `internal/cmd/stage` puts the 2 files and `extension/files.json` (name, size, SHA-256) under the web build's `extension/`. `internal/cmd/debcheck` fails on a missing file, a hash that differs, or an `.xpi` with no `META-INF/` Mozilla signature. The web UI shows the 2 download links (`<a download>`, outside the router) only when `extension/files.json` loads and parses. `site/content/` gains an install page: Firefox "Install Add-on From File", Chromium "Load unpacked". A pull request builds and checks the unsigned extension, with no secret. | `make ci` green. Go tests: `TestStagePutsExtensionFilesAndManifest`, `TestDebcheckRefusesUnsignedXPI`, `TestDebcheckRefusesHashMismatch`. Vitest: `download links hidden when files.json is the index fallback`. The PR carries `risk:high` (release workflow, stage, debcheck). | M | P2-S1 |
| P2-S4 | frostyard/frostmarks | **The browser check.** `dev/extension-e2e/` runs the real extension (P2-S2's build, unsigned Firefox as a temporary add-on, Chromium unpacked with its fixed ID) against lodge's development build with frostmarks staged, in the Incus sandbox above. It runs setup with both approvals (`marks:read` and `marks:write` on `/`), lists `/` recursively, and saves into a nested folder from the popup. It forces the access token to expire and saves again. It signs out and checks that the refresh token is refused. From the lodge-hosted frostmarks frame, it follows both download links of a locally staged `.deb` tree and compares each file's SHA-256 with `files.json`. | Both browsers pass. The report, in the PR body, shows: the 2 saved bookmarks (from `marksctl list-bookmarks -folder / -recursive`, with their nested folder); that the second save came after a refresh; the revoke; the download hashes; and that no window opened after setup (the runner records the browser's window count before and after each save). | M | P2-S2, P2-S3 |

- **Done when:** in the sandbox, a bookmark saved from each browser's popup
  appears in a nested folder of frostmarks' web UI. Each was saved with 1
  toolbar click, a folder and Save, and no window opened.

## Phase 3 — Release and first use (S)

Brian acts here: before P3-S1, he creates a free Mozilla add-ons developer
account and adds its API key and secret to frostmarks' Actions secrets as
`AMO_JWT_ISSUER` and `AMO_JWT_SECRET`.

| Step | Repo | Work | Stop condition | Size | Depends on |
| --- | --- | --- | --- | --- | --- |
| P3-S1 | frostyard/frostmarks | Ask Brian to tag the frostmarks release that holds Phase 2 (`make bump`), after the secrets exist. | Release `vX.Y.Z` observed. Its assets hold the signed `.xpi` (with `META-INF/` signature files) and the Chromium `.zip`. `dpkg -c` of its `.deb` lists both, with `extension/files.json`. | S | P2-S4 |

- **Done when:** Brian's lodge runs lodge `vX.Y.Z` from P1-S3 and frostmarks
  from P3-S1. Brian downloads the extension from frostmarks' page in lodge,
  installs it in Firefox and in Chromium, connects, and approves twice. He
  then saves a page from each browser with a click, a folder and Save. The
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
