// Drives the real extension in headless Chromium over the DevTools Protocol.
// No Selenium: the runner speaks CDP itself, loads the unpacked build with its
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { rectExpression, sleep, waitDecision, waitFor } from "./util.mjs";
import { JsonRpc } from "./ws.mjs";

export class ChromiumDriver {
	name = "chromium";
	permissionNote =
		"a trusted click on Connect; the browser checks' Chromium manifest grants the loopback hosts at install";
	constructor({ executable, extensionDir, proxy, profileDir, downloadDir }) {
		this.executable = executable;
		this.extensionDir = extensionDir;
		this.proxy = proxy;
		this.profileDir = profileDir ?? mkdtempSync(join(tmpdir(), "frostmarks-chromium-"));
		this.downloadDir = downloadDir ?? mkdtempSync(join(tmpdir(), "frostmarks-dl-"));
		mkdirSync(this.downloadDir, { recursive: true });
		this.stderr = "";
		this.targets = new Map();
		this.sessions = new Map();
	}
	async start() {
		const args = [
			"--headless=new", "--no-sandbox", "--disable-gpu", "--disable-dev-shm-usage",
			"--no-first-run", "--no-default-browser-check", "--user-data-dir=" + this.profileDir,
			"--remote-debugging-port=0", "--disable-extensions-except=" + this.extensionDir,
			"--load-extension=" + this.extensionDir, "--proxy-server=" + this.proxy,
			"--proxy-bypass-list=<-loopback>", "about:blank",
		];
		this.child = spawn(this.executable, args, { stdio: ["ignore", "ignore", "pipe"] });
		this.child.stderr.on("data", (d) => {
			this.stderr += d.toString();
		});
		const portFile = join(this.profileDir, "DevToolsActivePort");
		const port = await waitFor(
			() => (existsSync(portFile) ? Number.parseInt(readFileSync(portFile, "utf8").split("\n")[0], 10) : 0),
			{ what: "Chromium's remote-debugging port" },
		);
		const version = await waitFor(
			async () => {
				try {
					const res = await fetch(`http://127.0.0.1:${port}/json/version`);
					return res.ok ? await res.json() : undefined;
				} catch {
					return undefined;
				}
			},
			{ what: "Chromium's /json/version" },
		);
		this.version = version.Browser;
		this.rpc = await JsonRpc.connect(version.webSocketDebuggerUrl);
		await this.rpc.request("Target.setDiscoverTargets", { discover: true });
		this.rpc.onEvent((msg) => {
			if (msg.method === "Target.targetCreated" || msg.method === "Target.targetInfoChanged") {
				this.targets.set(msg.params.targetInfo.targetId, msg.params.targetInfo);
			}
			if (msg.method === "Target.targetDestroyed") this.targets.delete(msg.params.targetId);
		});
		for (const t of await this.#listTargets()) this.targets.set(t.targetId, t);
		await this.rpc.request("Browser.setDownloadBehavior", {
			behavior: "allow",
			downloadPath: this.downloadDir,
			eventsEnabled: true,
		});
		const worker = await waitFor(
			async () => {
				for (const t of this.targets.values()) {
					if (t.type === "service_worker" && t.url.startsWith("chrome-extension://")) return t;
				}
				for (const t of await this.#listTargets()) this.targets.set(t.targetId, t);
				return undefined;
			},
			{ what: "the extension's service worker", timeoutMs: 60_000 },
		);
		this.extension = new URL(worker.url).host;
		this.extensionOrigin = `chrome-extension://${this.extension}`;
	}
	async #listTargets() {
		const { targetInfos } = await this.rpc.request("Target.getTargets");
		return targetInfos;
	}
	async #attach(targetId) {
		if (this.sessions.has(targetId)) return this.sessions.get(targetId);
		const { sessionId } = await this.rpc.request("Target.attachToTarget", { targetId, flatten: true });
		this.sessions.set(targetId, sessionId);
		return sessionId;
	}
	async #evaluate(targetId, expression, contextId) {
		const session = await this.#attach(targetId);
		const params = {
			expression: `(async () => JSON.stringify(await (${expression})))()`,
			awaitPromise: true,
			returnByValue: true,
		};
		if (contextId) params.contextId = contextId;
		const res = await this.rpc.request("Runtime.evaluate", params, session);
		if (res.exceptionDetails) {
			throw new Error(`evaluate: ${res.exceptionDetails.exception?.description ?? res.exceptionDetails.text}`);
		}
		const value = res.result?.value;
		return value === undefined ? undefined : JSON.parse(value);
	}
	async extensionPage(name) {
		const got = await waitFor(
			async () => (await this.#listTargets()).find((t) => t.type === "page" && t.url.includes(`/${name}`)),
			{ what: `the extension's ${name}`, timeoutMs: 60_000 },
		);
		return { targetId: got.targetId, url: got.url };
	}
	async openPage(url) {
		const { targetId } = await this.rpc.request("Target.createTarget", { url, background: false });
		await this.activate({ targetId });
		return { targetId, url };
	}
	async closePage(handle) {
		await this.rpc.request("Target.closeTarget", { targetId: handle.targetId }).catch(() => {});
	}
	async activate(handle) {
		await this.rpc.request("Target.activateTarget", { targetId: handle.targetId }).catch(() => {});
	}
	async frame(page) {
		const session = await this.#attach(page.targetId);
		const child = await waitFor(
			async () => {
				const tree = await this.rpc.request("Page.getFrameTree", {}, session);
				return tree.frameTree.childFrames?.[0]?.frame;
			},
			{ what: "the frostmarks app frame" },
		);
		const world = await this.rpc.request(
			"Page.createIsolatedWorld",
			{ frameId: child.id, worldName: "frostmarks-e2e" },
			session,
		);
		return { targetId: page.targetId, contextId: world.executionContextId, url: child.url };
	}
	eval(handle, expression) {
		return this.#evaluate(handle.targetId, expression, handle.contextId);
	}
	async click(handle, selector) {
		const rect = await this.#evaluate(handle.targetId, rectExpression(selector), handle.contextId);
		if (!rect) throw new Error(`no element ${selector}`);
		const session = await this.#attach(handle.targetId);
		await this.rpc.request("Input.dispatchMouseEvent", { type: "mousePressed", x: rect.x, y: rect.y, button: "left", clickCount: 1 }, session);
		await this.rpc.request("Input.dispatchMouseEvent", { type: "mouseReleased", x: rect.x, y: rect.y, button: "left", clickCount: 1 }, session);
	}
	async setValue(handle, selector, value) {
		await this.#evaluate(
			handle.targetId,
			`(() => { const e = document.querySelector(${JSON.stringify(selector)});
				e.value = ${JSON.stringify(value)}; e.dispatchEvent(new Event("input", { bubbles: true }));
				e.dispatchEvent(new Event("change", { bubbles: true })); return e.value; })()`,
			handle.contextId,
		);
	}
	async approveConsent(timeoutMs = 60_000) {
		const target = await waitFor(
			async () => (await this.#listTargets()).find((t) => t.type === "page" && /\/oauth\/consent\//.test(t.url)),
			{ what: "the consent page", timeoutMs },
		);
		await this.rpc.request("Target.activateTarget", { targetId: target.targetId }).catch(() => {});
		await waitFor(
			async () => {
				try {
					return await this.#evaluate(target.targetId, "document.readyState === 'complete'");
				} catch {
					return false;
				}
			},
			{ what: "the consent page to load", timeoutMs: 15_000 },
		);
		await this.click({ targetId: target.targetId }, "button.approve");
		return waitDecision(
			async () => (await this.#listTargets()).find((t) => t.targetId === target.targetId)?.url ?? "",
			{ timeoutMs },
		);
	}
	downloads() {
		return readdirSync(this.downloadDir).filter((f) => !f.endsWith(".crdownload"));
	}
	readDownload(name) {
		return readFileSync(join(this.downloadDir, name));
	}
	async stop() {
		this.rpc?.close();
		if (this.child && this.child.exitCode === null) {
			this.child.kill("SIGTERM");
			await waitFor(() => this.child.exitCode !== null, { timeoutMs: 10_000, what: "Chromium to exit" }).catch(
				() => this.child.kill("SIGKILL"),
			);
		}
	}
}
