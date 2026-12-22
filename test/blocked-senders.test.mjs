// Run: node --test test/blocked-senders.test.mjs
//
// Blocked Senders: the rules (src/formBlocklist/lib.ts), and what the wrapped Forms plugin does with a blocked
// submission (src/formBlocklist/wrap.ts), on a stand-in for the plugin. test/forms-contract.test.mjs runs the
// same on the real plugin.
import assert from "node:assert/strict";
import { test } from "node:test";

import "./ts-resolve.mjs";
import { fakeBucket, fakeCollection, fakeFormsPlugin, fakeKv, fakeMediaLibrary, fileForm } from "./fixtures/forms-plugin.mjs";

const lib = await import("../src/formBlocklist/lib.ts");
const uploads = await import("../src/formUploads/lib.ts");
const { wrapFormsPlugin, defaultDeps } = await import("../src/formUploads/wrap.ts");
const { FEATURES } = await import("../src/formBlocklist/pack.ts");

const domain = (value) => ({ type: "domain", value, addedAt: "" });
const address = (value) => ({ type: "address", value, addedAt: "" });
const DAY = 86_400_000;

// ── Rules ────────────────────────────────────────────────────────

test("a domain rule covers the domain and its subdomains, whatever the form's loose email check lets through", () => {
	const rules = [domain("spammy.example")];
	for (const from of [
		"sam@spammy.example",
		"SAM@Spammy.EXAMPLE",
		"  anyone@spammy.example ",
		"sam+news@spammy.example",
		"x@mail.spammy.example",
		'"Sam"<sam@spammy.example>',
		"Sam<sam@spammy.example>",
		"sam@spammy.example,",
		"sam@spammy.example.",
		"sam@spammy.example>",
		"sam@spammy.example(hi)",
		"a@b.co,sam@spammy.example",
		"sam@ｓpammy.example", // full-width s
	]) {
		assert.equal(lib.matchRule(rules, from)?.value, "spammy.example", from);
	}
	for (const from of ["sam@notspammy.example", "sam@spammy.example.example.com", "spammy.example@example.com", "sam@spammy.com", "spammy.example", "", "@", null, undefined, 7, ["sam@spammy.example"]]) {
		assert.equal(lib.matchRule(rules, from), null, String(from));
	}
});

test("an address rule covers that address and its + variations only", () => {
	const rules = [address("sam@spammy.example")];
	for (const from of ["sam@spammy.example", "Sam@Spammy.example", "sam+1@spammy.example", '"L"<sam@spammy.example>', '"sam"@spammy.example']) assert.ok(lib.matchRule(rules, from), from);
	for (const from of ["marco@spammy.example", "sam@mail.spammy.example", "sams@spammy.example", "xsam@spammy.example", "sam@example.com"]) assert.equal(lib.matchRule(rules, from), null, from);
	const tagged = [address("sam+spam@spammy.example")];
	assert.ok(lib.matchRule(tagged, "sam+spam@spammy.example"));
	assert.equal(lib.matchRule(tagged, "sam@spammy.example"), null);
	assert.equal(lib.matchRule([address("+@spammy.example")], "+x@spammy.example"), null, "a leading + isn't a tag");
});

test("international domains match in either spelling", () => {
	assert.equal(lib.parseRule("bücher.example").rule.value, "xn--bcher-kva.example");
	const rules = [domain("xn--bcher-kva.example")];
	assert.ok(lib.matchRule(rules, "a@bücher.example"));
	assert.ok(lib.matchRule(rules, "a@BÜCHER.example"));
	assert.ok(lib.matchRule(rules, "a@xn--bcher-kva.example"));
});

