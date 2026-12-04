// The wire checks' guards: each rule of saveWire fails on a log that breaks
import assert from "node:assert/strict";
import { test } from "node:test";
import { GRANT_MODES, POPUP_MODE, distinct, parseBookmarks, refreshPosts, saveWire, signOutProof } from "./checks.mjs";

const ms = (n) => (BigInt(n) * 1_000_000n).toString();
function entry(atMs, method, path, extra = {}) {
	return { time_ns: ms(atMs), method, path, status: 200, ...extra };
}
function log({ refreshAt = 40_000, creates = [20_000, 55_000], grant = "refresh_token" } = {}) {
	const out = [
		entry(5_000, "POST", "/oauth/token", { grant_type: "authorization_code" }),
		entry(10_000, "POST", "/oauth/register"),
	];
	for (const at of creates) out.push(entry(at, "POST", "/gateway/mcp", { tool: "marks_create_bookmark" }));
	if (refreshAt !== undefined) out.push(entry(refreshAt, "POST", "/oauth/token", { grant_type: grant }));
	return out.sort((a, b) => Number(a.time_ns) - Number(b.time_ns));
}
const first = { startNs: BigInt(ms(19_000)), endNs: BigInt(ms(21_000)), ageMs: 20_000 };
const second = { startNs: BigInt(ms(54_000)), endNs: BigInt(ms(56_000)), ageMs: 55_000 };
test("the 2 saves with 1 refresh between them pass", () => {
	const got = saveWire(log(), first, second);
	assert.deepEqual(got.violations, []);
	assert.equal(got.before, 0);
	assert.equal(got.between, 1);
	assert.equal(got.orderOk, true);
	assert.equal(got.creates, 2);
});
test("a refresh-token POST before the first save fails", () => {
	const got = saveWire(log({ refreshAt: 12_000 }), first, second);
	assert.equal(got.before, 1);
	assert.match(got.violations.join("; "), /before the first save/);
});
test("2 refresh-token POSTs between the saves fail", () => {
	const entries = [...log(), entry(45_000, "POST", "/oauth/token", { grant_type: "refresh_token" })];
	assert.match(saveWire(entries, first, second).violations.join("; "), /2 refresh-token POST\(s\) between/);
});
test("a refresh after the second marks_create_bookmark fails the order", () => {
	const got = saveWire(log({ refreshAt: 55_500 }), first, second);
	assert.equal(got.between, 1);
	assert.equal(got.orderOk, false);
	assert.match(got.violations.join("; "), /does not precede/);
});
test("a first save over 30 seconds and a second under 50 seconds fail", () => {
	const got = saveWire(log(), { ...first, ageMs: 30_000 }, { ...second, ageMs: 50_000 });
	assert.match(got.violations.join("; "), /first save was 30000 ms/);
	assert.match(got.violations.join("; "), /second save was 50000 ms/);
});
test("one marks_create_bookmark call fails", () => {
	assert.match(saveWire(log({ creates: [20_000] }), first, second).violations.join("; "), /1 marks_create_bookmark/);
});
test("only refresh_token grants count as refreshes", () => {
	const entries = log({ grant: "authorization_code" });
	assert.equal(refreshPosts(entries).length, 0);
	assert.match(saveWire(entries, first, second).violations.join("; "), /0 refresh-token POST\(s\) between/);
});

test("Sign out's proof needs the current rotated token, a 200 revoke and a refused current token", () => {
	const base = { previousRefreshes: ["old"], currentRefresh: "new", revokeStatus: 200, refusalStatus: 400, refusalError: "invalid_grant" };
	assert.deepEqual(signOutProof(base).violations, []);
	assert.deepEqual(signOutProof({ ...base, currentRefresh: "" }).violations, ["the extension held no current refresh token before Sign out"]);
	assert.match(signOutProof({ ...base, currentRefresh: "old" }).violations.join("; "), /did not rotate/);
	assert.match(signOutProof({ ...base, revokeStatus: 500 }).violations.join("; "), /revoke answered HTTP 500/);
	assert.match(signOutProof({ ...base, refusalStatus: 401 }).violations.join("; "), /want 400 invalid_grant/);
	assert.match(signOutProof({ ...base, refusalError: "invalid_client" }).violations.join("; "), /invalid_client/);
});

test("the CLI rows parse and the saved titles must be distinct", () => {
	const rows = parseBookmarks("id-1\t/reading/later\thttp://x/a\tAlpha\n\nid-2\t/\thttp://x/b\tBeta\n");
	assert.deepEqual(rows.map((r) => r.title), ["Alpha", "Beta"]);
	assert.deepEqual(rows[0], { id: "id-1", folder: "/reading/later", url: "http://x/a", title: "Alpha" });
	assert.equal(distinct(["Alpha", "Beta"]), true);
	assert.equal(distinct(["Alpha", "Alpha", "Beta"]), false);
});

test("each browser names its grant mode and the popup page", () => {
	assert.ok(GRANT_MODES.firefox);
	assert.ok(GRANT_MODES.chromium);
	assert.notEqual(GRANT_MODES.firefox, GRANT_MODES.chromium);
	assert.match(POPUP_MODE, /popup\.html/);
});
