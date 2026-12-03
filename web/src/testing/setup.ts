// The tests' setup: each test starts with an empty document and storage, and no
// test reaches the network.
import { cleanup } from "@testing-library/react";
import { afterEach, beforeEach, vi } from "vitest";

// A component that loads a URL fails at once, as it does with no network; a
// test that needs an answer replaces fetch with vi.stubGlobal.
beforeEach(() => {
  vi.stubGlobal("fetch", async () => {
    throw new Error("the tests reach no network");
  });
});

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.unstubAllGlobals();
});
