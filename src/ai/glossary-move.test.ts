/**
 * Unit tests for Pack 0.57.0's moves of glossary.io links (the ai/glossary-links
 * route's `move`, linkEntry's LinkOptions.move, planEntryMoves): each listed
 * term's one link goes to an earlier first mention, nothing else changes, and
 * what's remembered about the entry stays as it was.
 * Run: node --import ./test/ts-resolve.mjs --test src/ai/glossary-move.test.ts
 */
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";

// @ts-ignore -- Node runs the .ts source directly; tsc doesn't need to resolve it.
import * as GL from "./glossary-links.ts";
// @ts-ignore -- as above.
import * as LK from "./glossary-linker.ts";
// @ts-ignore -- as above.
import * as G from "./glossary.ts";
// @ts-ignore -- as above.
import * as F from "../core/features.ts";

const links = GL as typeof import("./glossary-links.js");
const linker = LK as typeof import("./glossary-linker.js");
const glossary = G as typeof import("./glossary.js");
const features = F as typeof import("../core/features.js");

features.registerFeatures([
	{ id: "ai", label: "AI Enrichment", description: "", default: false },
	{ id: "ai.glossary", label: "glossary.io definitions", description: "", default: true },
	{ id: "ai.glossaryLinks", label: "glossary.io links", description: "", default: false },
]);

// The model providers can't run under Node (see test/ai.test.mjs). The ai/glossary-links route never calls them, so
// for loading the route they're replaced with a stand-in that only has what the modules read when they load.
const PROVIDERS_STAND_IN = `data:text/javascript,${encodeURIComponent(
	'export const PROVIDERS = [{ id: "workers-ai", label: "Workers AI", textModel: "t", visionModel: "v" }, { id: "anthropic", label: "Anthropic", textModel: "t", visionModel: "v" }]; export const PROVIDER_HOSTS = []; export async function chat() { throw new Error("no model calls in tests"); } export async function listModels() { return []; }',
)}`;
registerHooks({
	resolve(specifier, context, next) {
		if (specifier === "./providers.js" && context.parentURL?.includes("/src/ai/")) return { url: PROVIDERS_STAND_IN, shortCircuit: true };
		return next(specifier, context);
	},
});
// @ts-ignore -- as above.
const routes = (await import("./routes.ts")) as typeof import("./routes.js");
// @ts-ignore -- as above.
const worker = (await import("./worker.ts")) as typeof import("./worker.js");
// @ts-ignore -- as above.
const pack = (await import("./pack.ts")) as typeof import("./pack.js");
// @ts-ignore -- as above.
const aiStore = (await import("./store.ts")) as typeof import("./store.js");

// ── Helpers ──────────────────────────────────────────────────────

type Part = string | { t: string; href: string; marks?: string[] } | { t: string; marks: string[] };
let keyN = 0;
/** A block from text parts; a part with `href` is a link. */
function block(parts: Part[], extra: Record<string, unknown> = {}) {
	const markDefs: Array<{ _type: string; _key: string; href: string }> = [];
	const children = parts.map((p) => {
		const part = typeof p === "string" ? { t: p } : p;
		const marks = [...(("marks" in part && part.marks) || [])];
		if ("href" in part) {
			const k = `m${++keyN}`;
			markDefs.push({ _type: "link", _key: k, href: part.href });
			marks.push(k);
		}
		return { _type: "span", _key: `s${++keyN}`, text: part.t, marks };
	});
	return { _type: "block", _key: `b${++keyN}`, style: "normal", children, markDefs, ...extra };
}

type Child = { _type: string; _key: string; text: string; marks: string[] };
type TestBlock = { _key: string; style?: string; children: Child[]; markDefs: Array<{ _type: string; _key: string; href: string }> };

/** The links in a body's top-level blocks: [text, href] per link run. */
function linksOf(content: unknown): Array<[string, string]> {
	const out: Array<[string, string]> = [];
	for (const b of content as Array<{ children?: Array<{ text: string; marks?: string[] }>; markDefs?: Array<{ _key: string; href: string }> }>) {
		if (!b.children) continue;
		const defs = new Map((b.markDefs ?? []).map((d) => [d._key, d.href]));
		let cur: [string, string] | null = null;
		for (const c of b.children) {
			const href = (c.marks ?? []).map((m) => defs.get(m)).find(Boolean);
			if (href && cur && cur[1] === href) cur[0] += c.text;
			else if (href) out.push((cur = [c.text, href]));
			else cur = null;
		}
	}
	return out;
}

/** Each top-level block's text, exactly. */
const texts = (content: unknown) => (content as Array<{ children?: Array<{ text?: string }> }>).map((b) => (b.children ?? []).map((c) => c.text ?? "").join(""));

const gl = (slug: string) => `https://glossary.io/${slug}/`;
const ent = (qid: string, name: string, more: Record<string, unknown> = {}) => ({ qid, name, type: "Thing", description: "", wikipedia: "", website: "", primary: false, ...more });
const T_OLD = "2026-10-04T23:01:54.489Z";
const WIKI = "https://en.wikipedia.org/wiki/StumbleUpon";
const FASTMAIL = "https://www.fastmail.com/";
const INDEX: Record<string, [string, string, string[]]> = {
	Q911595: ["stumbleupon", "A defunct discovery service.", ["StumbleUpon"]],
	Q95: ["google", "A technology company.", ["Google"]],
	Q180711: ["seo", "Search engine optimization.", ["SEO", "search engine optimization"]],
};
const lookup = (qid: string) => (INDEX[qid] ? { slug: INDEX[qid][0], names: INDEX[qid][2] } : null);
const ENTITIES = [ent("Q911595", "StumbleUpon", { wikipedia: WIKI }), ent("Q95", "Google", { type: "Organization" })];
const CONFIG = linker.linkConfig({}, "https://coywolf.com");

