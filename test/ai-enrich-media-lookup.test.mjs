// Run: node --test test/ai-enrich-media-lookup.test.mjs
// AI Enrich's own D1 read (enrichIo.mediaIdsByKey in src/ai/editor-enrich.ts), which the route's tests replace: the
// storage keys of Styled images to media ids, 90 bound values per statement, one round trip for a round's keys.
import "./ts-resolve.mjs";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";

registerHooks({
	resolve(specifier, context, next) {
		if (specifier === "cloudflare:workers") {
			return { url: "data:text/javascript,export const env = new Proxy({}, { get: (_, k) => globalThis.__testEnv?.[k] }); export const waitUntil = (p) => p;", shortCircuit: true };
		}
		// The model providers can't run under Node (see test/ai.test.mjs); nothing here calls a model.
		if (specifier === "./providers.js" && context.parentURL?.includes("/src/ai/")) {
			return { url: "data:text/javascript,export const PROVIDERS = []; export const PROVIDER_HOSTS = []; export async function chat() { throw new Error('no model calls in tests'); } export async function listModels() { return []; }", shortCircuit: true };
		}
		return next(specifier, context);
	},
});

const { enrichIo } = await import("../src/ai/editor-enrich.ts");

/** A D1 stand-in over node:sqlite with EmDash's media table (its columns here), keeping every statement and round trip. */
function d1(rows) {
	const db = new DatabaseSync(":memory:");
	db.exec("CREATE TABLE media (id TEXT PRIMARY KEY, storage_key TEXT NOT NULL, filename TEXT); CREATE INDEX idx_media_storage_key ON media (storage_key);");
	const insert = db.prepare("INSERT INTO media (id, storage_key, filename) VALUES (?, ?, ?)");
	for (const [id, key] of rows) insert.run(id, key, key);
	const stats = { roundTrips: 0, batches: [], statements: [] };
	const statement = (sql, params = []) => ({
		sql,
		params,
		bind: (...values) => statement(sql, values),
		all: async () => {
			stats.roundTrips++;
			return run(sql, params);
		},
	});
	const run = (sql, params) => {
		stats.statements.push({ sql, params });
		return { results: db.prepare(sql).all(...params), success: true, meta: {} };
	};
	return {
		stats,
		sqlite: db,
		prepare: (sql) => statement(sql),
		batch: async (statements) => {
			stats.roundTrips++;
			stats.batches.push(statements.length);
			return statements.map((s) => run(s.sql, s.params));
		},
	};
}

const marks = (n) => Array.from({ length: n }, () => "?").join(",");
const sqlFor = (n) => `SELECT id, storage_key FROM media WHERE storage_key IN (${marks(n)})`;

test("200 storage keys: three statements of 90, 90 and 20 bound values in one D1 batch, and the rows as key → id", async () => {
	const keys = Array.from({ length: 200 }, (_, i) => `file-${i}.png`);
	// In the library: the first, one on each side of both statement borders, the last, and others never asked for.
	const inLibrary = [0, 89, 90, 179, 180, 199];
	const db = d1([...inLibrary.map((i) => [`ID${i}`, `file-${i}.png`]), ["OTHER", "other.png"], ["CASE", "FILE-1.PNG"]]);
	globalThis.__testEnv = { DB: db };
	const found = await enrichIo.mediaIdsByKey(keys);
	assert.deepEqual([...found].sort(), inLibrary.map((i) => [`file-${i}.png`, `ID${i}`]).sort(), "only the keys asked for, by exact key (case matters)");
	assert.deepEqual([db.stats.roundTrips, db.stats.batches], [1, [3]], "one round trip");
	assert.deepEqual(db.stats.statements.map((s) => s.sql), [sqlFor(90), sqlFor(90), sqlFor(20)]);
	assert.deepEqual(db.stats.statements.map((s) => s.params), [keys.slice(0, 90), keys.slice(90, 180), keys.slice(180)], "every key bound once, in order, never over D1's 100 per statement");
});

test("a key is only ever a bound value; one statement runs on its own; 90 and 91 keys split where they should", async () => {
	const hostile = "x') OR 1=1 --.png";
	const db = d1([["M1", "one.png"], ["M2", hostile]]);
	globalThis.__testEnv = { DB: db };
	assert.deepEqual([...(await enrichIo.mediaIdsByKey([hostile, "nothing.png"]))], [[hostile, "M2"]]);
	assert.deepEqual(db.stats.statements, [{ sql: sqlFor(2), params: [hostile, "nothing.png"] }]);
	assert.deepEqual([db.stats.roundTrips, db.stats.batches], [1, []], "a single statement isn't a batch");

	for (const [count, sizes] of [[90, [90]], [91, [90, 1]]]) {
		const each = d1([["M1", "k0.png"]]);
		globalThis.__testEnv = { DB: each };
		const found = await enrichIo.mediaIdsByKey(Array.from({ length: count }, (_, i) => `k${i}.png`));
		assert.deepEqual([...found], [["k0.png", "M1"]]);
		assert.deepEqual(each.stats.statements.map((s) => s.params.length), sizes, `${count} keys`);
	}
});

test("rows that aren't an id and a key as text are dropped; no keys or no database reads nothing", async () => {
	const rows = [{ id: "M1", storage_key: "one.png" }, { id: 7, storage_key: "two.png" }, { id: "M3", storage_key: null }, { id: null, storage_key: "four.png" }];
	const answers = { prepared: 0 };
	globalThis.__testEnv = {
		DB: {
			prepare: () => {
				answers.prepared++;
				const s = { bind: () => s, all: async () => ({ results: rows }) };
				return s;
			},
		},
	};
	assert.deepEqual([...(await enrichIo.mediaIdsByKey(["one.png", "two.png", "four.png"]))], [["one.png", "M1"]]);
	assert.equal(answers.prepared, 1);
	assert.deepEqual([...(await enrichIo.mediaIdsByKey([]))], []);
	assert.equal(answers.prepared, 1, "no keys: no statement");
	globalThis.__testEnv = {};
	assert.deepEqual([...(await enrichIo.mediaIdsByKey(["one.png"]))], [], "no DB binding: nothing found, nothing thrown");
});

test("a failing read rejects, so the route can say the Styled images couldn't be matched", async () => {
	const failing = { bind: () => failing, all: async () => Promise.reject(new Error("D1_ERROR: no such table: media")) };
	globalThis.__testEnv = { DB: { prepare: () => failing } };
	await assert.rejects(enrichIo.mediaIdsByKey(["one.png"]), /no such table: media/);
});

test("the media bases the route matches by are the site's own, read afresh from its settings: none until a media host is saved", async () => {
	const features = await import("../src/core/features.ts");
	const db = d1([]);
	db.sqlite.exec("CREATE TABLE options (name TEXT PRIMARY KEY, value TEXT NOT NULL, revision TEXT DEFAULT '0' NOT NULL)");
	globalThis.__testEnv = { DB: db };
	features.invalidateFeatures();
	assert.deepEqual(await enrichIo.mediaBases(), []);
	db.sqlite.prepare("INSERT INTO options (name, value) VALUES (?, ?)").run("plugin:coywolf-pack:settings:imagesMediaHost", JSON.stringify("media.coywolf.com"));
	features.invalidateFeatures();
	assert.deepEqual(await enrichIo.mediaBases(), ["https://media.coywolf.com"]);
	// Left as it was for any other test in this process.
	db.sqlite.exec("DELETE FROM options");
	features.invalidateFeatures();
	assert.deepEqual(await enrichIo.mediaBases(), []);
});
