// Run: EMDASH_FORMS_DIR=<unpacked @emdash-cms/plugin-forms> node --test test/forms-contract.test.mjs
//
// Blocked Senders on the real EmDash Forms plugin, registered with EmDash's own plugin manager on an in-memory
// SQLite database with EmDash's schema. src/formBlocklist/wrap.ts relies on how the plugin's submit handler
// works inside (it stores the submission with storage.submissions.put before it counts, emails or calls a
// webhook, and reads ctx.email and ctx.http from the context it's given), which the plugin doesn't promise: a
// change there would deliver blocked messages, or tell a blocked sender, without an error.
//
// CI unpacks the plugin (its sources; it isn't a dependency of the pack) and sets EMDASH_FORMS_DIR. Without it
// these tests are skipped.
import "./ts-resolve.mjs";

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { join, resolve } from "node:path";
import { after, before, beforeEach, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import { CompiledQuery, Kysely } from "kysely";

const formsDir = process.env.EMDASH_FORMS_DIR && resolve(process.env.EMDASH_FORMS_DIR);
const skip = formsDir ? false : "EMDASH_FORMS_DIR isn't set";
const formsUrl = formsDir && pathToFileURL(`${formsDir}/`).href;
const packUrl = new URL("../package.json", import.meta.url).href;

registerHooks({
	resolve(specifier, context, next) {
		// The plugin is unpacked outside node_modules: its imports (emdash, astro/zod, mime, ulidx) are the pack's installed ones.
		if (formsUrl && context.parentURL?.startsWith(formsUrl) && !specifier.startsWith(".")) return next(specifier, { ...context, parentURL: packUrl });
		return next(specifier, context);
	},
	load(url, context, next) {
		// The plugin's entry reads its version from package.json the way bundlers allow (no import attribute).
		if (formsUrl && url === `${formsUrl}package.json`) {
			const { version } = JSON.parse(readFileSync(fileURLToPath(url), "utf8"));
			return { format: "module", source: `export const version = ${JSON.stringify(version)};`, shortCircuit: true };
		}
		return next(url, context);
	},
});

const lib = await import("../src/formBlocklist/lib.ts");
const { wrapFormsPlugin } = await import("../src/formUploads/wrap.ts");
const { SWEEP_TASK } = await import("../src/formUploads/lib.ts");
const { fakeBucket, fakeMediaLibrary } = await import("./fixtures/forms-plugin.mjs");

const ID = "emdash-forms";
const FORM = "contact-form";
let db;
let manager;
/** What the site around the plugin does in a test: replaced before each one. */
let world;

const freshWorld = () => ({ sent: [], fetched: [], media: fakeMediaLibrary(), bucket: fakeBucket(), privateFiles: false, turnstile: true });

/** A D1Database over the same connection, for the pack's own read of the switch and the rules. */
const d1 = {
	prepare: (query) => ({ bind: (...params) => ({ all: async () => ({ results: (await db.executeQuery(CompiledQuery.raw(query, params))).rows }) }) }),
};

before(async () => {
	if (skip) return;
	const { createDialect } = await import("emdash/db/sqlite");
	const { runMigrations } = await import("emdash/db");
	const { createPluginManager } = await import("emdash");
	const { createPlugin } = await import(`${formsUrl}src/index.ts`);
	db = new Kysely({ dialect: createDialect({ url: ":memory:" }) });
	await runMigrations(db);
	const wrapped = wrapFormsPlugin(createPlugin({}), {
		bucket: async () => world.bucket,
		mediaBucket: async () => undefined,
		database: async () => d1,
		enabled: async () => world.privateFiles,
		blocklist: () => lib.readBlocklist(d1),
	});
	// The site's email, network and media library, in place of the ones the manager has no setup for here. The plugin's
	// storage, KV and input checks are EmDash's own.
	const siteCtx = (ctx) => ({
		...ctx,
		email: { send: async (message) => void world.sent.push(message) },
		http: {
			fetch: async (url, init) => {
				if (url.includes("challenges.cloudflare.com")) return Response.json({ success: world.turnstile, "error-codes": [] });
				world.fetched.push([url, JSON.parse(init.body)]);
				return new Response("ok");
			},
		},
		media: world.media,
	});
	const routes = Object.fromEntries(Object.entries(wrapped.routes).map(([name, route]) => [name, { ...route, handler: (ctx) => route.handler(siteCtx(ctx)) }]));
	const hooks = { ...wrapped.hooks, cron: { ...wrapped.hooks.cron, handler: (event, ctx) => wrapped.hooks.cron.handler(event, siteCtx(ctx)) } };
	manager = createPluginManager({ db });
	manager.register({ ...wrapped, routes, hooks });
	await manager.activate(ID);
});

after(async () => {
	await db?.destroy();
});

const wait = () => new Promise((done) => setTimeout(done, 20));

async function call(route, body) {
	const result = await manager.invokeRoute(ID, route, { request: new Request(`https://example.com/_emdash/api/plugins/${ID}/${route}`, { method: "POST" }), body });
	// The webhook runs after the answer (after()).
	await wait();
	return result;
}

const option = (name, value) => db.insertInto("options").values({ name, value: JSON.stringify(value) }).onConflict((c) => c.column("name").doUpdateSet({ value: JSON.stringify(value) })).execute();
const rows = async (collection) => (await db.selectFrom("_plugin_storage").select(["id", "data"]).where("plugin_id", "=", ID).where("collection", "=", collection).execute()).map((r) => ({ id: r.id, ...JSON.parse(r.data) }));
const formRow = async () => (await rows("forms")).find((f) => f.slug === FORM);

const field = (name, type, extra = {}) => ({ id: name, name, label: name[0].toUpperCase() + name.slice(1), type, required: false, width: "full", ...extra });
const SETTINGS = {
	confirmationMessage: "Thanks! I'll reply soon.",
	redirectUrl: "/thanks/",
	notifyEmails: ["owner@example.com"],
	digestEnabled: false,
	digestHour: 9,
	autoresponder: { subject: "Got it", body: "We'll reply." },
	webhookUrl: "https://hooks.example/x",
	retentionDays: 0,
	spamProtection: "turnstile",
	submitLabel: "Send",
};

/** One form, an empty submissions collection, and spammy.example on the list with the switch on. */
async function reset(settings = {}) {
	world = freshWorld();
	await db.deleteFrom("_plugin_storage").where("plugin_id", "=", ID).execute();
	const now = new Date().toISOString();
	const form = {
		name: "Contact",
		slug: FORM,
		pages: [{ fields: [field("name", "text"), field("email", "email", { required: true }), field("message", "textarea", { required: true }), field("screenshot", "file")] }],
		settings: { ...SETTINGS, ...settings },
		status: "active",
		submissionCount: 0,
		lastSubmissionAt: null,
		createdAt: now,
		updatedAt: now,
	};
	await db.insertInto("_plugin_storage").values({ plugin_id: ID, collection: "forms", id: "form1", data: JSON.stringify(form), created_at: now, updated_at: now }).execute();
	await option(`plugin:${ID}:settings:turnstileSecretKey`, "1x0000000000000000000000000000000AA");
	await option("plugin:coywolf-pack:settings:features", { formBlocklist: true });
	await option(`plugin:${ID}:${lib.RULES_KEY}`, { rules: [] });
	assert.equal((await call(`${lib.ROUTE_PREFIX}rules/add`, { value: "spammy.example" })).success, true);
}

beforeEach(async () => {
	if (!skip) await reset();
});

const TOKEN = { "cf-turnstile-response": "token" };
const submit = (email, { data = {}, files } = {}) => call("submit", { formId: FORM, data: { name: "Sam", email, message: "Hello", ...TOKEN, ...data }, ...(files && { files }) });
const BLOCKED = "sam@spammy.example";
const NORMAL = "jane@example.com";

test("ctx.kv's row for the rules is the one the pack reads with SQL (src/formBlocklist/lib.ts readBlocklist)", { skip }, async () => {
	const { enabled, rules } = await lib.readBlocklist(d1);
	assert.equal(enabled, true);
	assert.deepEqual(rules.map((r) => r.value), ["spammy.example"]);
	assert.equal(await lib.isSenderBlocked(d1, BLOCKED), true);
});

test("a blocked sender gets the same answer as everyone; only the others' messages are emailed, counted and sent to the webhook", { skip }, async () => {
	const normal = await submit(NORMAL);
	assert.equal(normal.success, true, JSON.stringify(normal));
	assert.deepEqual(world.sent.map((m) => m.to), ["owner@example.com", NORMAL], "the notification and the autoresponder");
	assert.equal(world.fetched.length, 1);
	const form = await formRow();
	assert.equal(form.submissionCount, 1);

	const blocked = await submit(BLOCKED);
	assert.deepEqual(blocked, normal);
	assert.equal(world.sent.length, 2);
	assert.equal(world.fetched.length, 1);
	assert.deepEqual(await formRow(), form);

	const stored = await rows("submissions");
	assert.equal(stored.length, 2);
	const copy = stored.find((r) => r.formId === lib.BLOCKED_FORM_ID);
	assert.equal(copy.blocked.formId, "form1");
	assert.equal(copy.data.message, "Hello");
	assert.ok(copy.meta, "the plugin's own fields are kept");
});

test("a blocked sender's mistakes get the same errors: spam check, missing fields, wrong form", { skip }, async () => {
	const same = async (run) => {
		const [normal, blocked] = [await run(NORMAL), await run(BLOCKED)];
		assert.deepEqual(blocked, normal);
		return normal;
	};
	assert.equal((await same((email) => submit(email, { data: { "cf-turnstile-response": "" } }))).success, false);
	world.turnstile = false;
	assert.equal((await same((email) => submit(email))).success, false);
	world.turnstile = true;
	const invalid = await same((email) => submit(email, { data: { message: "" } }));
	assert.equal(invalid.data.success, false);
	assert.equal((await same((email) => call("submit", { formId: "nope", data: { email, ...TOKEN } }))).success, false);
	assert.equal((await rows("submissions")).length, 0);
	assert.equal(world.sent.length, 0);

	await reset({ spamProtection: "honeypot" });
	assert.equal((await same((email) => submit(email, { data: { _hp: "x" } }))).data.success, true);
	assert.equal((await rows("submissions")).length, 0, "the honeypot still stores nothing");
});

test("the plugin's own list, export, digest and retention cleanup never see the copies", { skip }, async () => {
	await reset({ digestEnabled: true, retentionDays: 1 });
	await submit(BLOCKED);
	await submit(NORMAL);
	const list = await call("submissions/list", { formId: "form1" });
	assert.deepEqual(list.data.items.map((i) => i.data.email), [NORMAL], JSON.stringify(list));
	const exported = await call("submissions/export", { formId: "form1", format: "csv" });
	assert.match(JSON.stringify(exported), /jane@example\.com/);
	assert.doesNotMatch(JSON.stringify(exported), /spammy/);
	world.sent = [];
	await manager.invokeCronHook(ID, { name: "digest-form1", scheduledAt: new Date().toISOString() });
	assert.equal(world.sent.length, 1, "the digest was sent");
	assert.doesNotMatch(JSON.stringify(world.sent), /spammy/);

	const now = Date.now;
	Date.now = () => now() + 3 * 86_400_000;
	try {
		await manager.invokeCronHook(ID, { name: SWEEP_TASK, scheduledAt: new Date().toISOString() });
	} finally {
		Date.now = now;
	}
	assert.deepEqual((await rows("submissions")).map((r) => r.formId), ["form1"], "the pack's daily task deleted the copy after the form's 1 day");
});

test("a blocked message's file: stored where the form's files go, and deleted with the copy", { skip }, async () => {
	const files = () => ({ screenshot: { filename: "bug.png", contentType: "image/png", bytes: btoa("png") } });
	for (const privateFiles of [false, true]) {
		await reset();
		world.privateFiles = privateFiles;
		const normal = await submit(NORMAL, { files: files() });
		assert.equal(normal.success, true, JSON.stringify(normal));
		assert.deepEqual(await submit(BLOCKED, { files: files() }), normal);
		const stored = privateFiles ? world.bucket.objects : world.media.items;
		assert.equal(stored.size, 2);
		const { data } = await call(`${lib.ROUTE_PREFIX}blocked/list`, {});
		assert.deepEqual(data.items.map((i) => [i.address, i.files]), [[BLOCKED, ["bug.png"]]]);
		await call(`${lib.ROUTE_PREFIX}blocked/delete`, { id: data.items[0].id });
		assert.equal(stored.size, 1, "the other message's file stays");
		assert.equal((await rows("submissions")).length, 1);
	}
});

test("recent senders and moving a copy back work on the plugin's real storage", { skip }, async () => {
	await submit(NORMAL);
	await submit(BLOCKED);
	const recent = await call(`${lib.ROUTE_PREFIX}recent`, {});
	assert.deepEqual(recent.data?.items.map((i) => i.address), [NORMAL], JSON.stringify(recent));
	const { data } = await call(`${lib.ROUTE_PREFIX}blocked/list`, {});
	assert.equal(data.total, 1);
	assert.equal((await call(`${lib.ROUTE_PREFIX}blocked/restore`, { id: data.items[0].id })).success, true);
	const list = await call("submissions/list", { formId: "form1" });
	assert.deepEqual(list.data.items.map((i) => i.data.email).sort(), [NORMAL, BLOCKED].sort());
	assert.equal((await formRow()).submissionCount, 2);
	assert.equal(world.sent.length, 2, "moving it back emails nobody");
});