/**
 * Google linked where the 0.56.0 rules put it: the first mention is a one-word name at a sentence start, so the
 * link went to the second, with its possessive inside. Since 0.57.0 the second proves the first is the name.
 */
const MOVE_BODY = () => [
	block(["Google's new results page launched today."]),
	block(["I rely on ", { t: "Google's", href: gl("google") }, " tools daily, and on ", { t: "Fastmail", href: FASTMAIL }, " for mail."]),
];
const MOVE = { keys: ["posts:E1"], move: { "posts:E1": ["Q95"] } };

interface SiteOptions {
	body?: unknown[];
	draft?: string | null;
	version?: number;
	draftBody?: unknown[];
	draftTitle?: string;
	/** null: the entry has no analysis. */
	record?: null;
	memo?: Record<string, unknown>;
	updatedAt?: string;
	features?: Record<string, boolean>;
	/** Fields over the entry's analysis as 0.51.0 stores it: hashes that aren't its text's now (the text changed since), say. */
	analysis?: Record<string, unknown>;
}

/** An entry's hashes (title, text and settings; title and text) under a site's settings now, as its analysis records them. */
const hashesFor = async (ctx: unknown, data: Record<string, unknown>) => (await worker.entryText(ctx as never, "posts", data, await aiStore.readSettings(ctx as never, {}), await features.ctxFeatures(ctx as never)))!;

/** A site with one published post (posts:E1), recording content calls and memo writes. */
function fakeSite(opts: SiteOptions = {}) {
	const body = opts.body ?? MOVE_BODY();
	type Item = { id: string; slug: string; status: string; data: Record<string, unknown>; version: number; updatedAt: string; draftRevisionId: string | null; liveRevisionId: string | null };
	let item: Item = { id: "E1", slug: "joy", status: "published", data: { title: "Joy", content: body }, version: opts.version ?? 3, updatedAt: opts.updatedAt ?? T_OLD, draftRevisionId: opts.draft ?? null, liveRevisionId: "R1" };
	const calls: string[] = [];
	const logs: Array<{ level: string; message: string; data?: Record<string, unknown> }> = [];
	const logged = (level: string) => (message: string, data?: Record<string, unknown>) => {
		calls.push(`log.${level} ${message}`);
		logs.push({ level, message, data });
	};
	let stamp = 0;
	const tick = () => `2026-11-24T12:00:0${++stamp}.000Z`;
	// An analysis as 0.51.0 stores it, with the hashes of the entry's title and text as they are (`analyzed` below puts them in before
	// the first read), unless `analysis` says otherwise.
	const record = { collection: "posts", entryId: "E1", title: "Joy", hash: "h", status: "ok", error: "", entities: ENTITIES, description: "", descriptionStatus: "none", updated: "2026-11-23T00:00:00.000Z" };
	const entries = new Map<string, unknown>(opts.record === null ? [] : [["posts:E1", record]]);
	let analyzed: Promise<void> = Promise.resolve();
	let entryRevision = 0;
	const memos = new Map<string, Record<string, unknown>>();
	if (opts.memo) memos.set("posts:E1", { collection: "posts", entryId: "E1", linked: [], updated: "", ...opts.memo });
	const kv = new Map<string, { value: unknown; revision: string }>();
	let revision = 0;
	const ctx = {
		site: { url: "https://coywolf.com" },
		settings: { get: async (key: string) => (key === "features" ? (opts.features ?? null) : null) },
		kv: {
			get: async (k: string) => kv.get(k)?.value ?? null,
			getVersioned: async (k: string) => kv.get(k) ?? null,
			compareAndSet: async (k: string, rev: string | null, value: unknown) => {
				if ((kv.get(k)?.revision ?? null) !== rev) return { applied: false };
				kv.set(k, { value, revision: String(++revision) });
				return { applied: true };
			},
			compareAndDelete: async (k: string, rev: string) => {
				if (kv.get(k)?.revision === rev) kv.delete(k);
				return true;
			},
		},
		log: { info: logged("info"), warn: logged("warn"), error: logged("error") },
		schema: { listCollections: async () => [{ slug: "posts", routable: true, hidden: false }], getCollection: async () => ({ slug: "posts", supports: ["revisions", "drafts"], fields: [{ slug: "title", type: "string", sortOrder: 0 }, { slug: "content", type: "portableText", sortOrder: 1 }] }) },
		storage: {
			aiEntries: {
				get: async (k: string) => (await analyzed, entries.get(k) ?? null),
				put: async (k: string, v: unknown) => {
					await analyzed;
					calls.push("entry");
					entryRevision++;
					entries.set(k, v);
				},
				getVersioned: async (k: string) => (await analyzed, entries.has(k) ? { value: structuredClone(entries.get(k)), revision: String(entryRevision) } : null),
				compareAndSet: async (k: string, rev: string | null, v: unknown) => {
					await analyzed;
					if ((entries.has(k) ? String(entryRevision) : null) !== rev) return { applied: false };
					calls.push("entry");
					entryRevision++;
					entries.set(k, v);
					return { applied: true };
				},
				query: async () => (await analyzed, { items: [...entries].map(([id, data]) => ({ id, data })), hasMore: false }),
			},
			aiQueue: { get: async () => null, put: async () => void calls.push("queue") },
			aiLinks: {
				get: async (k: string) => structuredClone(memos.get(k) ?? null),
				put: async (k: string, v: Record<string, unknown>) => {
					calls.push("memo");
					memos.set(k, structuredClone(v));
				},
				delete: async (k: string) => {
					calls.push("memo delete");
					return memos.delete(k);
				},
				query: async () => ({ items: [...memos].filter(([, v]) => typeof v.retryAt === "number" && (v.retryAt as number) <= Date.now()).map(([id, data]) => ({ id, data: structuredClone(data) })), hasMore: false }),
			},
			aiGlossary: { get: async (id: string) => (id === "index" ? { fetchedAt: Date.now(), format: 2, terms: INDEX } : null), put: async () => {} },
		},
		http: { fetch: async () => new Response("{}", { status: 500 }) },
		content: {
			get: async () => {
				calls.push("get");
				return structuredClone(item);
			},
			getRevision: async (_c: string, _id: string, rev: string) => {
				calls.push(`getRevision ${rev}`);
				return { data: { title: opts.draftTitle ?? "Joy", content: opts.draftBody ?? body } };
			},
			update: async (_c: string, _id: string, patch: Record<string, unknown>) => {
				calls.push("update");
				item = { ...item, data: { ...item.data, ...patch }, version: item.version + 1, updatedAt: tick(), draftRevisionId: "R2" };
				const { version: _v, draftRevisionId: _d, liveRevisionId: _l, ...saved } = structuredClone(item);
				return saved;
			},
			getVersioned: async () => ({ item: structuredClone(item), _rev: `rev-${item.version}` }),
			publish: async (_c: string, _id: string, o: { _rev: string }) => {
				calls.push(`publish ${o._rev}`);
				item = { ...item, draftRevisionId: null, liveRevisionId: item.draftRevisionId, version: item.version + 1, updatedAt: tick() };
				return { item: structuredClone(item), _rev: `rev-${item.version}` };
			},
		},
	};
	if (opts.record !== null) {
		const data = structuredClone(item.data);
		analyzed = hashesFor(ctx, data).then((t) => void Object.assign(record, { hash: t.hash, textHash: t.textHash }, opts.analysis ?? {}));
	}
	return { ctx: ctx as never, calls, logs, memos, item: () => item };
}

