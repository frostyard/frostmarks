# The browser extension

Living document. Rationale:
[ADR-0010](../adr/0010-save-from-a-browser-extension-that-signs-in-through-lodge.md),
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
| `manifest.json` (2 builds) | MV3. Permissions: `activeTab`, `storage`, `identity`. Host permission on lodge's address is optional and asked for at setup. Chromium: a background service worker and a `key`, so the ID is fixed. Firefox: background scripts and `browser_specific_settings.gecko.id`. |
| background | Holds the tokens and the MCP session. It is the only part that talks to lodge. A refresh runs only here, 1 at a time. |
| options page | lodge's address, Connect, the state of the sign-in, Sign out. |
| popup | The tab's title (editable) and URL, the folder picker, Save, and the result. |

### Setup (once per browser)

1. The user types lodge's address (`https://lodge.example.com`) on the
   options page. The extension asks the browser for its host permission on
   that origin.
2. **Register:** `POST /oauth/register` with `client_name` "frostmarks
   extension (Firefox)" or "(Chromium)", the redirect URI from
   `identity.getRedirectURL()`, and `token_endpoint_auth_method` `none`.
   The client ID is kept.
3. **Sign in:** `identity.launchWebAuthFlow` opens `/oauth/authorize` with
   PKCE `S256` and scope `mcp`. The admin approves the sign-in on lodge's
   consent page, which redirects with the code. `POST /oauth/token` swaps
   the code for an access token (1 hour) and a refresh token (30 days).
4. **Access:** the background opens an MCP session on `/gateway/mcp` and
   calls `request_access` for app `marks`, with the items `marks:read` and
   `marks:write`, each on the folder `/`. It opens the returned consent link
   in a tab. The admin approves it. The options page shows "Waiting for
   approval" until `marks_list_folders` succeeds.

### Saving

1. The popup reads the active tab's URL and title. Save is off for a URL
   that is not `http` or `https`.
2. It asks the background for the folders (`marks_list_folders`, `/`,
   recursive). The picker starts on the folder used last, kept in
   the extension's local storage area, or on `/`.
3. Save calls `marks_create_bookmark` with `url`, `title` and `folder`.
   The popup shows "Saved to `<folder>`", or the tool error's text, for
   example `the URL … is already bookmarked in …`.

### Tokens and the session

- The tokens, the client ID and lodge's address are in the extension's local
  storage area, never in its synced area.
- Before a call, an access token that ends within 1 minute is refreshed.
  The refresh is serialized in the background: lodge revokes a whole token
  family when a refresh token is used twice.
- The MCP session's `Mcp-Session-Id` is kept in memory. On a 404 for the
  session, or a new service worker, the background opens a new one.
- A 401 after a refresh, or a refused refresh, clears the tokens. The popup
  then says "Sign in again" and links to the options page.
- Sign out calls `/oauth/revoke` on the refresh token and clears storage.

### Build and release

- The source is in `extension/`, in TypeScript, with the toolchain of
  `web/` (pnpm, Biome, TypeScript, Vitest, Vite), and it runs only in the
  nsl machine. `make extension-build` writes `build/extension/firefox/`
  and `build/extension/chromium/`.
- The extension's version is the release's `X.Y.Z`.
- A `vX.Y.Z` release signs the Firefox build as an unlisted add-on with
  Mozilla's API (`web-ext sign --channel unlisted`). The key and secret
  are CI secrets. It zips the Chromium build.
- `make deb` puts `frostmarks-X.Y.Z.xpi` and `frostmarks-X.Y.Z-chromium.zip`
  under the web build's `extension/`. lodge serves them at
  `/app/marks/extension/…`. The web UI links to them, and the release
  attaches both files.

## Operational notes

- **The extension needs lodge with ADR-0026.** An older lodge answers 403
  "browsers may not call lodge's OAuth routes" at registration.
- **A preflight 405 on `/oauth/register`** means that the host permission
  on lodge is missing. Setup step 1 asks for it again.
- **Every sign-in and access request waits for an admin** on lodge's
  consent page. A client that no consent binds is deleted after 24 hours,
  and setup then starts again at Register.
- **Revoking:** lodge's grants page revokes the extension's client or one
  of its items. The next call fails, and the popup says so.
- **Firefox install:** "Install Add-on From File" with the `.xpi`.
  **Chromium:** unzip the `.zip`, then "Load unpacked" in developer mode.

## References

- Rationale:
  [ADR-0010](../adr/0010-save-from-a-browser-extension-that-signs-in-through-lodge.md),
  [lodge ADR-0026](https://github.com/frostyard/lodge/blob/main/docs/adr/0026-admit-browser-extension-origins-on-the-oauth-and-gateway-routes.md)
- Contracts: [specs/api.md](../specs/api.md),
  [specs/lodge-app.md](../specs/lodge-app.md)
- Fits in: [overview.md](overview.md)
- Built in: [roadmap](../plans/0001-roadmap.md#later--ideas) (its plan
  follows this design)
