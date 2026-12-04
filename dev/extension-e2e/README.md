# The extension's browser checks

`make extension-e2e` runs the real extension in headless Firefox ESR and
Chromium against lodge's development build with frostmarks staged, in the Incus
sandbox, and writes `build/extension-e2e-report/report.{json,md}`. It implements
P2-S4 of [plan 0002](../../docs/plans/0002-browser-extension.md).

## Needs

Incus with the `minideb` remote and the `openbot-sandbox` project
(`/var/lib/openbot/OpenBot/Shared/incus-sandbox.md`), the repository's nsl
machine (`NSL_MACHINE`), and the network: it clones lodge at `LODGE_SHA`, and
the container installs its browsers.

It builds the E2E extension (`make extension-build E2E=1`), the web UI, the
binaries and install tree (`internal/cmd/stage -extension-unsigned`), the
forwarder, and lodge at `LODGE_SHA`. It changes neither lodge's tree nor a
release artifact.

## Checks

For each browser, in a fresh profile:

1. **Setup** through the real options page and lodge's consent pages: a trusted
   click on Connect grants the host permission and `permissions.contains` is
   true before the first request; the sign-in and the access request for
   `marks:read` and `marks:write` on `/` are approved, and the page is Ready.
2. **The popup** lists `/` recursively from a nested folder seeded through
   `marksctl`, and saves 2 distinguishable bookmarks there. The first save is
   under 30 seconds after the token; the run waits past 50 seconds and saves
   again. The forwarder must show 0 refresh-token POSTs before the first save,
   exactly 1 between the saves, and that one before the second
   `marks_create_bookmark`. No browser window may open after setup.
3. **Sign out** posts `/oauth/revoke`, and lodge refuses the refresh token the
   extension held. Those values stay in the runner's memory, not the report.
4. **The web UI** at `/marks/` shows both titles in the nested folder, and the
   2 download links from the staged unsigned tree match `extension/files.json`
   by name and SHA-256.

The E2E build is never released: it compiles in a 60-second access token, a
10-second refresh threshold, and the page hooks. A release build holds none.

## Headless notes

A headless browser has no toolbar, and WebDriver BiDi refuses to navigate a tab
to `moz-extension:`. The E2E build opens `options.html` at install and
`popup.html` in an inactive tab when asked; the popup is the real page, only its
container is a tab. Headless Firefox has no optional-permission prompt, so a
pref suppresses it while the real `permissions.request` runs; headless Chromium
has none, so the E2E Chromium manifest grants the loopback hosts at install, as
lodge's own checks do. The ordinary manifest is unchanged.

`runner/checks.mjs` holds the save-window rules and `runner/flow.test.mjs`
proves each fails on its own synthetic log, before the browsers.