/** A recording stand-in for keepDates' database and page purges. */
function keepDatesSpy() {
	const statements: Array<{ sql: string; args: unknown[] }> = [];
	const purges: unknown[] = [];
	const io = linker.keepDatesIo;
	const saved = { database: io.database, purge: io.purge, later: io.later };
	const db = { prepare: (sql: string) => ({ bind: (...args: unknown[]) => ({ run: async () => (statements.push({ sql, args }), { meta: { changes: 1 } }) }) }) };
	io.database = async () => db as unknown as D1Database;
	io.purge = (async (_ctx: unknown, entries: unknown) => void purges.push(entries)) as typeof io.purge;
	io.later = () => undefined;
	return { statements, purges, restore: () => Object.assign(io, saved) };
}

const writes = (site: ReturnType<typeof fakeSite>) => site.calls.filter((c) => c === "update" || c.startsWith("publish"));
const memoWrites = (site: ReturnType<typeof fakeSite>) => site.calls.filter((c) => c.startsWith("memo"));
/** The stored memo without its time. */
const memoOf = (site: ReturnType<typeof fakeSite>) => {
	const memo = site.memos.get("posts:E1");
	if (!memo) return null;
	const { updated: _u, ...rest } = memo;
	return rest;
};
const contentOf = (site: ReturnType<typeof fakeSite>) => (site.ctx as { content: Record<string, (...args: never[]) => Promise<unknown>> }).content;
/** EmDash's hooks after the Pack's own publish, as the site fires them. */
const savedAndPublished = async (site: ReturnType<typeof fakeSite>) => {
	for (const hook of ["content:afterSave", "content:afterPublish"] as const) await (pack.aiPack({}).hooks![hook] as unknown as (event: unknown, ctx: unknown) => Promise<void>)({ content: structuredClone(site.item()), collection: "posts" }, site.ctx);
};

const ON = { ai: true, "ai.entities": true, "ai.glossaryLinks": true };
type Result = { status: string; changes: Array<Record<string, unknown>>; reason?: string; dateKept?: boolean; left?: Array<{ qid: string; why: string }> };
const route = (options: Record<string, unknown>) => routes.aiRoutes(options)["ai/glossary-links"];
const call = (site: ReturnType<typeof fakeSite>, options: Record<string, unknown>, input: Record<string, unknown>) =>
	(route(options).handler as (ctx: unknown) => Promise<{ results: Result[] }>)({ ...(site.ctx as object), input });
const first = async (site: ReturnType<typeof fakeSite>, input: Record<string, unknown> = MOVE, options: Record<string, unknown> = {}) => (await call(site, options, input)).results[0];

