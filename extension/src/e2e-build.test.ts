import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { describe, expect, it } from "vitest";

// The build script is the only place the E2E flag enters: these tests run it
// with the flag off and on, and read the compiled background. The ordinary
// build must hold neither the 60-second lifetime nor the browser checks'
// hooks.
const root = new URL("..", import.meta.url).pathname;

function builtFile(e2e: boolean, target: string, name: string): string {
  const out = mkdtempSync(join(tmpdir(), "frostmarks-build-"));
  try {
    execFileSync(process.execPath, ["scripts/build.mjs"], {
      cwd: root,
      env: { ...process.env, E2E: e2e ? "1" : "", EXTENSION_OUT: out },
      stdio: "pipe",
      timeout: 120_000,
    });
    return readFileSync(join(out, target, name), "utf8");
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
}

describe("the extension build", () => {
  it("an ordinary build stays ordinary", () => {
    const bundle = builtFile(false, "firefox", "background.js");
    expect(bundle).toContain("e2e: false");
    expect(bundle).not.toContain("e2ePopup");
    const chromium = JSON.parse(builtFile(false, "chromium", "manifest.json"));
    expect(chromium.host_permissions).toBeUndefined();
  });
  it("E2E=1 compiles the browser checks' hooks in", () => {
    const bundle = builtFile(true, "firefox", "background.js");
    expect(bundle).toContain("e2e: true");
    expect(bundle).toContain("e2ePopup");
    const chromium = JSON.parse(builtFile(true, "chromium", "manifest.json"));
    expect(chromium.host_permissions).toContain("http://127.0.0.1/*");
    const firefox = JSON.parse(builtFile(true, "firefox", "manifest.json"));
    expect(firefox.host_permissions).toBeUndefined();
  });
});
