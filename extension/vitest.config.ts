import { defineConfig } from "vitest/config";

// The extension's logic is tested without a browser: the storage, identity,
// permissions, tabs and fetch dependencies are injected (src/service.ts).
export default defineConfig({
  test: {
    environment: "node",
    include: ["src/**/*.test.ts"],
    env: { TZ: "UTC" },
  },
});