/** What's remembered about the entry before the move (its handled terms, the text it saw, a retry that's waiting): a move leaves all of it. */
const REMEMBERED = () => ({ linked: ["Q911595", "Q95"], textHash: "seen", retryAt: Date.now() + 60 * 60_000, tries: 2 });

/** The move of MOVE_BODY, planned (pure). */
const planned = (body: unknown[] = MOVE_BODY(), qids = ["Q95"]) => linker.planEntryMoves({ title: "Joy", content: body }, ["content"], ENTITIES, lookup, CONFIG, qids);

// ── The move ─────────────────────────────────────────────────────

test("a move puts the link at the first mention the rules link now: the possessive goes with it; the text, other links and what's remembered stay; keepDates; no analysis is queued", async () => {
	glossary.resetGlossaryForTests();
	const spy = keepDatesSpy();
	try {
		const body = MOVE_BODY();
		const before = REMEMBERED();
		const site = fakeSite({ body, memo: before, features: ON });
		const hashes = await hashesFor(site.ctx, site.item().data);
		const done = await first(site, MOVE, { glossaryLinks: { keepDates: true } });
		assert.equal(done.status, "linked");
		assert.equal(done.dateKept, true);
		assert.equal(done.left, undefined);
		assert.deepEqual(done.changes, [
			{
				action: "move",
				qid: "Q95",
				entity: "Google",
				slug: "google",
				href: gl("google"),
				anchor: "Google's",
				block: body[0]._key,
				why: "name",
				context: "[[Google's]] new results page launched today.",
				oldAnchor: "Google's",
				oldBlock: body[1]._key,
				oldContext: "I rely on [[Google's]] tools daily, and on Fastmail for mail.",
			},
		]);
		assert.deepEqual(writes(site), ["update", "publish rev-4"], "one publish, through the same path as any link edit");
		const content = site.item().data.content;
		assert.deepEqual(linksOf(content), [
			["Google's", gl("google")],
			["Fastmail", FASTMAIL],
		]);
		assert.deepEqual(texts(content), texts(MOVE_BODY()), "the text is unchanged");
		// keepDates puts the date back on the row the publish left, and clears the entry's pages.
		assert.equal(spy.statements.length, 1);
		assert.deepEqual(spy.statements[0].args, [T_OLD, "E1", site.item().updatedAt, 5, "R2"]);
		assert.equal(spy.purges.length, 1);
		// What's remembered: exactly as it was (linked, the text hash, the waiting retry), and no marker left.
		assert.deepEqual(memoOf(site), { collection: "posts", entryId: "E1", ...before });
		// The text hash is of the title and plain text: the same, so the publish's save hooks queue no analysis (an analysis could link).
		const after = await hashesFor(site.ctx, site.item().data);
		assert.deepEqual([after.hash, after.textHash], [hashes.hash, hashes.textHash]);
		await savedAndPublished(site);
		assert.ok(!site.calls.includes("queue"), "the publish queues no analysis");
	} finally {
		spy.restore();
	}
});

test("a move again, or of a link already at the first mention, writes nothing and says why", async () => {
	glossary.resetGlossaryForTests();
	const site = fakeSite({ features: ON, memo: REMEMBERED() });
	assert.equal((await first(site)).status, "linked");
	const again = await first(site);
	assert.equal(again.status, "unchanged");
	assert.deepEqual(again.left, [{ qid: "Q95", why: "already at the first mention" }]);
	assert.deepEqual(writes(site), ["update", "publish rev-4"]);
	// The normal run finds nothing to do either: the term is linked.
	assert.equal((await linker.linkEntry(site.ctx, {}, "posts", "E1")).status, "unchanged");
});

test("a dry run lists the moves and writes nothing, the part off too", async () => {
	glossary.resetGlossaryForTests();
	const site = fakeSite({ memo: REMEMBERED() });
	const was = structuredClone(site.item());
	const planned = await first(site, { ...MOVE, dryRun: true });
	assert.equal(planned.status, "planned");
	assert.deepEqual(
		planned.changes.map((c) => [c.action, c.qid, c.anchor, c.oldAnchor]),
		[["move", "Q95", "Google's", "Google's"]],
	);
	assert.deepEqual(writes(site), []);
	assert.deepEqual(memoWrites(site), [], "a dry run remembers nothing");
	assert.deepEqual(site.item(), was);
});

test("an entry with nothing remembered still has nothing remembered after a move (a memo without a text hash would make its next analysis link)", async () => {
	glossary.resetGlossaryForTests();
	const site = fakeSite({ features: ON });
	assert.equal((await first(site)).status, "linked");
	assert.deepEqual(writes(site), ["update", "publish rev-4"]);
	assert.equal(site.memos.has("posts:E1"), false);
});

