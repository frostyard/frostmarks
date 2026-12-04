// The browser checks' flow (docs/plans/0002-browser-extension.md, P2-S4).
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { GRANT_MODES, POPUP_MODE, distinct, parseBookmarks, saveWire, signOutProof } from "./checks.mjs";
import { sleep, waitFor } from "./util.mjs";

const STORAGE_KEY = "frostmarks.extension";

const statusText = (driver, page) => driver.eval(page, "document.getElementById('status')?.textContent ?? ''");
const windows = async (driver, page) => {
	const raw = await driver.eval(page, "JSON.stringify({ n: await browser.windows.getAll().then((w) => w.length) })");
	return JSON.parse(raw).n;
};
const containsExpression = (pattern) => `browser.permissions.contains({ origins: [${JSON.stringify(pattern)}] })`;

export async function runBrowser({ driver, origin, folder, pages, marksctl, socket, readEntries }) {
	const result = {
		browser: driver.name,
		version: undefined,
		origin,
		folder,
		grantMode: GRANT_MODES[driver.name],
		popupMode: POPUP_MODE,
		startedMs: Date.now(),
		failures: [],
		stages: [],
		permission: {},
		saves: [],
		revoke: {},
		ui: {},
		downloads: {},
	};
	const fail = (text) => {
		result.failures.push(text);
		console.error(`extension-e2e: ${driver.name}: FAIL: ${text}`);
	};
	const stage = (name, fields = {}) => {
		console.error(`extension-e2e: ${driver.name}: ${name}`);
		result.stages.push({ stage: name, ...fields });
	};
	const pattern = `${new URL(origin).protocol}//${new URL(origin).hostname}/*`;
	try {
		await driver.start();
		result.version = driver.version;
		const options = await driver.extensionPage("options.html");
		result.extensionOrigin = driver.extensionOrigin;
		result.permission = {
			pattern,
			how: driver.permissionNote,
			before: await driver.eval(options, containsExpression(pattern)),
		};
		await driver.setValue(options, "#address", "http://127.0.0.1:1");
		await driver.click(options, "#connect");
		await waitFor(async () => (await driver.eval(options, containsExpression(pattern))) === true, {
			what: "the host permission",
			timeoutMs: 30_000,
		});
		result.permission.granted = true;
		result.permission.grantedAtMs = Date.now();
		stage("permission", { pattern, contains: true });
		await sleep(500);
		await driver.setValue(options, "#address", origin);
		await driver.click(options, "#connect");
		const signinDecision = await driver.approveConsent();
		stage("signin", { decision: signinDecision });
		const accessDecision = await driver.approveConsent();
		stage("access", { decision: accessDecision });
		let ready = "";
		for (let i = 0; i < 20; i++) {
			ready = await statusText(driver, options);
			if (ready === "Ready") break;
			await driver.click(options, "#check-again").catch(() => {});
			await sleep(500);
		}
		if (ready !== "Ready") fail(`setup did not reach Ready: ${ready}`);
		stage("ready", { status: ready });
		const saved = await driver.eval(options, `browser.storage["local"].get(${JSON.stringify(STORAGE_KEY)})`);
		const state = saved[STORAGE_KEY];
		const tokens = state?.tokens;
		const clientId = state?.client?.id;
		if (!tokens?.expiresAt) fail("the extension has no token after setup");
		const issuedAt = (tokens?.expiresAt ?? Date.now()) - 60_000;
		result.token = { lifetimeMs: (tokens?.expiresAt ?? 0) - issuedAt, issuedAt, expiresInMs: (tokens?.expiresAt ?? 0) - Date.now() };
		if (result.token.lifetimeMs !== 60_000) fail(`the E2E token lifetime is ${result.token.lifetimeMs} ms, want 60000`);
		const mine = () => readEntries().filter((e) => e.origin === driver.extensionOrigin);
		const first = mine().find((e) => e.target === new URL(origin).host);
		result.permission.firstRequestAtMs = first ? Number(BigInt(first.time_ns) / 1_000_000n) : undefined;
		if (first && result.permission.firstRequestAtMs < result.permission.grantedAtMs) {
			fail("a request reached this lodge before permissions.contains was true");
		}
		const setupWindows = await windows(driver, options);
		result.windowsAfterSetup = setupWindows;
		stage("windows", { afterSetup: setupWindows });
		async function save(pageUrl) {
			const page = await driver.openPage(pageUrl);
			await driver.activate(page);
			const before = await windows(driver, options);
			await driver.eval(options, 'browser.runtime.sendMessage({ op: "e2ePopup" })');
			const popup = await driver.extensionPage("popup.html");
			const folders = await waitFor(
				async () => {
					const got = await driver.eval(popup, "Array.from(document.querySelectorAll('#folder option')).map((o) => o.value)");
					return got.length > 0 ? got : undefined;
				},
				{ what: "the popup's folder list", timeoutMs: 30_000 },
			);
			if (!folders.includes(folder)) fail(`the popup's recursive list does not hold ${folder}: ${JSON.stringify(folders)}`);
			const startNs = BigInt(Date.now()) * 1_000_000n;
			const title = await driver.eval(popup, "document.getElementById('title').value");
			await driver.setValue(popup, "#folder", folder);
			await driver.click(popup, "#save");
			const outcome = await waitFor(
				async () => {
					const text = await driver.eval(popup, "document.getElementById('result').textContent");
					return text ? text : undefined;
				},
				{ what: "the save's result", timeoutMs: 30_000 },
			);
			const endNs = BigInt(Date.now()) * 1_000_000n;
			const after = await windows(driver, options);
			await driver.closePage(popup);
			await driver.closePage(page);
			const ageMs = Date.now() - issuedAt;
			if (!outcome.startsWith("Saved to")) fail(`the save says ${JSON.stringify(outcome)}`);
			if (after !== before) fail(`a window opened during the save: ${before} then ${after}`);
			if (after !== setupWindows) fail(`a window opened after setup: ${setupWindows} then ${after}`);
			return { title, outcome, folders, startNs: startNs.toString(), endNs: endNs.toString(), ageMs, windowsBefore: before, windowsAfter: after };
		}
		const firstSave = await save(pages[0]);
		result.saves.push(firstSave);
		stage("save-1", { ageMs: firstSave.ageMs, result: firstSave.outcome, windows: [firstSave.windowsBefore, firstSave.windowsAfter] });
		const waitMs = issuedAt + 50_500 - Date.now();
		if (waitMs > 0) await sleep(waitMs);
		const secondSave = await save(pages[1]);
		result.saves.push(secondSave);
		stage("save-2", { ageMs: secondSave.ageMs, result: secondSave.outcome, windows: [secondSave.windowsBefore, secondSave.windowsAfter] });
		result.wire = saveWire(mine(), firstSave, secondSave);
		for (const violation of result.wire.violations) fail(violation);
		stage("wire", { ...result.wire, violations: undefined });
		const currentState = await driver.eval(options, `browser.storage["local"].get(${JSON.stringify(STORAGE_KEY)})`);
		const currentRefresh = currentState[STORAGE_KEY]?.tokens?.refresh ?? "";
		const signoutStart = BigInt(Date.now()) * 1_000_000n;
		await driver.click(options, "#sign-out");
		await waitFor(async () => (await statusText(driver, options)) === "Sign in again", {
			what: "Sign out",
			timeoutMs: 30_000,
		});
		const log = readEntries();
		const revoke = log.find(
			(e) => e.method === "POST" && e.path === "/oauth/revoke" && BigInt(e.time_ns) >= signoutStart,
		);
		const refusal = currentRefresh
			? await driver.eval(
					options,
					`fetch(${JSON.stringify(`${origin}/oauth/token`)}, {
						method: "POST",
						headers: { "Content-Type": "application/x-www-form-urlencoded" },
						body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: ${JSON.stringify(currentRefresh)}, client_id: ${JSON.stringify(clientId ?? "")} }).toString(),
					}).then(async (r) => { let error = ""; try { error = (await r.json()).error ?? ""; } catch {} return { status: r.status, error }; })`,
				)
			: { status: 0, error: "no current refresh token" };
		const proof = signOutProof({
			previousRefreshes: [tokens?.refresh].filter(Boolean),
			currentRefresh,
			revokeStatus: revoke?.status,
			refusalStatus: refusal.status,
			refusalError: refusal.error,
		});
		result.revoke = {
			posted: revoke !== undefined,
			status: revoke?.status,
			proof: { exists: proof.exists, rotated: proof.rotated, refusalStatus: proof.refusalStatus, refusalError: proof.refusalError },
		};
		for (const violation of proof.violations) fail(violation);
		const uiPage = await driver.openPage(`${origin}/marks/?folder=${encodeURIComponent(folder)}`);
		const frame = await driver.frame(uiPage);
		const text = await waitFor(
			async () => {
				const body = await driver.eval(frame, "document.body.innerText");
				return body.includes(result.saves[0].title) && body.includes(result.saves[1].title) ? body : undefined;
			},
			{ what: "both titles in the web UI's nested folder", timeoutMs: 60_000 },
		);
		result.ui = {
			url: uiPage.url,
			frame: frame.url,
			titles: [result.saves[0].title, result.saves[1].title],
			shown: text.includes(result.saves[0].title) && text.includes(result.saves[1].title),
		};
		if (!result.ui.shown) fail("the web UI's nested folder does not show both titles");
		const files = await driver.eval(
			options,
			`fetch(${JSON.stringify(`${origin}/app/marks/extension/files.json`)}).then((r) => r.json())`,
		);
		const names = files.files.map((f) => f.name);
		const links = await driver.eval(frame, "Array.from(document.querySelectorAll('a[download]')).map((a) => a.download)");
		result.downloads = { links, expected: names, files: [] };
		if (JSON.stringify([...links].sort()) !== JSON.stringify([...names].sort())) {
			fail(`the download links are ${JSON.stringify(links)}, files.json names ${JSON.stringify(names)}`);
		}
		for (const name of names) {
			await driver.eval(
				frame,
				`(() => { const a = Array.from(document.querySelectorAll('a[download]')).find((x) => x.download === ${JSON.stringify(name)});
					if (!a) throw new Error("no link for ${name}"); a.click(); return 1; })()`,
			);
		}
		const downloaded = await waitFor(
			async () => {
				const got = driver.downloads().filter((name) => names.includes(name));
				if (!names.every((name) => got.includes(name))) return undefined;
				if (!files.files.every((file) => driver.readDownload(file.name).length === file.size)) return undefined;
				return got;
			},
			{ what: "the 2 completed downloads", timeoutMs: 60_000 },
		);
		for (const file of files.files) {
			if (!downloaded.includes(file.name)) {
				fail(`the download ${file.name} is missing: ${JSON.stringify(downloaded)}`);
				continue;
			}
			const sha256 = createHash("sha256").update(driver.readDownload(file.name)).digest("hex");
			result.downloads.files.push({ name: file.name, sha256, expected: file.sha256, match: sha256 === file.sha256 });
			if (sha256 !== file.sha256) fail(`${file.name} hashes to ${sha256}, files.json says ${file.sha256}`);
		}
		stage("ui", { url: result.ui.url, titles: result.ui.titles });
		stage("downloads", { names, files: result.downloads.files });
		const listing = execFileSync(marksctl, ["-socket", socket, "list-bookmarks", "-folder", "/", "-recursive"], {
			encoding: "utf8",
		});
		const rows = parseBookmarks(listing);
		const titles = rows.map((row) => row.title);
		result.cli = { command: "list-bookmarks -folder / -recursive", folder: "/", titles, rows: rows.length };
		for (const save of result.saves) {
			if (!titles.includes(save.title)) fail(`marksctl does not list ${JSON.stringify(save.title)} under / recursively`);
		}
		if (!distinct(result.saves.map((save) => save.title))) fail("the 2 saved bookmark titles are not distinct");
		if (!distinct(titles)) fail("marksctl lists a duplicated bookmark title");
		stage("cli", { titles, rows: rows.length });
		result.endedMs = Date.now();
		const host = new URL(origin).host;
		result.requests = readEntries()
			.filter((e) => e.target === host && BigInt(e.time_ns) >= BigInt(result.startedMs) * 1_000_000n)
			.map((e) => ({
				method: e.method,
				path: e.path,
				origin: e.origin ?? "",
				secFetchSite: e.sec_fetch_site ?? "",
				status: e.status ?? 0,
			}));
		result.options = result.requests.filter((r) => r.method === "OPTIONS").length;
	} catch (error) {
		result.error = error instanceof Error ? error.message : String(error);
		fail(result.error);
	} finally {
		await driver.stop().catch(() => {});
	}
	result.pass = result.failures.length === 0;
	return result;
}
