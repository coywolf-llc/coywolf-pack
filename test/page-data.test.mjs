// Run: node --test test/page-data.test.mjs
// coywolfPage() / themePageData() (`@coywolf/emdash/page`): a theme's page data
// is recorded for the request, so the pack's page:metadata hook gets it even
// when EmDash (1.8.0 and later) hands hooks a copy of the page without the
// theme's `coywolf` key.
import "./ts-resolve.mjs";
import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import { test } from "node:test";

const { coywolfPage, themePageData } = await import("../src/page.ts");

const KEY = Symbol.for("emdash:request-context");

/** Run `fn` inside a simulated EmDash request context (a fresh store per call). */
async function inRequest(fn, store = {}) {
	const before = globalThis[KEY];
	const als = before instanceof AsyncLocalStorage ? before : new AsyncLocalStorage();
	globalThis[KEY] = als;
	try {
		return await als.run(store, fn);
	} finally {
		globalThis[KEY] = before;
	}
}

const page = () => ({ url: "https://ex.com/post/", path: "/post/", kind: "content", content: { collection: "posts", id: "e1", slug: "post" } });
const data = { entry: { data: { id: "e1" } }, videos: [{ name: "A video" }], reviews: [{ itemName: "Thing", rating: 4 }] };

test("inside a request, the recorded data reaches a page without the coywolf key (as EmDash 1.8.0 passes it)", async () => {
	await inRequest(async () => {
		const themed = coywolfPage(page(), data);
		assert.deepEqual(themed.coywolf, data, "the page context still carries it, for EmDash below 1.8.0");
		const projected = page(); // a copy without `coywolf`
		assert.equal("coywolf" in projected, false);
		assert.equal(themePageData(projected), data);
	});
});

test("outside a request, it falls back to page.coywolf", () => {
	assert.equal(themePageData(page()), undefined);
	const themed = coywolfPage(page(), data);
	assert.deepEqual(themed.coywolf, data);
	assert.equal(themePageData(themed), data);
	assert.equal(themePageData({ ...page(), coywolf: "not an object" }), undefined);
	assert.equal(themePageData(null), undefined);
});

test("a later call in the same request replaces the record, and one without data clears it", async () => {
	await inRequest(async () => {
		coywolfPage(page(), data);
		const next = { videos: [{ name: "Other" }] };
		coywolfPage(page(), next);
		assert.equal(themePageData(page()), next);
		const cleared = coywolfPage(page());
		assert.equal("coywolf" in cleared, false);
		assert.equal(themePageData(page()), undefined);
		coywolfPage(page(), data);
		coywolfPage(page(), { entry: undefined, videos: [], reviews: null });
		assert.equal(themePageData(page()), undefined, "data whose values are all empty clears too");
	});
});

test("two requests don't see each other's data", async () => {
	let release;
	const gate = new Promise((r) => (release = r));
	const other = { reviews: [{ itemName: "Other", rating: 3 }] };
	const first = inRequest(async () => {
		coywolfPage(page(), data);
		await gate;
		return themePageData(page());
	});
	const second = inRequest(async () => {
		coywolfPage(page(), other);
		return themePageData(page());
	});
	assert.equal(await second, other);
	release();
	assert.equal(await first, data);
	assert.equal(await inRequest(async () => themePageData(page())), undefined, "a third request sees nothing recorded");
});

test("the returned page has coywolf only when there is data, and the page passed in is left alone", () => {
	const original = page();
	const themed = coywolfPage(original, data);
	assert.notEqual(themed, original);
	assert.equal("coywolf" in original, false);
	assert.equal(themed.url, original.url);
	assert.equal(coywolfPage(original), original);
	assert.equal(coywolfPage(original, null), original);
	assert.equal(coywolfPage(original, {}), original);
	assert.equal("coywolf" in coywolfPage(original, { videos: [] }), false);
});

test("the record is shared through globalThis, so a theme's bundled copy and the plugin's agree", async () => {
	await inRequest(async () => {
		coywolfPage(page(), data);
		const map = globalThis[Symbol.for("coywolf-pack:page-data")];
		assert.ok(map instanceof WeakMap);
		assert.equal(map.get(globalThis[KEY].getStore()), data);
	});
});

test("@coywolf/emdash/page is src/page.ts, and it imports only the request memo and types (themes import it from layouts)", async () => {
	const { readFileSync } = await import("node:fs");
	const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
	assert.equal(pkg.exports["./page"], "./src/page.ts");
	const src = readFileSync(new URL("../src/page.ts", import.meta.url), "utf8");
	const imports = [...src.matchAll(/^\s*import\s+(type\s+)?[^;]*?from\s+["']([^"']+)["']/gm)].filter((m) => !m[1]).map((m) => m[2]);
	assert.deepEqual(imports, ["./core/request-memo.js"]);
});