test("a move never adds or switches a link: only an earlier add counts, and a QID that can't move keeps its link where it is", () => {
	// Google moves; StumbleUpon would be switched (its Wikipedia link names it), so it stays; nothing else is linked.
	const body = [
		block(["Google's results launched. I miss ", { t: "StumbleUpon", href: WIKI }, " a lot."]),
		block(["I use ", { t: "Google", href: gl("google") }, " daily. Later ", { t: "StumbleUpon", href: gl("stumbleupon") }, " closed. Read about SEO."]),
	];
	const plan = planned(body, ["Q911595", "Q95"]);
	assert.deepEqual(plan.left, [{ qid: "Q911595", why: "the rules would switch another link" }]);
	assert.deepEqual(
		plan.moves.map((m) => [m.qid, m.anchor]),
		[["Q95", "Google's"]],
	);
	assert.deepEqual(linksOf(plan.patch.content), [
		["Google's", gl("google")],
		["StumbleUpon", WIKI],
		["StumbleUpon", gl("stumbleupon")],
	]);
	assert.deepEqual(texts(plan.patch.content), texts(body));
	assert.deepEqual(plan.places, [{ slug: "google", field: "content", index: 0, part: 0, start: 0, end: 8 }]);

	// A listed term that isn't linked isn't added, and an unlisted one with a mention isn't either.
	const none = planned([block(["Google is big. I miss StumbleUpon a lot."]), block(["Later ", { t: "StumbleUpon", href: gl("stumbleupon") }, " closed."])], ["Q95", "Q911595"]);
	assert.deepEqual(none.left, [{ qid: "Q95", why: "not linked" }]);
	assert.deepEqual(linksOf(none.patch.content), [["StumbleUpon", gl("stumbleupon")]]);
	assert.match(none.moves[0].context, /I miss \[\[StumbleUpon\]\] a lot/);
	const unlisted = planned([block(["Google is big. I miss StumbleUpon a lot."]), block(["Later ", { t: "StumbleUpon", href: gl("stumbleupon") }, " closed."])], ["Q911595"]);
	assert.deepEqual(linksOf(unlisted.patch.content), [["StumbleUpon", gl("stumbleupon")]], "Google isn't linked");

	// Only earlier: the rules' first mention is later (the linked one is inside quotation marks), or the rules link nothing (an affiliate link names it).
	const later = planned([block(["The post “Why ", { t: "Google", href: gl("google") }, " wins” is old."]), block(["Today Google is big."])]);
	assert.deepEqual([later.moves, later.patch, later.left], [[], {}, [{ qid: "Q95", why: "the first mention the rules link isn't earlier" }]]);
	const affiliate = planned([block([{ t: "Google", href: "https://amzn.to/abc" }, " deals. I use ", { t: "Google", href: gl("google") }, " daily."])]);
	assert.deepEqual([affiliate.moves, affiliate.left], [[], [{ qid: "Q95", why: "the rules link no other mention" }]]);
});

test("a hand-placed second link, a missing link, a link outside a paragraph or list item, or a QID the entry doesn't have leaves the QID alone", () => {
	const cases: Array<[unknown[], string[], Array<{ qid: string; why: string }>]> = [
		[[block(["Google is big. I use ", { t: "Google", href: gl("google") }, " daily."]), block(["And ", { t: "Google", href: gl("google") }, " again."])], ["Q95"], [{ qid: "Q95", why: "linked more than once" }]],
		[[block(["Google is big. I use Google daily."])], ["Q95"], [{ qid: "Q95", why: "not linked" }]],
		[[block(["Google is big. I use Google daily."]), block([{ t: "Google", href: gl("google") }, " news"], { style: "h2" })], ["Q95"], [{ qid: "Q95", why: "not linked in a paragraph or list item" }]],
		[[block(["Google is big. I use Google daily."]), { _type: "callout", _key: "c1", content: [block(["Ask ", { t: "Google", href: gl("google") }, "."])] }], ["Q95"], [{ qid: "Q95", why: "not linked in a paragraph or list item" }]],
		[[block(["Google is big. I use ", { t: "Google", href: gl("google") }, " daily."]), { _type: "callout", _key: "c1", content: [block(["Ask ", { t: "Google", href: gl("google") }, "."])] }], ["Q95"], [{ qid: "Q95", why: "linked more than once" }]],
		[[block(["I use ", { t: "Google", href: gl("google") }, " daily."])], ["Q2"], [{ qid: "Q2", why: "not one of the entry's entities" }]],
	];
	for (const [body, qids, left] of cases) {
		const plan = planned(body, qids);
		assert.deepEqual([plan.moves, plan.patch, plan.left], [[], {}, left], left[0].why);
	}
	// An entity without a glossary.io term.
	const zed = linker.planEntryMoves({ content: MOVE_BODY() }, ["content"], [...ENTITIES, ent("Q404", "Zed")], lookup, CONFIG, ["Q404", "Q404"]);
	assert.deepEqual(zed.left, [{ qid: "Q404", why: "no glossary.io term" }], "listed twice: once");
	// A link in pieces is one link, and it moves as one.
	const pieces = [block(["Google's new results page launched today."]), block(["I rely on ", { t: "Goo", href: gl("google") }, { t: "gle's", href: gl("google") }, " tools daily."])];
	const moved = planned(pieces);
	assert.deepEqual(linksOf(moved.patch.content), [["Google's", gl("google")]]);
	assert.equal(moved.moves[0].oldAnchor, "Google's");
});

