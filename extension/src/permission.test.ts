import { describe, expect, it } from "vitest";
import { requestHostPermission } from "./permission";
import { FakeBrowser } from "./test-support";

describe("the host permission prompt", () => {
  it("calls permissions.request synchronously, before any await", async () => {
    const browser = new FakeBrowser();
    let settled = false;
    const request = requestHostPermission(browser, "https://lodge.example.com:8443");

    // The call is already made when requestHostPermission returns: this is the
    // Firefox user-action window, which no await may open first.
    expect(browser.permissionRequests).toBe(1);
    expect(request.pattern).toBe("https://lodge.example.com/*");
    expect(request.origin).toBe("https://lodge.example.com:8443");
    void request.granted.then(() => {
      settled = true;
    });
    await request.granted;
    expect(settled).toBe(true);
  });

  it("refuses an http address outside loopback before asking", () => {
    const browser = new FakeBrowser();
    expect(() => requestHostPermission(browser, "http://lodge.example.com")).toThrow(/https/);
    expect(browser.permissionRequests).toBe(0);
  });

  it("admits loopback over http", () => {
    const browser = new FakeBrowser();
    const request = requestHostPermission(browser, "http://127.0.0.1:8080");
    expect(request.pattern).toBe("http://127.0.0.1/*");
    expect(browser.permissionRequests).toBe(1);
  });
});
