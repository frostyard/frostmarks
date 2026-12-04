// Runs the browser checks in both browsers and writes the report (P2-S4).
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ChromiumDriver } from "./chromium.mjs";
import { runBrowser } from "./flow.mjs";
import { FirefoxDriver } from "./firefox.mjs";

const env = process.env;
const origin = env.LODGE_ORIGIN ?? "http://127.0.0.1:8600";
const folder = env.MARKS_FOLDER ?? "/reading/later";
const reportDir = env.REPORT_DIR ?? ".";
const logPath = env.FORWARDER_LOG;
const socket = env.MARKS_SOCKET;
const marksctl = env.MARKSCTL;
const browsers = (env.BROWSERS ?? "firefox,chromium").split(",").filter(Boolean);
const pages = {
	firefox: [env.PAGE_FIREFOX_A, env.PAGE_FIREFOX_B],
	chromium: [env.PAGE_CHROMIUM_A, env.PAGE_CHROMIUM_B],
};

function readEntries() {
	const parsed = [];
	for (const line of readFileSync(logPath, "utf8").split("\n")) {
		if (!line) continue;
		try {
			parsed.push(JSON.parse(line));
		} catch (error) {
			throw new Error(`the forwarder log has a partial line: ${error.message}`);
		}
	}
	return parsed;
}

function markdown(report) {
	const lines = ["# Extension browser checks (P2-S4)", ""];
	lines.push(`- base: ${env.BASE ?? "unknown"}`);
	lines.push(`- head: ${env.HEAD ?? "unknown"}`);
	lines.push(`- lodge: ${env.LODGE_SHA ?? "unknown"}`);
	lines.push(`- forwarder: ${env.FORWARDER_ADDR ?? "unknown"}`);
	lines.push("");
	for (const b of report.browsers) {
		lines.push(`## ${b.browser} ${b.version ?? ""}`);
		if (b.error) lines.push(`- error: ${b.error}`);
		lines.push(`- extension origin: ${b.extensionOrigin ?? ""}`);
		lines.push(
			`- host permission: asked=${Boolean(b.permission?.granted)} (${b.permission?.how ?? ""}), pattern=${b.permission?.pattern ?? ""}, contains ${b.permission?.before} then ${b.permission?.granted}`,
		);
		lines.push(
			`- E2E token: issued at ${b.token?.issuedAt ?? ""}, lifetime ${b.token?.lifetimeMs ?? ""} ms, ${b.token?.expiresInMs ?? ""} ms left after setup`,
		);
		lines.push(`- grant mode: ${b.grantMode ?? ""}`);
		lines.push(`- popup: ${b.popupMode ?? ""}`);
		lines.push(`- windows after setup: ${b.windowsAfterSetup ?? ""}`);
		for (const [i, s] of (b.saves ?? []).entries()) {
			lines.push(
				`- save ${i + 1}: ${JSON.stringify(s.title)} -> ${JSON.stringify(s.outcome)}, ${s.ageMs} ms after the token, windows ${s.windowsBefore} then ${s.windowsAfter}`,
			);
		}
		lines.push(
			`- refresh-token POSTs: ${b.wire?.before} before the first save, ${b.wire?.between} between the saves, ` +
				`before the second marks_create_bookmark: ${b.wire?.orderOk}; marks_create_bookmark calls: ${b.wire?.creates}`,
		);
		lines.push(
			`- Sign out: revoke POST ${b.revoke?.posted} (HTTP ${b.revoke?.status}); current token existed=${b.revoke?.proof?.exists}, rotated=${b.revoke?.proof?.rotated}; its refusal ${b.revoke?.proof?.refusalStatus} ${JSON.stringify(b.revoke?.proof?.refusalError)}`,
		);
		lines.push(`- web UI: ${b.ui?.url} (frame ${b.ui?.frame}) shows ${JSON.stringify(b.ui?.titles)}: ${b.ui?.shown}`);
		lines.push(`- CLI list-bookmarks ${b.cli?.folder}: ${JSON.stringify(b.cli?.titles ?? [])}`);
		for (const f of b.downloads?.files ?? []) {
			lines.push(`- download ${f.name}: ${f.sha256} (files.json ${f.expected}, match ${f.match})`);
		}
		lines.push(`- OPTIONS requests to lodge: ${b.options ?? 0}`);
		lines.push("");
		lines.push("| method | path | Origin | Sec-Fetch-Site | status |");
		lines.push("| --- | --- | --- | --- | --- |");
		for (const r of b.requests ?? []) {
			lines.push(`| ${r.method} | ${r.path} | ${r.origin || "—"} | ${r.secFetchSite || "—"} | ${r.status} |`);
		}
		lines.push("");
		lines.push("| stage | detail |");
		lines.push("| --- | --- |");
		for (const s of b.stages ?? []) {
			const { stage, ...rest } = s;
			lines.push(`| ${stage} | ${JSON.stringify(rest)} |`);
		}
		lines.push("");
	}
	lines.push(report.pass ? "Result: pass" : `Result: FAIL (${report.failures.length})`);
	return lines.join("\n") + "\n";
}

const drivers = {
	firefox: () =>
		new FirefoxDriver({
			executable: env.FIREFOX ?? "firefox-esr",
			extensionDir: env.EXTENSION_FIREFOX,
			proxy: env.FORWARDER_ADDR,
			port: Number(env.FIREFOX_PORT ?? 9222),
			downloadDir: env.DOWNLOAD_DIR ? join(env.DOWNLOAD_DIR, "firefox") : undefined,
		}),
	chromium: () =>
		new ChromiumDriver({
			executable: env.CHROMIUM ?? "chromium",
			extensionDir: env.EXTENSION_CHROMIUM,
			proxy: env.FORWARDER_ADDR,
			downloadDir: env.DOWNLOAD_DIR ? join(env.DOWNLOAD_DIR, "chromium") : undefined,
		}),
};

const report = {
	generated: new Date().toISOString(),
	origin,
	folder,
	browsers: [],
	failures: [],
};
for (const name of browsers) {
	const driver = drivers[name]();
	console.log(`extension-e2e: ${name} starting`);
	const got = await runBrowser({ driver, origin, folder, pages: pages[name], marksctl, socket, readEntries });
	report.browsers.push(got);
	for (const failure of got.failures) report.failures.push(`${name}: ${failure}`);
}
report.pass = report.failures.length === 0;
mkdirSync(reportDir, { recursive: true });
writeFileSync(join(reportDir, "report.json"), JSON.stringify(report, null, 2) + "\n");
writeFileSync(join(reportDir, "report.md"), markdown(report));
console.log("");
console.log(markdown(report));
if (!report.pass) {
	console.error(`extension-e2e: ${report.failures.length} failure(s)`);
	process.exit(1);
}
