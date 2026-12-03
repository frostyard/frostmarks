// ExtensionDownloads.test.tsx checks the extension's download links: they show
// only when the manifest loads and parses, and lodge's index.html fallback hides
// them.

import { render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App } from "./App";
import { ExtensionDownloads, parseFiles } from "./ExtensionDownloads";
import { fakeAPI } from "./testing/fakeApi";
import { fakeLodge } from "./testing/fakeLodge";

/** FILES is the manifest of 2 good files. */
const FILES = {
  files: [
    { name: "frostmarks-firefox.xpi", size: 4096, sha256: "a".repeat(64), signed: true },
    { name: "frostmarks-chromium.zip", size: 8192, sha256: "b".repeat(64), signed: true },
  ],
};

/** answer makes fetch answer 1 response with a body. */
function answer(body: string, ok = true): void {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => ({ ok, json: async () => JSON.parse(body) })),
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("ExtensionDownloads", () => {
  it("shows 1 download link for each archive of a parsed manifest", async () => {
    answer(JSON.stringify(FILES));
    render(<ExtensionDownloads />);
    await waitFor(() => {
      expect(screen.getByLabelText("Browser extension")).toBeTruthy();
    });
    const links = screen.getAllByRole("link");
    expect(links.map((link) => link.getAttribute("download"))).toEqual([
      "frostmarks-firefox.xpi",
      "frostmarks-chromium.zip",
    ]);
    expect(links.every((link) => link.hasAttribute("download"))).toBe(true);
  });

  it("download links hidden when files.json is the index fallback", async () => {
    answer("<!doctype html><html><body>Bookmarks</body></html>");
    render(<ExtensionDownloads />);
    // The fallback is a page, and its parse throws; the links stay hidden.
    await waitFor(() => {
      expect(screen.queryByLabelText("Browser extension")).toBeNull();
    });
    expect(screen.queryAllByRole("link")).toHaveLength(0);
  });

  it("hides the links when a hash is not 1 of 64 hex digits", async () => {
    answer(JSON.stringify({ files: [{ ...FILES.files[0], sha256: "not a hash" }] }));
    render(<ExtensionDownloads />);
    await waitFor(() => {
      expect(screen.queryByLabelText("Browser extension")).toBeNull();
    });
  });
});

describe("the download row's box", () => {
  it("sits outside the route's box in a bounded column, on both routes", async () => {
    for (const route of ["/", "/save?url=https%3A%2F%2Fexample.com&title=T"]) {
      answer(JSON.stringify(FILES));
      const { container, unmount } = render(
        <App lodge={fakeLodge(route).lodge} api={fakeAPI({ folders: [], bookmarks: [] })} />,
      );
      await waitFor(() => {
        expect(screen.getByLabelText("Browser extension")).toBeTruthy();
      });
      const column = container.firstElementChild as HTMLElement;
      expect(column.className).toContain("flex-col");
      expect(column.className).toContain("min-h-0");
      const box = column.firstElementChild as HTMLElement;
      expect(box.className).toContain("min-h-0");
      expect(box.className).toContain("flex-1");
      expect(box.contains(screen.getByLabelText("Browser extension"))).toBe(false);
      expect(column.lastElementChild).toBe(screen.getByLabelText("Browser extension"));
      unmount();
      vi.unstubAllGlobals();
    }
  });
});

describe("parseFiles", () => {
  it("refuses a name that is a path, and a manifest that names no file", () => {
    for (const name of ["../secret.xpi", "a/b.zip"]) {
      expect(parseFiles({ files: [{ ...FILES.files[0], name }] })).toBeNull();
    }
    expect(parseFiles({})).toBeNull();
    expect(parseFiles({ files: [] })).toBeNull();
    expect(parseFiles("a page")).toBeNull();
  });
});
