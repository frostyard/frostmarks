// The shared waits of the browser checks.
export function sleep(ms) {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function waitFor(check, { timeoutMs = 30_000, stepMs = 100, what = "condition" } = {}) {
	const start = Date.now();
	for (;;) {
		const got = await check();
		if (got) return got;
		if (Date.now() - start > timeoutMs) throw new Error(`timeout waiting for ${what}`);
		await sleep(stepMs);
	}
}
// waitDecision waits until the consent page has left its path, or closed. A
export async function waitDecision(urlOf, { timeoutMs = 30_000 } = {}) {
	const start = Date.now();
	for (;;) {
		const url = await urlOf();
		if (!/\/oauth\/consent\//.test(String(url ?? ""))) return url ?? "";
		if (Date.now() - start > timeoutMs) throw new Error(`the consent page did not leave: ${url}`);
		await sleep(100);
	}
}
export const rectExpression = (selector) =>
	`(() => { const e = document.querySelector(${JSON.stringify(selector)}); if (!e) return null;
		e.scrollIntoView({ block: "center" }); const r = e.getBoundingClientRect();
		return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`;