test("a move through linkEntry: nothing is linked, switched or remembered, and the possessives of other links are left alone", async () => {
	glossary.resetGlossaryForTests();
	// A mention a normal run would link (StumbleUpon), and another glossary.io link with a possessive outside it.
	const body = [
		block(["Google's new results page launched today. I miss StumbleUpon."]),
		block(["I rely on ", { t: "Google's", href: gl("google") }, " tools and ", { t: "SEO", href: gl("seo") }, "’s basics."]),
	];
	const before = { linked: ["Q95"], textHash: "seen" };
	const site = fakeSite({ body, memo: before });
	const out = await linker.linkEntry(site.ctx, {}, "posts", "E1", { move: ["Q95"], textHash: "other", exclude: ["Q911595"] });
	assert.equal(out.status, "linked");
	assert.deepEqual(
		out.changes.map((c) => (c as { action: string }).action),
		["move"],
	);
	assert.deepEqual(linksOf(site.item().data.content), [
		["Google's", gl("google")],
		["SEO", gl("seo")],
	]);
	assert.deepEqual(memoOf(site), { collection: "posts", entryId: "E1", ...before }, "exclude and textHash are ignored");
	assert.deepEqual(linker.changeCounts(out.changes), { links: 1 });
	await assert.rejects(linker.linkEntry(site.ctx, {}, "posts", "E1", { move: ["Q95"], only: "possessive" }), /not both/);
});

// ── The check before writing ─────────────────────────────────────

test("onlyMoved: the moved links exactly where the move put them, and nothing else different", () => {
	const body = MOVE_BODY();
	const plan = planned(body);
	const live = { title: "Joy", content: body };
	const draft = { ...live, ...plan.patch };
	const fields = ["content"];
	assert.equal(linker.onlyMoved(live, draft, fields, plan.places), null);
	const edit = (change: (copy: TestBlock[]) => void) => {
		const copy = structuredClone(plan.patch.content) as TestBlock[];
		change(copy);
		return { ...live, content: copy };
	};
	const cases: Array<[Record<string, unknown>, string]> = [
		[live, "where google is linked"],
		[edit((c) => void (c[0].children[1].text = " new results page launched today!")), "the text or its formatting"],
		[edit((c) => void c[1].children[0].marks.push("strong")), "the text or its formatting"],
		[edit((c) => void ((c[1] as Record<string, unknown>).style = "blockquote")), "the text or its formatting"],
		[edit((c) => void c.push({ _type: "image", _key: "img1" } as never)), "the text or its formatting"],
		[edit((c) => void (c[1].markDefs.find((d) => d.href === FASTMAIL)!.href = "https://example.net/")), "another link"],
		[edit((c) => void (c[1].markDefs.find((d) => d.href === FASTMAIL)!.href = gl("apple"))), "another link"],
		[edit((c) => void (c[0].markDefs[0].href = "https://www.google.com/")), "another link"],
		// The same blocks (their keys too), with a link at the new place and the old one; or only the name linked at the new place.
		[{ ...live, content: [{ ...block([{ t: "Google's", href: gl("google") }, " new results page launched today."]), _key: body[0]._key }, body[1]] }, "how often google is linked"],
		[{ ...live, content: [{ ...block([{ t: "Google", href: gl("google") }, "'s new results page launched today."]), _key: body[0]._key }, (plan.patch.content as unknown[])[1]] }, "where google is linked"],
	];
	for (const [after, why] of cases) assert.equal(linker.onlyMoved(live, after, fields, plan.places), why, why);
	// Empty marks are no difference (the rules split a span with no marks into pieces with `marks: []`).
	const unmarked = structuredClone(body) as Array<{ children: Array<Record<string, unknown>> }>;
	for (const c of unmarked[0].children) delete c.marks;
	assert.equal(linker.onlyMoved({ content: unmarked }, draft, fields, plan.places), null);
});

test("a move that would change more than where its links are writes nothing: an error, the memo as it was, no retry", async () => {
	glossary.resetGlossaryForTests();
	const saved = linker.movesIo.plan;
	try {
		// A planner that also changed the text (or added a link): what it would write is checked first.
		for (const change of [
			(c: TestBlock[]) => void (c[0].children[c[0].children.length - 1].text += " Really."),
			(c: TestBlock[]) => {
				c[1].children[0].marks.push("mX");
				c[1].markDefs.push({ _type: "link", _key: "mX", href: gl("apple") });
			},
		]) {
			linker.movesIo.plan = (...args) => {
				const plan = saved(...args);
				change(plan.patch.content as TestBlock[]);
				return plan;
			};
			for (const dryRun of [true, false]) {
				const before = REMEMBERED();
				const site = fakeSite({ features: ON, memo: before });
				const out = await first(site, { ...MOVE, dryRun });
				assert.equal(out.status, "error");
				assert.match(out.reason!, /change more than where its links are/);
				assert.deepEqual(writes(site), []);
				assert.deepEqual(memoWrites(site), [], "the memo isn't written, and no retry is scheduled");
				assert.deepEqual(memoOf(site), { collection: "posts", entryId: "E1", ...before });
				assert.ok(site.calls.some((c) => c.startsWith("log.error glossary.io links: a move would change more")));
			}
		}
	} finally {
		linker.movesIo.plan = saved;
	}
});

// ── Waiting, and an unfinished move ──────────────────────────────

