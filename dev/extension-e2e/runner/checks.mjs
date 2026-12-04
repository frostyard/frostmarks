// The wire checks of the browser checks (docs/plans/0002-browser-extension.md,
// P2-S4): what reached lodge around the 2 saves. They are pure functions over

export const FIRST_SAVE_MAX_MS = 30_000;
export const SECOND_SAVE_MIN_MS = 50_000;

export function pathname(entry) {
	try {
		return new URL(entry.path ?? "", "http://forwarder").pathname;
	} catch {
		return "";
	}
}

function ns(entry) {
	return BigInt(entry.time_ns);
}

export function window(entries, fromNs, toNs) {
	return entries
		.map((e) => ({ e, t: ns(e) }))
		.filter(({ t }) => t >= fromNs && t <= toNs)
		.sort((a, b) => (a.t < b.t ? -1 : a.t > b.t ? 1 : 0))
		.map(({ e }) => e);
}

export function tokenPosts(entries) {
	return entries.filter((e) => e.method === "POST" && pathname(e) === "/oauth/token");
}

export function refreshPosts(entries) {
	return tokenPosts(entries).filter((e) => e.grant_type === "refresh_token");
}

export function createCalls(entries) {
	return entries.filter((e) => pathname(e) === "/gateway/mcp" && e.tool === "marks_create_bookmark");
}

export function saveWire(entries, first, second) {
	const secondStart = BigInt(second.startNs);
	const before = refreshPosts(window(entries, 0n, BigInt(first.startNs) - 1n));
	const between = refreshPosts(window(entries, BigInt(first.endNs), BigInt(second.endNs)));
	const creates = createCalls(entries);
	const secondCreate = creates.find((e) => ns(e) >= secondStart && ns(e) <= BigInt(second.endNs));
	const orderOk = between.length === 1 && secondCreate !== undefined && ns(between[0]) < ns(secondCreate);
	const violations = [];
	if (before.length !== 0) violations.push(`${before.length} refresh-token POST(s) before the first save, want 0`);
	if (between.length !== 1) violations.push(`${between.length} refresh-token POST(s) between the saves, want exactly 1`);
	if (between.length === 1 && !orderOk) {
		violations.push(
			secondCreate === undefined
				? "the second save made no marks_create_bookmark call in its window"
				: "the refresh does not precede the second marks_create_bookmark",
		);
	}
	if (creates.length !== 2) violations.push(`${creates.length} marks_create_bookmark calls, want 2`);
	if (!(first.ageMs < FIRST_SAVE_MAX_MS)) {
		violations.push(`the first save was ${first.ageMs} ms after the token, want under ${FIRST_SAVE_MAX_MS}`);
	}
	if (!(second.ageMs > SECOND_SAVE_MIN_MS)) {
		violations.push(`the second save was ${second.ageMs} ms after the token, want over ${SECOND_SAVE_MIN_MS}`);
	}
	return {
		before: before.length,
		between: between.length,
		orderOk,
		creates: creates.length,
		firstAgeMs: first.ageMs,
		secondAgeMs: second.ageMs,
		violations,
	};
}

export const GRANT_MODES = {
	firefox: "trusted Connect click with extensions.webextOptionalPermissionPrompts=false",
	chromium: "the browser checks' manifest grants the loopback hosts at install",
};

export const POPUP_MODE = "inactive popup.html tab opened by the E2E build";

export function distinct(values) {
	return new Set(values).size === values.length;
}

// signOutProof checks Sign out's evidence without keeping a token: the
// extension must hold a current refresh token, it must differ from the one
// captured before the saves, the revoke must answer 200, and lodge must refuse
// that current token. Values are compared, never returned.
export function signOutProof({ previousRefreshes, currentRefresh, revokeStatus, refusalStatus, refusalError }) {
	const exists = typeof currentRefresh === "string" && currentRefresh !== "";
	const rotated = exists && !previousRefreshes.includes(currentRefresh);
	const violations = [];
	if (!exists) violations.push("the extension held no current refresh token before Sign out");
	else if (!rotated) violations.push("the refresh token did not rotate before Sign out");
	if (revokeStatus !== 200) violations.push(`Sign out's revoke answered HTTP ${revokeStatus}, want 200`);
	if (refusalStatus !== 400 || refusalError !== "invalid_grant") {
		violations.push(`the current refresh token answered ${refusalStatus} ${JSON.stringify(refusalError)}, want 400 invalid_grant`);
	}
	return { exists, rotated, revokeStatus, refusalStatus, refusalError, violations };
}

// parseBookmarks reads marksctl's 1-line rows: id, folder, url and title.
export function parseBookmarks(output) {
	return output
		.split("\n")
		.filter(Boolean)
		.map((line) => {
			const [id, folder, url, title] = line.split("\t");
			return { id, folder, url, title };
		});
}
