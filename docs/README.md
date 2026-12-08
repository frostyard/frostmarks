# Documentation

Docs are split by the question they answer:

| Directory | Question | Contents |
| --- | --- | --- |
| [adr/](adr/) | **Why** did we choose this? | Architecture Decision Records — immutable once accepted; superseded, never edited |
| [design/](design/) | **How** does it fit together? | Living documents describing the current architecture |
| [specs/](specs/) | **What exactly** is the contract? | Precise, testable interface definitions |
| [plans/](plans/) | **When/in what order** do we build? | Roadmaps and phase plans; updated as work lands |

## Index

### Decisions (ADRs)

- [0001 — Record architecture decisions](adr/0001-record-architecture-decisions.md)
- [0002 — Agent-portable instruction surface](adr/0002-agent-portable-instruction-surface.md)
- [0003 — Verify gate, risk paths and corrections](adr/0003-verify-gate-risk-paths-and-corrections.md)
- [0004 — Serve the API over Connect on a private socket](adr/0004-serve-the-api-over-connect-on-a-private-socket.md)
- [0005 — Run the repository gate in Go](adr/0005-run-the-repository-gate-in-go.md)
- [0006 — Store bookmarks in SQLite with full-text search](adr/0006-store-bookmarks-in-sqlite-with-full-text-search.md)
- [0007 — Run on lodge from a hand-installed .deb](adr/0007-run-on-lodge-from-a-hand-installed-deb.md)
- [0008 — Build the web UI with React and lodge-ui](adr/0008-build-the-web-ui-with-react-and-lodge-ui.md)
- [0009 — Serve the Connect route with hearth's connectserver](adr/0009-serve-the-connect-route-with-hearths-connectserver.md)
- [0010 — Save from a browser extension that signs in through lodge](adr/0010-save-from-a-browser-extension-that-signs-in-through-lodge.md)
- [0011 — Finish a release after Mozilla's review](adr/0011-finish-a-release-after-mozillas-review.md)
- [0012 — Use the FrostUI suite web package](adr/0012-use-the-frostui-suite-web-package.md)

### Org-wide decisions

- [Org-wide decisions (frostyard/core ADRs)](org-adrs.md)

### Design

- [frostmarks](design/overview.md)
- [The browser extension](design/browser-extension.md)
- [Agent-ready repository](design/agent-ready-repository.md)

### Specs

- [API](specs/api.md)
- [CLI](specs/cli.md)
- [frostmarks as a lodge app](specs/lodge-app.md)

### Plans

- [0001 — Roadmap](plans/0001-roadmap.md)
- [0002 — The browser extension](plans/0002-browser-extension.md)

## Conventions

- **New docs start from their category's `TEMPLATE.md`** (in each directory).
- New decision → new ADR with the next number; if it reverses an old one, mark
  the old one `Superseded by NNNN` rather than editing it.
- Design docs are updated in place to always reflect reality.
- Specs change only alongside the code that implements them.
- Cross-links between categories are mandatory in both directions — see the
  documentation rules in [AGENTS.md](../AGENTS.md) (CLAUDE.md/GEMINI.md are
  symlinks to it, ADR-0002).
- Adding a doc means adding it to the index above.