test("a move waits like any run (someone's draft, a recent save) and schedules no retry; it skips what a normal run skips", async () => {
	for (const [more, status] of [
		[{ draft: "R9" }, "draft"],
		[{ updatedAt: new Date(Date.now() - 30_000).toISOString() }, "busy"],
	] as const) {
		glossary.resetGlossaryForTests();
		const before = REMEMBERED();
		const site = fakeSite({ features: ON, memo: before, ...more });
		assert.equal((await first(site)).status, status);
		assert.deepEqual(writes(site), [], status);
		assert.deepEqual(memoWrites(site), [], `${status}: nothing remembered, so nothing is retried`);
		assert.deepEqual(memoOf(site), { collection: "posts", entryId: "E1", ...before });
	}
	glossary.resetGlossaryForTests();
	assert.deepEqual(await first(fakeSite({ features: ON, record: null })).then((r) => [r.status, r.reason]), ["skipped", "not analyzed"]);
	assert.deepEqual(await first(fakeSite({ features: ON }), MOVE, { glossaryLinks: { skip: ["joy"] } }).then((r) => [r.status, r.reason]), ["skipped", "on the skip list"]);
	// Its text changed since its analysis, and no analysis is queued: its publish would queue one, and that analysis links.
	const stale = fakeSite({ features: ON, analysis: { hash: "h", textHash: "t" } });
	assert.deepEqual(await first(stale).then((r) => [r.status, r.reason]), ["skipped", "text changed since its analysis"]);
	assert.deepEqual(writes(stale), []);
	// An error writes no retry either (a normal run's does).
	const failing = fakeSite({ features: ON, memo: REMEMBERED() });
	contentOf(failing).get = async () => {
		throw new Error("database is down");
	};
	assert.equal((await first(failing)).status, "error");
	assert.deepEqual(memoWrites(failing), []);
});

test("an unfinished move is finished by the next move (by its draft id, or by its links exactly where it put them); an editor's draft never", async () => {
	// The publish throws: the marker stays, with the draft's id, and the next move publishes that draft.
	glossary.resetGlossaryForTests();
	const before = REMEMBERED();
	const site = fakeSite({ features: ON, memo: before });
	const publish = contentOf(site).publish;
	contentOf(site).publish = async () => {
		throw new Error("database is down");
	};
	assert.equal((await first(site)).status, "error");
	assert.deepEqual(writes(site), ["update"]);
	const left = memoOf(site)!;
	assert.deepEqual([left.pending, left.draft, left.retryAt, left.tries, left.linked, left.textHash], [3, "R2", before.retryAt, 2, before.linked, "seen"], "the marker, and nothing else changed");
	assert.deepEqual(left.pendingMove, [{ slug: "google", field: "content", index: 0, part: 0, start: 0, end: 8 }]);
	assert.equal(left.pendingQids, undefined, "nothing to add to what's remembered as linked");
	contentOf(site).publish = publish;
	const next = await first(site);
	assert.deepEqual([next.status, next.reason], ["linked", "published the draft an earlier run saved"]);
	assert.deepEqual(writes(site), ["update", "publish rev-4"]);
	assert.deepEqual(memoOf(site), { collection: "posts", entryId: "E1", ...before });
	assert.deepEqual(linksOf(site.item().data.content).map(([t]) => t), ["Google's", "Fastmail"]);

	// The Worker died before the draft's id was saved: the draft is recognized by where its links are.
	const body = MOVE_BODY();
	const plan = planned(body);
	const made = plan.patch.content as TestBlock[];
	const marker = { ...REMEMBERED(), pending: 3, pendingMove: plan.places };
	glossary.resetGlossaryForTests();
	const own = fakeSite({ body, features: ON, draft: "R7", version: 4, memo: marker, draftBody: made });
	const finished = await first(own);
	assert.deepEqual([finished.status, finished.reason], ["linked", "published the draft an earlier run saved"]);
	assert.deepEqual(writes(own), ["publish rev-4"]);
	assert.equal(memoOf(own)!.pendingMove, undefined);

	// An editor's draft with the live text and the same glossary links (a copy of the live entry): the check for a link edit's
	// draft (text, and the edit's terms linked) would take it for the move's. It's never published.
	assert.equal(links.bodyText(body), links.bodyText(made));
	assert.ok(links.glossarySlugsIn(body).has("google"));
	const edit = (change: (copy: TestBlock[]) => void) => {
		const copy = structuredClone(made);
		change(copy);
		return copy as unknown[];
	};
	for (const [draftBody, more, why] of [
		[body, {}, "a copy of the live entry"],
		[edit((c) => void c[0].children[0].marks.push("em")), {}, "the move, and formatting changed"],
		[edit((c) => void (c[1].markDefs.find((d) => d.href === FASTMAIL)!.href = "https://example.net/")), {}, "the move, and another link changed"],
		[edit((c) => void c.push({ _type: "image", _key: "img1" } as never)), {}, "the move, and an image added"],
		[made, { draftTitle: "Joy, retitled" }, "the move, and another field changed"],
		[[block([{ t: "Google's", href: gl("google") }, " new results page launched today."]), body[1]], {}, "the link at the new place and the old one"],
	] as Array<[unknown[], SiteOptions, string]>) {
		glossary.resetGlossaryForTests();
		const theirs = fakeSite({ body, features: ON, draft: "R7", version: 4, memo: { ...REMEMBERED(), pending: 3, pendingMove: plan.places }, draftBody, ...more });
		const out = await first(theirs);
		assert.equal(out.status, "draft", why);
		assert.deepEqual(writes(theirs), [], `${why}: nothing published`);
		const memo = memoOf(theirs)!;
		assert.equal(memo.pending, undefined, `${why}: the stale marker is dropped`);
		assert.equal(memo.pendingMove, undefined, why);
		assert.deepEqual([memo.linked, memo.textHash, memo.tries], [["Q911595", "Q95"], "seen", 2], `${why}: what's remembered stays`);
	}
	// Another version than the marker's next one: never.
	glossary.resetGlossaryForTests();
	const newer = fakeSite({ body, features: ON, draft: "R7", version: 6, memo: marker, draftBody: made });
	assert.equal((await first(newer)).status, "draft");
	assert.deepEqual(writes(newer), []);
});