test("parseRule: what can be typed or pasted", () => {
	const ok = (raw) => {
		const parsed = lib.parseRule(raw);
		assert.ok(parsed.ok, `${raw}: ${parsed.message}`);
		return `${parsed.rule.type} ${parsed.rule.value}`;
	};
	assert.equal(ok("sam@spammy.example"), "address sam@spammy.example");
	assert.equal(ok(" Sam <Sam@Spammy.example> "), "address sam@spammy.example");
	assert.equal(ok("mailto:sam@spammy.example"), "address sam@spammy.example");
	assert.equal(ok("someone@gmail.com"), "address someone@gmail.com");
	for (const raw of ["spammy.example", "SPAMMY.EXAMPLE", "@spammy.example", "*@spammy.example", "*.spammy.example", "www.spammy.example", "https://www.spammy.example/about?x=1", "spammy.example/", "spammy.example."]) {
		assert.equal(ok(raw), "domain spammy.example", raw);
	}
	assert.equal(ok("mail.spammy.example"), "domain mail.spammy.example");
	assert.equal(ok("spammy.co.uk"), "domain spammy.co.uk");
	assert.equal(ok("https://user@spammy.example/x"), "domain spammy.example");
	assert.equal(ok("mail.ru"), "domain mail.ru", "typing a regional service is a choice");
});

