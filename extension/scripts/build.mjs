// Build the 2 unsigned extension targets into build/extension/{firefox,chromium}/.
// The version is the release's X.Y.Z; an unreleased build keeps the package's
// 0.0.0 until the release step sets EXTENSION_VERSION.
import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "vite";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const outRoot = resolve(root, "../build/extension");
const pkg = JSON.parse(await readFile(resolve(root, "package.json"), "utf8"));
const version = process.env.EXTENSION_VERSION ?? pkg.version;

async function bundle(entry, fileName, outDir) {
  await build({
    root,
    configFile: false,
    logLevel: "warn",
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
  await writeFile(resolve(outDir, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  await cp(resolve(root, "src/options.html"), resolve(outDir, "options.html"));
  await bundle("src/options.ts", "options.js", outDir);
  await cp(resolve(root, "src/popup.html"), resolve(outDir, "popup.html"));
  await bundle("src/popup.ts", "popup.js", outDir);
}
