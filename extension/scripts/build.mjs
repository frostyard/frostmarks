// Build the 2 unsigned extension targets into build/extension/{firefox,chromium}/.
// The version is the release's X.Y.Z; an unreleased build keeps the package's
// 0.0.0 until the release step sets EXTENSION_VERSION. E2E=1 is the browser
// checks' build: it compiles the extension with the 60-second token lifetime
// and the harness hooks in, and is never released.
import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "vite";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const outRoot = process.env.EXTENSION_OUT ? resolve(process.env.EXTENSION_OUT) : resolve(root, "../build/extension");
const pkg = JSON.parse(await readFile(resolve(root, "package.json"), "utf8"));
const version = process.env.EXTENSION_VERSION ?? pkg.version;
const e2e = process.env.E2E === "1";

async function bundle(entry, fileName, outDir) {
  await build({
    root,
    configFile: false,
    logLevel: "warn",
    define: { __FROSTMARKS_E2E__: JSON.stringify(e2e) },
    build: {
      outDir,
      emptyOutDir: false,
      minify: false,
      target: "firefox140",
      rollupOptions: {
        input: resolve(root, entry),
        output: { format: "iife", entryFileNames: fileName },
      },
    },
  });
}

for (const target of ["firefox", "chromium"]) {
  const outDir = resolve(outRoot, target);
  await rm(outDir, { recursive: true, force: true });
  await mkdir(outDir, { recursive: true });
  await bundle("src/background.ts", "background.js", outDir);
  const manifest = JSON.parse(await readFile(resolve(root, `manifests/manifest.${target}.json`), "utf8"));
  manifest.version = version;
  // Headless Chromium has no optional-permission prompt, so the browser
  // checks' Chromium build grants the loopback hosts at install. The
  // extension still asks, and checks, the permission at setup. The ordinary
  // build and every release keep the manifest as it is.
  if (e2e && target === "chromium") {
    manifest.host_permissions = [...(manifest.host_permissions ?? []), "http://127.0.0.1/*", "http://localhost/*"];
  }
  await writeFile(resolve(outDir, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  await cp(resolve(root, "src/options.html"), resolve(outDir, "options.html"));
  await bundle("src/options.ts", "options.js", outDir);
  await cp(resolve(root, "src/popup.html"), resolve(outDir, "popup.html"));
  await bundle("src/popup.ts", "popup.js", outDir);
}