test("parseRule refuses what isn't a rule, and domains that would block everyone", () => {
	const no = (raw) => {
		const parsed = lib.parseRule(raw);
		assert.equal(parsed.ok, false, raw);
		return parsed.message;
	};
	for (const raw of ["", "   ", null, 5]) assert.match(no(raw), /Enter an email address or a domain/);
	for (const raw of ["spammy", "io", ".io", "@", "*", "sam@", "sam@spammy", "a b.com", "10.0.0.1", "sam@10.0.0.1", "-x.io", "exa_mple.com", '"a b"@example.com', `${"x".repeat(65)}@example.com`, `${"x".repeat(64)}.com`]) {
		assert.match(no(raw), /isn't an email address or a domain/, raw);
	}
	for (const raw of ["sam@spammy.example, ana@spammy.example", "sam@spammy.example bob@example.com"]) assert.match(no(raw), /one address or domain at a time/, raw);
	for (const raw of ["user:pass@example.com", "sam/x@example.com", "Sam sam@example.com"]) assert.match(no(raw), /isn't an email address or a domain/, raw);
	for (const raw of ["gmail.com", "@outlook.com", "yahoo.co.uk", "iCloud.com", "proton.me", "appleid.com", "outlook.com.au", "hotmail.be", "yahoo.com.sg", "googlemail.co.uk"]) assert.match(no(raw), /Block the full address instead/, raw);
	for (const raw of ["co.uk", "com.au", "org.uk", "me.uk", "k12.ca.us"]) assert.match(no(raw), /Enter the full domain/, raw);
});

test("only a sender's own domain gets a one-click button", () => {
	for (const d of ["spammy.example", "mail.spammy.example", "coywolf.com", "spammy.co.uk", "livestrong.com"]) assert.equal(lib.isOneSendersDomain(d), true, d);
	for (const d of ["gmail.com", "hotmail.com.au", "mail.ru", "qq.com", "naver.com", "seznam.cz", "nhs.uk", "com.au"]) assert.equal(lib.isOneSendersDomain(d), false, d);
});

test("normalizeRules leaves out anything that isn't a rule", () => {
	assert.deepEqual(lib.normalizeRules(null), []);
	assert.deepEqual(lib.normalizeRules([domain("a.com")]), []);
	assert.deepEqual(lib.normalizeRules({ rules: [domain("a.com"), null, { type: "address", value: "no-at" }, { type: "domain", value: "" }, { type: "x", value: "b.com" }, { type: "domain", value: "c.com", addedAt: 3, extra: 1 }] }), [domain("a.com"), domain("c.com")]);
});

test("expiresAt: 30 days, or the form's own retention when that's shorter", () => {
	const days = (retention) => Date.parse(lib.expiresAt(0, retention)) / DAY;
	assert.equal(days(0), 30);
	assert.equal(days(undefined), 30);
	assert.equal(days(7), 7);
	assert.equal(days(365), 30);
});

// ── Reading the list ─────────────────────────────────────────────

const optionsDb = (rows) => ({
	prepare: (sql) => ({
		bind: (...names) => ({
			all: async () => {
				assert.match(sql, /FROM options WHERE name IN/);
				if (rows instanceof Error) throw rows;
				return { results: names.filter((n) => n in rows).map((name) => ({ name, value: JSON.stringify(rows[name]) })) };
			},
		}),
	}),
});
const FEATURES_ROW = "plugin:coywolf-pack:settings:features";
const RULES_ROW = "plugin:emdash-forms:coywolf-blocked-senders:rules";
const quiet = async (run) => {
	const real = console.error;
	const lines = [];
	console.error = (...args) => lines.push(args.join(" "));
	try {
		return { result: await run(), lines };
	} finally {
		console.error = real;
	}
};

test("isSenderBlocked for a site's own code: only with the switch on, and never when the list can't be read", async () => {
	const { isSenderBlocked } = await import("../src/blocked-senders.ts");
	const rules = { rules: [domain("spammy.example")] };
	assert.equal(await isSenderBlocked(optionsDb({ [FEATURES_ROW]: { formBlocklist: true }, [RULES_ROW]: rules }), "sam@spammy.example"), true);
	assert.equal(await isSenderBlocked(optionsDb({ [FEATURES_ROW]: { formBlocklist: true }, [RULES_ROW]: rules }), "jane@example.com"), false);
	assert.equal(await isSenderBlocked(optionsDb({ [FEATURES_ROW]: { formBlocklist: false }, [RULES_ROW]: rules }), "sam@spammy.example"), false);
	assert.equal(await isSenderBlocked(optionsDb({ [RULES_ROW]: rules }), "sam@spammy.example"), false, "off until it's turned on");
	assert.equal(await isSenderBlocked(optionsDb({ [FEATURES_ROW]: { formBlocklist: true } }), "sam@spammy.example"), false);
	const { result, lines } = await quiet(() => isSenderBlocked(optionsDb(new Error("D1_ERROR: overloaded")), "sam@spammy.example"));
	assert.equal(result, false);
	assert.match(lines[0], /D1_ERROR: overloaded/);
	assert.equal((await quiet(() => isSenderBlocked(undefined, "sam@spammy.example"))).result, false, "no database binding");
});

test("the site-code entry imports nothing from EmDash, Astro or Cloudflare (it's loaded from middleware)", async () => {
	const { readFileSync } = await import("node:fs");
	const seen = new Set();
	const visit = (url) => {
		if (seen.has(url.href)) return;
		seen.add(url.href);
		for (const [, spec] of readFileSync(url, "utf8").matchAll(/^(?:import|export)\s[^;]*?from\s+"([^"]+)";/gm)) {
			assert.ok(spec.startsWith("."), `${url.pathname} imports ${spec}`);
			visit(new URL(spec.replace(/\.js$/, ".ts"), url));
		}
	};
	visit(new URL("../src/blocked-senders.ts", import.meta.url));
	assert.ok(seen.size >= 2);
});

test("the switch is registered, off by default", () => {
	assert.equal(FEATURES[0].id, "formBlocklist");
	assert.equal(FEATURES[0].default, false);
});

test("defaultDeps().blocklist(): null outside a Worker (no database), so nobody is blocked", async () => {
	assert.equal(await defaultDeps().blocklist(), null);
});

// ── The wrapped Forms plugin ─────────────────────────────────────

const contact = (settings = {}) => ({
	name: "Contact",
	slug: "contact",
	status: "active",
	submissionCount: 0,
	lastSubmissionAt: null,
	pages: [{ fields: [{ name: "name", label: "Name", type: "text" }, { name: "email", label: "Email", type: "email" }, { name: "message", label: "Message", type: "textarea" }] }],
	settings: { confirmationMessage: "Thanks!", notifyEmails: ["owner@example.com"], retentionDays: 0, autoresponder: { subject: "Got it", body: "We'll reply." }, webhookUrl: "https://hooks.example/x", ...settings },
});

function setup({ enabled = true, rules = [domain("spammy.example")], privateFiles = false, settings, unreadable = false } = {}) {
	const bucket = fakeBucket();
	const media = fakeMediaLibrary();
	const kv = fakeKv();
	if (rules.length) kv.map.set(lib.RULES_KEY, { rules });
	const state = { enabled, unreadable, sent: [], fetched: [], scheduled: [], logs: [] };
	const deps = {
		bucket: async () => bucket,
		mediaBucket: async () => fakeBucket(),
		database: async () => undefined,
		enabled: async () => privateFiles,
		blocklist: async () => (state.unreadable ? null : { enabled: state.enabled, rules: lib.normalizeRules(await kv.get(lib.RULES_KEY)) }),
	};
	const wrapped = wrapFormsPlugin(fakeFormsPlugin(), deps);
	const storage = { forms: fakeCollection({ f1: contact(settings), f2: fileForm("f2", "upload") }), submissions: fakeCollection() };
	const seq = { n: 0 };
	const log = (level) => (message, data) => state.logs.push([level, message, data]);
	const ctx = (input, extra = {}) => ({
		input,
		media,
		kv,
		storage,
		__seq: seq,
		email: { send: async (m) => void state.sent.push(m) },
		http: { fetch: async (url) => (state.fetched.push(url), new Response("ok")) },
		cron: { schedule: async (name, opts) => void state.scheduled.push([name, opts.schedule]) },
		log: { info: log("info"), warn: log("warn"), error: log("error") },
		...extra,
	});
	const call = (name, input, extra) => wrapped.routes[name].handler(ctx(input, extra));
	const route = (name, input, extra) => call(`${lib.ROUTE_PREFIX}${name}`, input, extra);
	const send = (email, extra, formId = "f1") => call("submit", { formId, data: { name: "Sam", email, message: "Hi" } }, extra);
	const sweep = (at) => {
		const now = Date.now;
		Date.now = () => at;
		return wrapped.hooks.cron.handler({ name: uploads.SWEEP_TASK }, ctx(undefined)).finally(() => (Date.now = now));
	};
	return { wrapped, bucket, media, kv, state, storage, ctx, call, route, send, sweep, rows: storage.submissions.rows };
}

test("a blocked sender gets the same answer; the copy is stored apart, and nothing is emailed, called or counted", async () => {
	const s = setup();
	const normal = await s.send("jane@example.com");
	assert.equal(s.state.sent.length, 2, "notification and autoresponder");
	assert.deepEqual(s.state.fetched, ["https://hooks.example/x"]);
	const before = structuredClone(s.storage.forms.rows.get("f1"));
	assert.equal(before.submissionCount, 1);

	const blocked = await s.send("sam@spammy.example");
	assert.deepEqual(blocked, normal);
	assert.equal(s.state.sent.length, 2, "no email");
	assert.equal(s.state.fetched.length, 1, "no webhook");
	assert.deepEqual(s.storage.forms.rows.get("f1"), before, "the form's count and last submission are untouched");

	assert.equal(s.rows.size, 2);
	const copy = s.rows.get("sub0002");
	assert.equal(copy.formId, lib.BLOCKED_FORM_ID);
	assert.equal(copy.blocked.formId, "f1");
	assert.equal(copy.blocked.rule, "spammy.example");
	assert.equal(copy.blocked.address, "sam@spammy.example");
	assert.equal(Date.parse(copy.blocked.expiresAt) - Date.parse(copy.blocked.at), 30 * DAY);
	assert.equal(copy.data.message, "Hi");

	// The next sender in the same process isn't affected.
	await s.send("jane@example.com");
	assert.equal(s.state.sent.length, 4);
	assert.equal(s.storage.forms.rows.get("f1").submissionCount, 2);
});

test("nobody is blocked with the switch off, without rules, or when the list can't be read", async () => {
	for (const options of [{ enabled: false }, { rules: [] }, { unreadable: true }]) {
		const s = setup(options);
		await s.send("sam@spammy.example");
		assert.equal(s.state.sent.length, 2, JSON.stringify(options));
		assert.equal(s.rows.get("sub0001").formId, "f1");
		assert.equal("blocked" in s.rows.get("sub0001"), false);
	}
});

test("a sender who can't be checked is delivered", async () => {
	const s = setup();
	let reads = 0;
	const forms = { ...s.storage.forms, get: async (id) => (++reads === 2 ? Promise.reject(new Error("D1_ERROR")) : s.storage.forms.get(id)) };
	await s.send("sam@spammy.example", { storage: { ...s.storage, forms } });
	assert.equal(reads, 2);
	assert.equal(s.rows.get("sub0001").formId, "f1");
	assert.equal(s.state.sent.length, 2);
	assert.match(s.state.logs.find(([level]) => level === "error")[1], /delivering it/);
});

test("a copy that can't be stored fails like any submission: nothing is lost without a word", async () => {
	const s = setup();
	const submissions = { ...s.storage.submissions, put: async () => Promise.reject(new Error("D1_ERROR: full")) };
	await assert.rejects(s.send("sam@spammy.example", { storage: { ...s.storage, submissions } }), /D1_ERROR: full/);
	assert.equal(s.state.sent.length, 0);
});

test("every email field is checked, and only email fields", async () => {
	const s = setup();
	const form = s.storage.forms.rows.get("f1");
	form.pages.push({ fields: [{ name: "work", label: "Work email", type: "email" }] });
	await s.call("submit", { formId: "f1", data: { email: "jane@example.com", work: "x@spammy.example", message: "Hi" } });
	assert.equal(s.rows.get("sub0001").formId, lib.BLOCKED_FORM_ID);
	assert.equal(s.rows.get("sub0001").blocked.address, "x@spammy.example");
	await s.call("submit", { formId: "contact", data: { email: "jane@example.com", message: "Do you know sam@spammy.example?" } });
	assert.equal(s.rows.get("sub0002").formId, "f1");
});

test("the copy goes when the form's own submissions would, if that's sooner", async () => {
	const s = setup({ settings: { retentionDays: 7 } });
	await s.send("sam@spammy.example");
	const { at, expiresAt } = s.rows.get("sub0001").blocked;
	assert.equal(Date.parse(expiresAt) - Date.parse(at), 7 * DAY);
});

test("the daily task deletes copies past their date, and leaves the rest", async () => {
	const s = setup();
	await s.send("sam@spammy.example");
	await s.send("jane@example.com");
	await s.sweep(Date.now() + 29 * DAY);
	assert.equal(s.rows.size, 2);
	await s.sweep(Date.now() + 31 * DAY);
	assert.deepEqual([...s.rows.keys()], ["sub0002"]);
});

test("the daily task gets through more copies than one page or one statement holds", async () => {
	const s = setup();
	for (let i = 0; i < 250; i++) await s.send("sam@spammy.example");
	await s.send("jane@example.com");
	await s.sweep(Date.now() + 31 * DAY);
	assert.deepEqual([...s.rows.values()].map((r) => r.formId), ["f1"]);
});

const file = (name = "bug.png") => ({ files: { screenshot: { filename: name, contentType: "image/png", bytes: new TextEncoder().encode("png") } } });
const sendFile = (s, email) => s.call("submit", { formId: "f2", data: { email, message: "Hi" }, ...file() });

test("a blocked message's private file stays with its copy, then goes with it", async () => {
	const s = setup({ privateFiles: true });
	await sendFile(s, "sam@spammy.example");
	assert.equal(s.bucket.objects.size, 1);
	assert.equal(s.media.items.size, 0);
	const [entry] = (await s.kv.list(uploads.ENTRY_PREFIX)).map((e) => e.value);
	assert.equal(entry.submissionId, "sub0001", "linked to the copy, or the daily tidy would delete it as an orphan");
	await s.sweep(Date.now() + 2 * DAY);
	assert.equal(s.bucket.objects.size, 1);
	await s.sweep(Date.now() + 31 * DAY);
	assert.equal(s.bucket.objects.size, 0);
	assert.equal(s.rows.size, 0);
	assert.deepEqual(await s.kv.list(uploads.ENTRY_PREFIX), []);
});

test("a private file whose link to the copy was missed is linked by the daily task, not deleted", async () => {
	const s = setup({ privateFiles: true });
	await sendFile(s, "sam@spammy.example");
	const [{ key, value }] = await s.kv.list(uploads.ENTRY_PREFIX);
	await s.kv.set(key, { ...value, submissionId: null });
	await s.sweep(Date.now() + 2 * DAY);
	assert.equal(s.bucket.objects.size, 1);
	assert.equal((await s.kv.get(key)).submissionId, "sub0001");
});

test("a blocked message's file in the media library goes with its copy", async () => {
	const s = setup();
	await sendFile(s, "sam@spammy.example");
	assert.equal(s.media.items.size, 1);
	await s.sweep(Date.now() + 31 * DAY);
	assert.equal(s.media.items.size, 0);
	assert.equal(s.rows.size, 0);
});

test("a copy whose file can't be deleted is kept and tried again", async () => {
	const s = setup();
	await sendFile(s, "sam@spammy.example");
	const real = s.media.delete;
	s.media.delete = async () => Promise.reject(new Error("R2 is down"));
	await s.sweep(Date.now() + 31 * DAY);
	assert.equal(s.rows.size, 1);
	await assert.rejects(s.route("blocked/delete", { id: "sub0001" }), /couldn't be deleted/);
	s.media.delete = real;
	await s.sweep(Date.now() + 32 * DAY);
	assert.equal(s.rows.size, 0);
	assert.equal(s.media.items.size, 0);
});

test("a copy moved to its form's submissions while the daily task runs is kept, with its file", async () => {
	const s = setup();
	await sendFile(s, "sam@spammy.example");
	await sendFile(s, "ana@spammy.example");
	const real = s.storage.submissions.query;
	s.storage.submissions.query = async (...args) => {
		const page = await real.call(s.storage.submissions, ...args);
		s.storage.submissions.query = real;
		await s.route("blocked/restore", { id: "sub0001" });
		return page;
	};
	await s.sweep(Date.now() + 31 * DAY);
	assert.deepEqual([...s.rows].map(([id, row]) => [id, row.formId]), [["sub0001", "f2"]]);
	assert.equal(s.media.items.size, 1);
});

test("the plugin's own tasks and the tidy still run when deleting old copies fails", async () => {
	const s = setup({ privateFiles: true });
	await sendFile(s, "jane@example.com");
	s.rows.delete("sub0001");
	const real = s.storage.submissions.query;
	s.storage.submissions.query = async () => Promise.reject(new Error("D1_ERROR"));
	await s.sweep(Date.now() + 2 * DAY).finally(() => (s.storage.submissions.query = real));
	assert.equal(s.bucket.objects.size, 0, "the orphaned file was tidied");
	assert.ok(s.state.logs.some(([level, message]) => level === "error" && /old blocked/.test(message)));
});

// ── Admin routes ─────────────────────────────────────────────────

const ROUTES = ["blocked/delete", "blocked/list", "blocked/restore", "recent", "rules/add", "rules/remove", "status"];

test("the routes are admin-only (plugins:manage, never public)", () => {
	const { wrapped } = setup();
	const added = Object.keys(wrapped.routes).filter((n) => n.startsWith(lib.ROUTE_PREFIX));
	assert.deepEqual(added.sort(), ROUTES.map((n) => `${lib.ROUTE_PREFIX}${n}`));
	for (const name of added) {
		assert.equal(wrapped.routes[name].permission, "plugins:manage", name);
		assert.ok(!wrapped.routes[name].public, name);
	}
	assert.equal(wrapped.routes.submit.public, true);
});

test("add and remove rules: the list takes effect at once, and the daily task is scheduled", async () => {
	const s = setup({ rules: [] });
	const added = await s.route("rules/add", { value: "@Spammy.example" });
	assert.equal(added.added, "spammy.example");
	assert.deepEqual(added.rules.map((r) => [r.type, r.value]), [["domain", "spammy.example"]]);
	assert.ok(Date.parse(added.rules[0].addedAt));
	assert.deepEqual(s.state.scheduled, [[uploads.SWEEP_TASK, "@daily"]]);
	await s.send("sam@spammy.example");
	assert.equal(s.rows.get("sub0001").formId, lib.BLOCKED_FORM_ID);

	await assert.rejects(s.route("rules/add", { value: "spammy.example" }), /already on the list/);
	await assert.rejects(s.route("rules/add", { value: "gmail.com" }), /full address/);
	await assert.rejects(s.route("rules/add", {}));
	assert.deepEqual((await s.route("rules/add", { value: "bob@example.com" })).rules.map((r) => r.value), ["bob@example.com", "spammy.example"], "newest first");

	assert.deepEqual((await s.route("rules/remove", { value: "spammy.example" })).rules.map((r) => r.value), ["bob@example.com"]);
	await s.send("sam@spammy.example");
	assert.equal(s.rows.get("sub0002").formId, "f1");
});

test("two changes at once: neither is lost", async () => {
	const s = setup({ rules: [] });
	await Promise.all(["a.example", "b.example", "c.example"].map((value) => s.route("rules/add", { value })));
	assert.deepEqual((await s.route("status")).rules.map((r) => r.value).sort(), ["a.example", "b.example", "c.example"]);
});

test("status says whether it's on, and whether the list could be read where forms are submitted", async () => {
	const s = setup();
	assert.deepEqual(await s.route("status"), { enabled: true, readable: true, rules: [domain("spammy.example")], keepDays: 30 });
	assert.deepEqual(s.state.scheduled, [[uploads.SWEEP_TASK, "@daily"]]);
	s.state.enabled = false;
	assert.equal((await s.route("status")).enabled, false);
	s.state.unreadable = true;
	const status = await s.route("status");
	assert.equal(status.readable, false);
	assert.equal(status.rules.length, 1, "still shown");
});

test("recent senders: one row per address, newest first, without the blocked copies", async () => {
	const s = setup();
	await s.send("sam@spammy.example");
	s.state.enabled = false;
	for (const from of ["jane@example.com", '"Jane"<Jane@Example.com>', "sam@spammy.example", "bob@gmail.com", "not an address"]) await s.send(from);
	const { items } = await s.route("recent");
	assert.deepEqual(items.map((i) => [i.address, i.domain, i.messages, i.blockedBy]), [
		["bob@gmail.com", null, 1, null],
		["sam@spammy.example", "spammy.example", 1, "spammy.example"],
		["jane@example.com", "example.com", 2, null],
	]);
	assert.equal(items[0].formName, "Contact");
	assert.match(items[0].preview, /Sam · bob@gmail.com · Hi/);
});

test("the blocked list: newest first, a page at a time, with the message as the form labels it", async () => {
	const s = setup();
	for (let i = 0; i < 30; i++) await s.send(`sam+${i}@spammy.example`);
	await s.send("jane@example.com");
	const first = await s.route("blocked/list", {});
	assert.equal(first.total, 30);
	assert.equal(first.items.length, 25);
	assert.equal(first.items[0].address, "sam+29@spammy.example");
	assert.deepEqual(first.items[0].fields, [{ label: "Name", value: "Sam" }, { label: "Email", value: "sam+29@spammy.example" }, { label: "Message", value: "Hi" }]);
	assert.equal(first.items[0].formName, "Contact");
	assert.equal(first.items[0].rule, "spammy.example");
	const second = await s.route("blocked/list", { cursor: first.cursor });
	assert.equal(second.items.length, 5);
	assert.equal(second.cursor, null);
	s.storage.forms.rows.delete("f1");
	const [orphan] = (await s.route("blocked/list", {})).items;
	assert.equal(orphan.formExists, false);
	assert.equal(orphan.fields[2].value, "Hi", "still readable");
});

test("move a copy to the form's submissions: a normal new submission, counted, and nothing emailed", async () => {
	const s = setup({ privateFiles: true });
	await s.send("sam@spammy.example");
	await sendFile(s, "sam@spammy.example");
	assert.deepEqual(await s.route("blocked/restore", { id: "sub0001" }), { restored: true });
	const row = s.rows.get("sub0001");
	assert.equal(row.formId, "f1");
	assert.equal(row.status, "new");
	assert.equal("blocked" in row, false);
	assert.equal(s.storage.forms.rows.get("f1").submissionCount, 1);
	assert.equal(s.state.sent.length, 0);
	assert.equal(s.state.fetched.length, 0);

	await s.route("blocked/restore", { id: "sub0002" });
	await s.sweep(Date.now() + 31 * DAY);
	assert.equal(s.rows.size, 2, "no longer deleted after 30 days");
	assert.equal(s.bucket.objects.size, 1, "with its file");
});

test("restore and delete only touch blocked copies", async () => {
	const s = setup();
	await s.send("jane@example.com");
	await s.send("sam@spammy.example");
	for (const name of ["blocked/restore", "blocked/delete"]) {
		await assert.rejects(s.route(name, { id: "sub0001" }), /isn't in the Blocked list/);
		await assert.rejects(s.route(name, { id: "nope" }), /isn't in the Blocked list/);
	}
	s.storage.forms.rows.delete("f1");
	await assert.rejects(s.route("blocked/restore", { id: "sub0002" }), /form this message was sent with was deleted/);
	assert.equal(s.rows.get("sub0002").formId, lib.BLOCKED_FORM_ID);
	assert.deepEqual(await s.route("blocked/delete", { id: "sub0002" }), { deleted: true });
	assert.deepEqual([...s.rows.keys()], ["sub0001"]);
});
