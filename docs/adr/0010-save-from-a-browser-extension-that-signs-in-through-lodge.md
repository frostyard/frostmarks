# 0010 — Save from a browser extension that signs in through lodge

- **Status:** Proposed
- **Date:** 2026-12-02

## Context

- **The bookmarklet saves through a window.** It opens lodge's
  `/marks/save` with the page's URL and title, in a new window, where the
  save page picks the folder
  ([lodge-app.md, The save page](../specs/lodge-app.md#the-save-page)). The
  window is the step its user wants to remove.
- **lodge admits a browser only as a page of its own.** Each `/app/marks/…`
  request needs lodge's exact `Origin`
  ([lodge ADR-0005](https://github.com/frostyard/lodge/blob/main/docs/adr/0005-browsers-sign-in-with-their-tailnet-identity.md)).
  An extension's popup has another origin, so it cannot call the app's
  Connect route.
- **lodge already gives agents frostmarks' tools.** A client signs in with
  lodge's OAuth 2.1, an admin approves it on the consent page, and the
  client calls `marks_*` tools on `/gateway/mcp` within its principal's
  grant
  ([lodge ADR-0023](https://github.com/frostyard/lodge/blob/main/docs/adr/0023-lodge-issues-agent-access-through-oauth-and-a-consent-page.md),
  [lodge ADR-0024](https://github.com/frostyard/lodge/blob/main/docs/adr/0024-agents-reach-apps-on-hearth-through-one-mcp-gateway.md)).
  `marks_list_folders` and `marks_create_bookmark` are what a save needs.
- **lodge refused an extension until its ADR-0026.** Its OAuth routes and
  gateway answered 403 to any `Origin`, an extension's included.
  [lodge ADR-0026](https://github.com/frostyard/lodge/blob/main/docs/adr/0026-admit-browser-extension-origins-on-the-oauth-and-gateway-routes.md)
  admits `chrome-extension://` and `moz-extension://` origins there.
- **The extension runs in Firefox and in Chromium**, installed from
  frostmarks itself, with no store listing. Firefox installs only an add-on
  that Mozilla has signed. Mozilla signs an unlisted add-on for a developer
  account's API key, and does not publish it.

## Decision

- **frostmarks ships 1 browser extension (Manifest V3) for Firefox and
  Chromium.** It is a toolbar button with a popup: the tab's title, which
  can be edited, the tab's URL, a folder picker and Save. It saves with no
  window.
- **The extension is an MCP client of lodge's gateway.** It signs in with
  lodge's OAuth, as any MCP client does:
  - dynamic registration, with the browser's own redirect URI;
  - `/oauth/authorize` through the browser's web-auth flow, with PKCE;
  - the admin's approval on lodge's consent page.
  It then asks for its access with `request_access`, and calls
  `marks_list_folders` and `marks_create_bookmark`.
- **It asks for `marks:read` and `marks:write` on the root folder `/`.** The
  admin approves or declines them on the consent page, and can remove them
  later on lodge's grants page.
- **lodge's address is the extension's 1 setting.** The extension asks for
  its host permission on that address before it signs in.
- **frostmarks builds, signs and serves the extension.** A release builds a
  Firefox `.xpi`, which Mozilla signs as an unlisted add-on, and a Chromium
  `.zip`. The `.deb` puts both in the web build, so lodge serves them under
  `/app/marks/`. The web UI links to them. Chromium loads the `.zip` with
  "Load unpacked". Its manifest carries a public key, so its ID, and with
  it its redirect URI, is the same on every install.
- **The bookmarklet and the save page stay.** They need no extension.
- **frostmarks' Go code is unchanged.** The extension uses tools that the
  app already exposes to agents, and frostmarks still works with no lodge.
  Only the extension needs lodge.

## Consequences

- A save is 1 click on the toolbar, a folder, and Save.
- The first use needs 2 approvals on lodge's consent page: the sign-in and
  the access request. After that the extension refreshes its own token.
  Each refresh token lives 30 days and rotates at every refresh.
- frostmarks gains a second front end in TypeScript (`extension/`), built
  in the nsl machine as `web/` is, and a release step that sends the
  Firefox build to Mozilla for signing. That step needs a Mozilla
  developer account's API key in the repository's CI secrets.
- A Firefox install updates only when its user installs the new `.xpi`.
  Chromium's unpacked install updates only when it is loaded again.
- The extension holds a refresh token in the browser's extension storage.
  A token that leaks reaches only the principal's grant, and lodge's
  grants page can revoke its client.
- `marks:write` on `/` lets the client call every tool that needs
  `marks:write`: edit, move and delete bookmarks, and create, rename and
  delete folders. A grant cannot be narrowed to 1 tool. The extension
  calls only `marks_create_bookmark`. A leaked token can do the rest until
  the client is revoked.

## Alternatives considered

- **A smaller save window.** The window is what the extension removes.
- **Pair the extension with a code from lodge.** lodge already issues
  access to clients through OAuth and its consent page. A second
  mechanism would duplicate it.
- **List the extension in the browsers' stores.** That publishes a
  personal tool and adds a store review to each release.
- **Grant write access to chosen folders only.** The consent page can only
  approve or decline the items that a request names. The extension cannot
  name folders before it may read them, so this would need a third
  approval. The grants page can narrow a grant later.
- **Write to 1 inbox folder only.** A leaked token would reach only that
  folder, but the popup could not pick a folder, which is its purpose.

## References

- Shapes: [design/browser-extension.md](../design/browser-extension.md),
  [design/overview.md](../design/overview.md)
- Built in: [plan 0002](../plans/0002-browser-extension.md)
- Builds on:
  [ADR-0007](0007-run-on-lodge-from-a-hand-installed-deb.md),
  [ADR-0008](0008-build-the-web-ui-with-react-and-lodge-ui.md),
  [lodge ADR-0024](https://github.com/frostyard/lodge/blob/main/docs/adr/0024-agents-reach-apps-on-hearth-through-one-mcp-gateway.md),
  [lodge ADR-0026](https://github.com/frostyard/lodge/blob/main/docs/adr/0026-admit-browser-extension-origins-on-the-oauth-and-gateway-routes.md)
