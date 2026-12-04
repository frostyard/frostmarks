# The extension's source, for Mozilla's reviewers

Mozilla asks for the source of an unlisted add-on whose published files are
not the source itself, with reproducible build instructions. The release
uploads this directory's source archive with `web-ext sign
--upload-source-code` (docs/design/browser-extension.md, Build and release).

## What the published build is

`pnpm run build` (`extension/scripts/build.mjs`) runs Vite, which bundles
`src/background.ts` and `src/options.ts` into `background.js` and `options.js`,
writes `manifests/manifest.<target>.json` with the release's version, and
copies `src/options.html`. No source is minified (`minify: false`) and no
preprocessor rewrites it.

## Build it yourself

The release's Node is 24.21.0, pnpm comes from `corepack` at the version in
`package.json`, and every package is the one `pnpm-lock.yaml` pins.

```sh
cd extension
corepack enable
pnpm install --frozen-lockfile --ignore-scripts
EXTENSION_VERSION=X.Y.Z pnpm run build
```

The build writes the unsigned extension to `../build/extension/firefox/` and
`../build/extension/chromium/`, which is the tree that Mozilla signs for
Firefox. `X.Y.Z` is the version of the release that is being reviewed, and it
changes only the `version` field of each manifest.

## What is in the archive

The archive holds this `extension/` directory of the tagged commit: the
sources, the 2 manifests, `scripts/`, `package.json`, `pnpm-lock.yaml`,
`pnpm-workspace.yaml`, and the tool configurations. It holds no built file and
no dependency.