test("a move's unfinished draft: a normal run finishes it too; a possessives-only run leaves it; a move leaves other runs' unfinished edits", async () => {
	const body = MOVE_BODY();
	const plan = planned(body);
	const made = plan.patch.content as unknown[];
	const marker = { linked: ["Q95"], textHash: "seen", pending: 3, pendingMove: plan.places };
	// A normal run publishes the Pack's own draft, whatever kind of edit it is.
	glossary.resetGlossaryForTests();
	const normal = fakeSite({ body, draft: "R7", version: 4, memo: marker, draftBody: made });
	const out = await linker.linkEntry(normal.ctx, {}, "posts", "E1");
	assert.deepEqual([out.status, out.reason], ["linked", "published the draft an earlier run saved"]);
	assert.deepEqual(memoOf(normal)!.linked, ["Q95"]);
	assert.equal(memoOf(normal)!.pendingMove, undefined);

	// A possessives-only run leaves it exactly as it is.
	glossary.resetGlossaryForTests();
	const only = fakeSite({ body, features: ON, draft: "R7", version: 4, memo: marker, draftBody: made });
	const kept = structuredClone(only.memos.get("posts:E1"));
	const possessives = await first(only, { keys: ["posts:E1"], only: "possessive" });
	assert.deepEqual([possessives.status, possessives.reason], ["draft", "a move of links is unfinished; it's left for a move"]);
	assert.deepEqual(writes(only), []);
	assert.deepEqual(only.memos.get("posts:E1"), kept);

	// A move leaves a link edit's, a possessive fix's or a removal's unfinished edit exactly as it is (publishing a link edit's draft links).
	for (const [other, reason] of [
		[{ pendingQids: ["Q911595"], pendingSlugs: ["stumbleupon"] }, "an edit with new links is unfinished; it's left for a normal run"],
		[{ pendingQids: [], pendingSlugs: [], pendingPossessive: 1 }, "an edit of possessives is unfinished; it's left for a normal or possessives-only run"],
		[{ pendingUnlink: ["oldterm"], unlink: [{ slug: "oldterm", qid: "Q1" }] }, "a removal of links is unfinished; it's left for the removal's own run"],
	] as const) {
		glossary.resetGlossaryForTests();
		const site = fakeSite({ features: ON, draft: "R7", version: 4, memo: { linked: ["Q95"], textHash: "seen", pending: 3, draft: "R7", ...other } });
		const was = structuredClone(site.memos.get("posts:E1"));
		for (const input of [{ ...MOVE, dryRun: true }, MOVE]) {
			const r = await first(site, input);
			assert.deepEqual([r.status, r.reason, r.changes], ["draft", reason, []]);
		}
		assert.deepEqual(writes(site), []);
		assert.deepEqual(memoWrites(site), []);
		assert.deepEqual(site.memos.get("posts:E1"), was);
	}
});

// ── The route ────────────────────────────────────────────────────

test("ai/glossary-links rejects a move that isn't only a move of listed QIDs in listed entries", async () => {
	const site = fakeSite({ features: ON });
	const bad: Array<[Record<string, unknown>, RegExp]> = [
		[{ move: { "posts:E1": ["Q95"] } }, /move needs keys/],
		[{ keys: ["posts:E1", "posts:E2"], move: { "posts:E1": ["Q95"] } }, /move needs keys/],
		[{ keys: ["posts:E1"], move: { "posts:E1": ["Q95"], "posts:E2": ["Q95"] } }, /move needs keys/],
		[{ ...MOVE, only: "possessive" }, /can't be combined/],
		[{ ...MOVE, exclude: { "posts:E1": ["Q2"] } }, /can't be combined/],
		[{ ...MOVE, gone: "status" }, /can't be combined/],
		[{ keys: ["posts:E1"], move: { "posts:E1": [] } }, /./],
		[{ keys: ["posts:E1"], move: { "posts:E1": ["Q0"] } }, /./],
		[{ keys: ["posts:E1"], move: { "posts:E1": ["q95"] } }, /./],
		[{ keys: ["posts:E1"], move: { "posts:E1": ["Q95 "] } }, /./],
		[{ keys: ["posts:E1"], move: { "posts:E1": ["Q1234567890123"] } }, /./],
		[{ keys: ["posts:E1"], move: { "posts:E1": Array.from({ length: 101 }, (_, i) => `Q${i + 1}`) } }, /./],
		[{ keys: ["posts:E1"], move: ["Q95"] }, /./],
	];
	for (const [input, error] of bad) await assert.rejects(call(site, {}, input), error, JSON.stringify(input).slice(0, 80));
	assert.deepEqual(writes(site), []);
	assert.deepEqual(memoWrites(site), []);
	// The part has to be on for a real run (a dry run works with it off).
	await assert.rejects(call(fakeSite(), {}, MOVE), /Turn on glossary\.io links first/);
	glossary.resetGlossaryForTests();
	assert.equal((await first(fakeSite(), { ...MOVE, dryRun: true })).status, "planned");
});
