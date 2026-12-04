// Drives the real extension in headless Firefox ESR over WebDriver BiDi. No
// Selenium: the runner speaks BiDi itself, installs the build as a temporary
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { rectExpression, sleep, waitDecision, waitFor } from "./util.mjs";
import { JsonRpc } from "./ws.mjs";

function contexts(tree) {
	return tree.flatMap((c) => [c, ...contexts(c.children ?? [])]);
}

export class FirefoxDriver {
	name = "firefox";
	permissionNote =
		"a trusted click on Connect; Firefox asks for the optional host permission and the prefs suppress its headless prompt";
	constructor({ executable, extensionDir, proxy, port, profileDir, downloadDir }) {
		this.executable = executable;
		this.extensionDir = extensionDir;
		this.proxy = proxy;
		this.port = port;
		this.profileDir = profileDir ?? mkdtempSync(join(tmpdir(), "frostmarks-firefox-"));
		this.downloadDir = downloadDir ?? mkdtempSync(join(tmpdir(), "frostmarks-dl-"));
		mkdirSync(this.downloadDir, { recursive: true });
		this.stderr = "";
	}
	async start() {
		const u = new URL(this.proxy);
		const prefs = [
			`user_pref("network.proxy.type", 1); user_pref("network.proxy.http", ${JSON.stringify(u.hostname)});`,
			`user_pref("network.proxy.http_port", ${Number(u.port)}); user_pref("network.proxy.share_proxy_settings", true);`,
			'user_pref("network.proxy.no_proxies_on", ""); user_pref("network.proxy.allow_hijacking_localhost", true);',
			'user_pref("extensions.webextOptionalPermissionPrompts", false); user_pref("browser.shell.checkDefaultBrowser", false);',
			'user_pref("browser.aboutwelcome.enabled", false); user_pref("datareporting.policy.dataSubmissionEnabled", false);',
			'user_pref("toolkit.telemetry.reportingpolicy.firstRun", false); user_pref("app.update.auto", false);',
			'user_pref("app.update.enabled", false); user_pref("browser.download.folderList", 2);',
			`user_pref("browser.download.dir", ${JSON.stringify(this.downloadDir)}); user_pref("browser.download.useDownloadDir", true);`,
			'user_pref("browser.download.alwaysOpenPanel", false);',
			'user_pref("browser.helperApps.neverAsk.saveToDisk", "application/octet-stream,application/x-xpinstall,application/zip");',
		];
		writeFileSync(join(this.profileDir, "user.js"), prefs.join("\n") + "\n");
		this.child = spawn(
			this.executable,
			["--headless", "--no-remote", "--profile", this.profileDir, "--remote-debugging-port", String(this.port)],
			{ stdio: ["ignore", "ignore", "pipe"] },
		);
		this.child.stderr.on("data", (d) => {
			this.stderr += d.toString();
		});
		this.rpc = await waitFor(
			async () => {
				try {
					return await JsonRpc.connect(`ws://127.0.0.1:${this.port}/session`);
				} catch {
					if (this.child.exitCode !== null) throw new Error(`Firefox exited: ${this.stderr.slice(-500)}`);
					return undefined;
				}
			},
			{ what: "Firefox's remote agent", timeoutMs: 60_000 },
		);
		const session = await this.rpc.request("session.new", { capabilities: { alwaysMatch: {} } });
		this.version = session.capabilities.browserVersion;
		const installed = await this.rpc.request("webExtension.install", {
			extensionData: { type: "path", path: this.extensionDir },
		});
		this.extension = installed.extension;
	}
	async #tree() {
		const { contexts: tree } = await this.rpc.request("browsingContext.getTree", {});
		return contexts(tree);
	}
	async #evaluate(context, expression) {
		const res = await this.rpc.request("script.evaluate", {
			expression: `(async () => JSON.stringify(await (${expression})))()`,
			target: { context },
			awaitPromise: true,
			resultOwnership: "none",
		});
		if (res.type === "exception") throw new Error(`evaluate: ${res.exceptionDetails?.text ?? "exception"}`);
		const value = res.result?.value;
		return value === undefined ? undefined : JSON.parse(value);
	}
	async extensionPage(name) {
		const got = await waitFor(async () => (await this.#tree()).find((c) => String(c.url).endsWith(`/${name}`)), {
			what: `the extension's ${name}`,
			timeoutMs: 60_000,
		});
		const handle = { context: got.context, url: got.url };
		if (!this.extensionOrigin) {
			const u = new URL(got.url);
			this.extensionOrigin = `${u.protocol}//${u.host}`;
		}
		return handle;
	}
	async openPage(url) {
		const { context } = await this.rpc.request("browsingContext.create", { type: "tab", background: false });
		const nav = await this.rpc.request("browsingContext.navigate", { context, url, wait: "complete" });
		return { context, url: nav.url ?? url };
	}
	async closePage(handle) {
		await this.rpc.request("browsingContext.close", { context: handle.context }).catch(() => {});
	}
	async activate(handle) {
		await this.rpc.request("browsingContext.activate", { context: handle.context });
	}
	async frame(page) {
		const got = await waitFor(
			async () => (await this.#tree()).find((c) => c.context !== page.context && String(c.url).includes("/app/marks")),
			{ what: "the frostmarks app frame" },
		);
		return { context: got.context, url: got.url };
	}
	eval(handle, expression) {
		return this.#evaluate(handle.context, expression);
	}
	async click(handle, selector) {
		const rect = await this.#evaluate(handle.context, rectExpression(selector));
		if (!rect) throw new Error(`no element ${selector}`);
		await this.rpc.request("input.performActions", {
			context: handle.context,
			actions: [
				{
					type: "pointer",
					id: "mouse",
					parameters: { pointerType: "mouse" },
					actions: [
						{ type: "pointerMove", x: rect.x, y: rect.y, origin: "viewport" },
						{ type: "pointerDown", button: 0 },
						{ type: "pointerUp", button: 0 },
					],
				},
			],
		});
	}
	async setValue(handle, selector, value) {
		await this.#evaluate(
			handle.context,
			`(() => { const e = document.querySelector(${JSON.stringify(selector)});
				e.value = ${JSON.stringify(value)}; e.dispatchEvent(new Event("input", { bubbles: true }));
				e.dispatchEvent(new Event("change", { bubbles: true })); return e.value; })()`,
		);
	}
	async approveConsent(timeoutMs = 60_000) {
		const ctx = await waitFor(async () => (await this.#tree()).find((c) => /\/oauth\/consent\//.test(String(c.url))), {
			what: "the consent page",
			timeoutMs,
		});
		await waitFor(
			async () => {
				try {
					return await this.#evaluate(ctx.context, "document.readyState === 'complete'");
				} catch {
					return false;
				}
			},
			{ what: "the consent page to load", timeoutMs: 15_000 },
		);
		await this.click({ context: ctx.context }, "button.approve");
		return waitDecision(async () => (await this.#tree()).find((c) => c.context === ctx.context)?.url ?? "", {
			timeoutMs,
		});
	}
	downloads() {
		return readdirSync(this.downloadDir);
	}
	readDownload(name) {
		return readFileSync(join(this.downloadDir, name));
	}
	async stop() {
		await this.rpc?.request("session.end", {}).catch(() => {});
		this.rpc?.close();
		if (this.child && this.child.exitCode === null) {
			this.child.kill("SIGTERM");
			await waitFor(() => this.child.exitCode !== null, { timeoutMs: 10_000, what: "Firefox to exit" }).catch(
				() => this.child.kill("SIGKILL"),
			);
		}
	}
}
