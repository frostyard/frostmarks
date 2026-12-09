# 0012 — Use the FrostUI suite web package

- **Status:** Accepted
- **Date:** 2026-12-09

## Context

[ADR-0008](0008-build-the-web-ui-with-react-and-lodge-ui.md) chose React with
`@frostyard/lodge-ui` (lodge's `ui/`, tagged `ui/vX.Y.Z`) and
`@frostyard/lodge-client` for `web/`.

On 2026-12-03 frostyard decided to move that look out of lodge. frostui's
[ADR-0015](https://github.com/frostyard/frostui/blob/main/docs/adr/0015-one-suite-kit-for-wails-apps-with-the-web-look.md)
decides that `@frostyard/lodge-ui` moves into frostui's `suite/web/` as
`@frostyard/frostui`, with its history, export paths and token names, and
goes on from 0.7.0 under the shared `suite/vX.Y.Z` tag series: one kit, one
palette
([ADR-0016](https://github.com/frostyard/frostui/blob/main/docs/adr/0016-the-suite-draws-the-web-looks-palette.md)),
for every frostyard app, lodge's web apps and Wails desktop apps alike.
Every app re-pins as it moves: lodge's `ui/` took no change from the move but
its last release, and has since left lodge, with the shell on the suite
package
([lodge ADR-0027](https://github.com/frostyard/lodge/blob/main/docs/adr/0027-the-ui-package-moves-to-frostui.md)).
The suite's web package is TypeScript for React, with the CSS and theme: it
is not the original Go/MyGo frostui kit, whose js/wasm was never a supported
web runtime (frostui's
[ADR-0005](https://github.com/frostyard/frostui/blob/main/docs/adr/0005-build-everywhere-with-freedesktop-parts-behind-build-tags.md),
which ADR-0008 already rejected for the browser).

## Decision

**`web/` uses `@frostyard/frostui`, the suite's `suite/web` package, in
place of `@frostyard/lodge-ui`**, and keeps `@frostyard/lodge-client` as the
lodge frame protocol. This ADR records the migration executed on 2026-12-04
(PR #51, commit 48d5a83), and supersedes ADR-0008. It adds no new
runtime decision: the only runtime change is which package the look comes
from.

`web/package.json` is the source of truth for the pins. As evidence at this
revision it pins `@frostyard/frostui` as
`github:frostyard/frostui#suite/v0.8.0&path:suite/web` and
`@frostyard/lodge-client` as
`github:frostyard/lodge#client/v0.3.2&path:client`.

Everything else ADR-0008 decided still holds, with the package renamed: the
React app in `web/`; the Connect client in JSON form that `protoc-gen-es`
generates into `web/src/gen/`, committed and checked by regeneration; the
Node tools running only in the nsl machine, with CI running the same targets;
the save page as a route of the same bundle and the bookmarklet opening its
canonical URL; and the bookmarklet link set through the DOM.

## Consequences

- The look and the later desktop controls come from one package and one tag
  series: a look update is a deliberate re-pin of `web/package.json` and its
  lockfile to a newer `suite/v*` tag, and `make web-css-check` checks the
  emitted CSS of FrostUI's Sheet, which `web-check` cannot see.
- The name `@frostyard/frostui` in `web/package.json` means the suite's web
  package, not the Go/MyGo kit; the browser still runs no WebAssembly UI.
- The switch moved the pin, the frozen lockfile, and the TypeScript, CSS and
  `@source` imports together (commit 48d5a83). That commit reports the built
  CSS byte-identical to the base's, content hash included.
- lodge's `ui/` is gone, and the suite package is the only home of the look:
  the move took no change of `ui/` but its last release.

## Alternatives considered

- **Stay on `@frostyard/lodge-ui`:** rejected because the look moved out of
  lodge and the old package takes no change but its last release; staying
  would freeze frostmarks out of the shared kit.
- **frostui's Go kit on js/wasm:** still rejected: the MyGo kit does not
  support the web as a runtime (frostui ADR-0005), and a canvas UI is heavy
  and weak for a phone and a screen reader. ADR-0008's other objection no
  longer holds: lodge's app frame policy includes `'wasm-unsafe-eval'` today
  ([lodge ADR-0025](https://github.com/frostyard/lodge/blob/main/docs/adr/0025-allow-webassembly-in-app-frames.md),
  in `internal/gateway/headers.go`), so a browser would compile the module.

## References

- Shapes: [design/overview.md](../design/overview.md), [specs/lodge-app.md](../specs/lodge-app.md)
- Supersedes: [ADR-0008](0008-build-the-web-ui-with-react-and-lodge-ui.md)
- Builds on: [ADR-0004](0004-serve-the-api-over-connect-on-a-private-socket.md), [ADR-0007](0007-run-on-lodge-from-a-hand-installed-deb.md)
- Built in: [plan 0001, phase 2](../plans/0001-roadmap.md#phase-2--the-lodge-app-and-the-pilot)
- Upstream: [frostui ADR-0015](https://github.com/frostyard/frostui/blob/main/docs/adr/0015-one-suite-kit-for-wails-apps-with-the-web-look.md), [frostui ADR-0016](https://github.com/frostyard/frostui/blob/main/docs/adr/0016-the-suite-draws-the-web-looks-palette.md), [lodge ADR-0018](https://github.com/frostyard/lodge/blob/main/docs/adr/0018-a-ui-package-beside-the-client.md), [lodge ADR-0027](https://github.com/frostyard/lodge/blob/main/docs/adr/0027-the-ui-package-moves-to-frostui.md)
