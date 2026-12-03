// ExtensionDownloads.tsx shows the browser extension's 2 files (docs/design/
// browser-extension.md, Build and release). The links are outside the app's
// router, so every route shows them, and they appear only when lodge's manifest
// parses: lodge answers a missing path with the web UI's index.html, so a failed
// load arrives as a page rather than a 404.

import { useEffect, useState } from "react";

/** FILES_URL is the extension's manifest, relative to the app's base URL. */
const FILES_URL = `${import.meta.env.BASE_URL}extension/files.json`;

/** NAME is 1 archive's name: a plain file name, and no path. */
const NAME = /^[a-z0-9][a-z0-9.-]*\.(xpi|zip)$/;

/** ExtensionFile is 1 file of the extension's manifest. */
export interface ExtensionFile {
  /** name is the file's name, in the extension directory. */
  name: string;
  /** size is the file's size in bytes. */
  size: number;
  /** sha256 is the file's SHA-256, in lower-case hexadecimal. */
  sha256: string;
  /** signed is true for the release's signed Firefox add-on. */
  signed: boolean;
}

/** oneFile returns 1 file of a parsed manifest, or null when it is malformed. */
function oneFile(value: unknown): ExtensionFile | null {
  if (typeof value !== "object" || value === null) return null;
  const file = value as Record<string, unknown>;
  const { name, size, sha256, signed } = file;
  if (typeof name !== "string" || !NAME.test(name)) return null;
  if (typeof size !== "number" || !Number.isInteger(size) || size <= 0) return null;
  if (typeof sha256 !== "string" || !/^[0-9a-f]{64}$/.test(sha256)) return null;
  if (typeof signed !== "boolean") return null;
  return { name, size, sha256, signed };
}

/** parseFiles returns the manifest's files, or null when it is not a manifest. */
export function parseFiles(value: unknown): ExtensionFile[] | null {
  if (typeof value !== "object" || value === null) return null;
  const files = (value as Record<string, unknown>).files;
  if (!Array.isArray(files) || files.length === 0) return null;
  const out: ExtensionFile[] = [];
  for (const value of files) {
    const file = oneFile(value);
    if (file === null) return null;
    out.push(file);
  }
  return out;
}

/** ExtensionDownloads is the row of download links, empty when there is none. */
export function ExtensionDownloads() {
  const [files, setFiles] = useState<ExtensionFile[] | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      try {
        const response = await fetch(FILES_URL, { signal: controller.signal });
        if (!response.ok) return;
        setFiles(parseFiles(await response.json()));
      } catch {
        // No manifest, or the index fallback: the links stay hidden.
      }
    })();
    return () => controller.abort();
  }, []);
  if (files === null) return null;
  return (
    <section
      aria-label="Browser extension"
      className="flex shrink-0 flex-wrap items-center gap-2 border-separator border-t px-3 py-2 text-secondary"
    >
      <span className="min-w-0 flex-1">Save pages with the browser extension:</span>
      {files.map((file) => (
        <a
          key={file.name}
          download={file.name}
          href={`${import.meta.env.BASE_URL}extension/${file.name}`}
          className="text-accent hover:underline"
        >
          {file.name.endsWith(".xpi") ? "Download for Firefox" : "Download for Chromium"}
        </a>
      ))}
    </section>
  );
}
