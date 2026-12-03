import { describe, expect, it } from "vitest";
import { hostPattern, lodgeOrigin, sameHost } from "./address";

// Golden pairs for the design's address rules: the stored origin keeps its
// port, and the requested match pattern is the scheme and host without one.
describe("lodge's address", () => {
  it("the host permission pattern has no port and the stored origin keeps it", () => {
    const cases = [
      ["https://lodge.example.com", "https://lodge.example.com", "https://lodge.example.com/*"],
      ["https://lodge.example.com:8443", "https://lodge.example.com:8443", "https://lodge.example.com/*"],
      ["http://127.0.0.1:8080", "http://127.0.0.1:8080", "http://127.0.0.1/*"],
      ["http://localhost:8080", "http://localhost:8080", "http://localhost/*"],
    ];
    for (const [input, origin, pattern] of cases) {
      expect(lodgeOrigin(input as string)).toBe(origin);
      expect(hostPattern(origin as string)).toBe(pattern);
    }
  });

  it("refuses http outside loopback, a path, credentials, a query or a fragment", () => {
    for (const raw of [
      "http://lodge.example.com",
      "http://192.0.2.2:8080",
      "https://lodge.example.com/oauth",
      "https://user:pass@lodge.example.com",
      "https://lodge.example.com/?x=1",
      "https://lodge.example.com/#x",
      "ftp://lodge.example.com",
    ]) {
      expect(() => lodgeOrigin(raw)).toThrow();
    }
  });

  it("compares the scheme and host without a port", () => {
    expect(sameHost("https://lodge.example.com:8443", "https://lodge.example.com:9443")).toBe(true);
    expect(sameHost("https://lodge.example.com", "http://lodge.example.com")).toBe(false);
    expect(sameHost("https://lodge.example.com", "https://other.example.com")).toBe(false);
  });
});
