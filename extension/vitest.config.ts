import { defineConfig } from "vitest/config";

// The extension's logic is tested without a browser: the storage, identity,
// permissions, tabs and fetch dependencies are injected (src/service.ts).
export default defineConfig({
  // The unit tests are the ordinary build: no E2E hooks.
  define: { __FROSTMARKS_E2E__: "false" },
  test: {
    environment: "node",
    include: ["src/**/*.test.ts"],
    env: { TZ: "UTC" },
  },
});
