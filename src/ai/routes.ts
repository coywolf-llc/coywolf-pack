/**
 * AI Enrichment admin routes (/_emdash/api/plugins/coywolf-pack/ai/*).
 * Everything that costs a model call is gated by its feature switch.
 */
import type { PluginContext } from "emdash";
import { PluginRouteError, definePluginRoute } from "emdash";
import { z } from "zod";

import { ctxFeatures, isOn, requireFeature } from "../core/features.js";
import { parseInput } from "../shared.js";
import { type QueueJob, cleanText, DESCRIPTION_MAX, ALT_MAX, CAPTION_MAX, queueId } from "./logic.js";
import { type ModelOption, PROVIDERS, chat, listModels } from "./providers.js";
import { MAX_BODY_BYTES, editorEnrich } from "./editor-enrich.js";
import {
	type AiOptions,
	type BulkState,
	type DraftRecord,
	type EntryRecord,
	type MediaRecord,
	type TextHashFillState,
	type UsageRow,
	SETTINGS_SCHEMA,
	TEXT_HASHES_KEY,
	bulkKey,
	callsToday,
	col,
	enqueue,
	entryKey,
	lockHeld,
	logUsage,
	optionalCol,
	providerConfig,
	publicSettings,
	queueCounts,
	readSettings,
	takeCall,
	withLock,
} from "./store.js";
import { applyDescription, applyImageText, entryText, fillTextHashes, targetCollections, textHashBeforeEdit, tick } from "./worker.js";
import { type LinkOutcome, linkEntry, linkMemos, withRetry } from "./glossary-linker.js";
import { decideGone, goneSummary, readGoneState, removeGoneOn } from "./glossary-gone.js";
import { readOnlyRoute } from "../core/routes.js";

const asCtx = (ctx: unknown) => ctx as PluginContext;
/** Model lists per provider, per isolate (keyed to the saved key so a new key refetches). */
const modelCache = new Map<string, { key: string; at: number; models: ModelOption[] }>();

const settingsInput = z.object({
	aiProvider: z.enum(["workers-ai", "anthropic", "openai", "gemini"]).optional(),
	aiModel: z.string().max(200).optional(),
	aiVisionModel: z.string().max(200).optional(),
	/** A new key; omit to keep the saved one. */
	aiApiKey: z.string().max(500).optional(),
	clearApiKey: z.boolean().optional(),
	aiMaxCallsPerDay: z.number().int().min(1).max(100000).optional(),
	aiJobsPerTick: z.number().int().min(1).max(20).optional(),
	aiCollections: z.string().max(2000).optional(),
	aiDebounceMinutes: z.number().int().min(0).max(120).optional(),
	aiDescriptionsMode: z.enum(["suggest", "apply"]).optional(),
	aiImageMode: z.enum(["apply", "suggest"]).optional(),
	aiImageCaption: z.boolean().optional(),
	aiImageOverwrite: z.boolean().optional(),
	aiImageInstructions: z.string().max(4000).optional(),
});

const glossaryLinksInput = z.object({
	dryRun: z.boolean().optional(),
	keys: z.array(z.string().min(3).max(300)).min(1).max(25).optional(),
	cursor: z.string().max(2000).optional(),
	limit: z.number().int().min(1).max(25).optional(),
	exclude: z.record(z.string().max(300), z.array(z.string().regex(/^Q[1-9][0-9]{0,11}$/)).max(100)).optional(),
	/** "possessive": only move possessives inside the entries' glossary.io links (no links made or switched, nothing remembered, no retry). */
	only: z.enum(["possessive"]).optional(),
	/** Per entry key, the QIDs whose one glossary.io link moves to an earlier first mention (since 0.57.0): only with `keys`, one list for each. */
	move: z.record(z.string().max(300), z.array(z.string().regex(/^Q[1-9][0-9]{0,11}$/)).min(1).max(100)).optional(),
	/** Remove links to deleted terms: its status, or a person's decision on the slugs the page showed (src/ai/glossary-gone.ts decideGone). */
	gone: z.enum(["status", "approve", "dismiss"]).optional(),
	slugs: z.array(z.string().regex(/^[a-z0-9][a-z0-9-]{0,99}$/)).min(1).max(5000).optional(),
});

const textHashesInput = z.object({
	dryRun: z.boolean().optional(),
	keys: z.array(z.string().min(3).max(300)).min(1).max(50).optional(),
	cursor: z.string().max(2000).optional(),
	limit: z.number().int().min(1).max(50).optional(),
});

const entryRef = z.object({ collection: z.string().min(1).max(200), id: z.string().min(1).max(200) });
const listInput = z.object({ cursor: z.string().max(2000).optional(), filter: z.string().max(40).optional() });

async function featureForBulk(ctx: PluginContext, kind: BulkState["kind"]) {
	const features = await ctxFeatures(ctx);
	const on = kind === "media" ? isOn(features, "ai.imageText") : isOn(features, "ai.entities") || isOn(features, "ai.descriptions");
	if (!on) throw PluginRouteError.notFound("Turn on the matching AI feature first (Coywolf Pack → Features, or the AI Enrichment page).");
}

export function aiRoutes(options: AiOptions) {
	return {
		"ai/status": {
			permission: "plugins:manage" as const,
			handler: async (raw: unknown) => {
				const ctx = asCtx(raw);
				const settings = await readSettings(ctx, options);
				const features = await ctxFeatures(ctx);
				const [entriesBulk, mediaBulk, textHashes] = await Promise.all([ctx.kv.get<BulkState>(bulkKey("entries")), ctx.kv.get<BulkState>(bulkKey("media")), ctx.kv.get<TextHashFillState>(TEXT_HASHES_KEY)]);
				return {
					settings: publicSettings(settings),
					providers: PROVIDERS,
					features: {
						ai: isOn(features, "ai"),
						entities: isOn(features, "ai.entities"),
						descriptions: isOn(features, "ai.descriptions"),
						imageText: isOn(features, "ai.imageText"),
						entitiesStandalone: isOn(features, "ai.entitiesStandalone"),
						glossaryLinks: isOn(features, "ai.glossaryLinks"),
						glossaryLinksRemoveGone: isOn(features, "ai.glossaryLinksRemoveGone"),
					},
					/** Remove links to deleted glossary.io terms: what's being checked, and any hold (while the part is on). */
					glossaryGone: removeGoneOn(features) ? goneSummary(await readGoneState(ctx)) : null,
					queue: await queueCounts(ctx),
					bulk: { entries: entriesBulk, media: mediaBulk },
					/** The scheduled run's pass that gives analyses made before 0.51.0 their text hash (null until it starts). */
					textHashes,
					callsToday: await callsToday(ctx),
					running: await lockHeld(ctx),
					collections: await targetCollections(ctx, settings).catch(() => []),
				};
			},
		},

		"ai/settings": definePluginRoute({
			permission: "plugins:manage",
			methods: ["POST"],
			request: { body: "json" },
			handler: async (ctx) => {
				const input = parseInput(settingsInput, ctx.input);
				const { aiApiKey, clearApiKey, ...rest } = input;
				for (const [key, value] of Object.entries(rest)) {
					if (value !== undefined && key in SETTINGS_SCHEMA) await ctx.settings.set(key, typeof value === "string" ? value.trim() : value);
				}
				if (clearApiKey) await ctx.settings.delete("aiApiKey");
				else if (aiApiKey?.trim()) await ctx.settings.set("aiApiKey", aiApiKey.trim());
				ctx.log.info("AI settings saved", { keys: Object.keys(rest), apiKeyChanged: Boolean(clearApiKey || aiApiKey) });
				return { settings: publicSettings(await readSettings(ctx, options)) };
			},
		}),

		/** Models the saved key (or Workers AI) can use, for the settings page's pickers. No model call. */
		"ai/models": {
			permission: "plugins:manage" as const,
			handler: async (raw: unknown) => {
				const ctx = asCtx(raw);
				const s = await readSettings(ctx, options);
				if (s.provider !== "workers-ai" && !s.apiKey) return { provider: s.provider, models: [] as ModelOption[] };
				const cached = modelCache.get(s.provider);
				if (cached && cached.key === s.apiKey && Date.now() - cached.at < 10 * 60_000) return { provider: s.provider, models: cached.models };
				try {
					const cfg = await providerConfig(ctx, options, s, false);
					const models = await listModels(cfg);
					modelCache.set(s.provider, { key: s.apiKey, at: Date.now(), models });
					return { provider: s.provider, models };
				} catch (error) {
					return { provider: s.provider, models: [] as ModelOption[], error: String((error as Error).message ?? error).slice(0, 200) };
				}
			},
		},

		/** One tiny real call with the saved settings. Counts toward the daily limit. */
		"ai/test": readOnlyRoute(definePluginRoute({
			permission: "plugins:manage",
			methods: ["POST"],
			request: { body: "json" },
			handler: async (raw) => {
				const ctx = asCtx(raw);
				await requireFeature(ctx, "ai");
				const s = await readSettings(ctx, options);
				if (!(await takeCall(ctx, s.maxCallsPerDay))) return { ok: false, error: "Today's call limit is reached." };
				const cfg = await providerConfig(ctx, options, s, false);
				const started = Date.now();
				try {
					const result = await chat(cfg, { system: "Reply with exactly: OK", user: "ping", maxTokens: 20 });
					await logUsage(ctx, { feature: "test", provider: s.provider, model: cfg.model, inputTokens: result.inputTokens, outputTokens: result.outputTokens, ok: true });
					return { ok: result.text.trim().length > 0, reply: cleanText(result.text, 100), provider: s.provider, model: cfg.model, ms: Date.now() - started };
				} catch (error) {
					const message = String((error as Error).message ?? error).slice(0, 300);
					await logUsage(ctx, { feature: "test", provider: s.provider, model: cfg.model, inputTokens: 0, outputTokens: 0, ok: false, error: message });
					return { ok: false, error: message, provider: s.provider, model: cfg.model };
				}
			},
		})),

		/** Start a bulk run. The cron tick turns it into queue jobs a page at a time. */
		"ai/bulk": definePluginRoute({
			permission: "plugins:manage",
			methods: ["POST"],
			request: { body: "json" },
			handler: async (raw) => {
				const ctx = asCtx(raw);
				const { kind, force } = parseInput(z.object({ kind: z.enum(["entries", "media"]), force: z.boolean().optional() }), (raw as { input: unknown }).input);
				await featureForBulk(ctx, kind);
				const s = await readSettings(ctx, options);
				const state: BulkState = {
					kind,
					force: force ?? false,
					collections: kind === "entries" ? await targetCollections(ctx, s) : [],
					queued: 0,
					skipped: 0,
					started: new Date().toISOString(),
				};
				await ctx.kv.set(bulkKey(kind), state);
				return { bulk: state };
			},
		}),

		/** Stop a bulk run and drop its queued jobs. */
		"ai/bulk/cancel": definePluginRoute({
			permission: "plugins:manage",
			methods: ["POST"],
			request: { body: "json" },
			handler: async (raw) => {
				const ctx = asCtx(raw);
				const { kind } = parseInput(z.object({ kind: z.enum(["entries", "media"]) }), (raw as { input: unknown }).input);
				await ctx.kv.delete(bulkKey(kind));
				const queue = col<QueueJob>(ctx, "aiQueue");
				let removed = 0;
				for (let i = 0; i < 20; i++) {
					const page = await queue.query({ where: { kind: kind === "media" ? "media" : "entry" }, limit: 100 });
					if (!page.items.length) break;
					removed += await queue.deleteMany(page.items.map((j) => j.id));
				}
				return { removed };
			},
		}),

		/** Process one queued item now (for trying settings without waiting for the schedule). */
		"ai/run": definePluginRoute({
			permission: "plugins:manage",
			methods: ["POST"],
			request: { body: "json" },
			handler: async (raw) => {
				const ctx = asCtx(raw);
				await requireFeature(ctx, "ai");
				return tick(ctx, options, { maxJobs: 1, budgetMs: 20_000 });
			},
		}),

		"ai/entries": readOnlyRoute(definePluginRoute({
			permission: "plugins:manage",
			methods: ["POST"],
			request: { body: "json" },
			handler: async (raw) => {
				const ctx = asCtx(raw);
				const { cursor, filter } = parseInput(listInput, (raw as { input: unknown }).input);
				const where: Record<string, string> | undefined = filter === "suggested" ? { descriptionStatus: "suggested" } : filter === "error" ? { status: "error" } : undefined;
				const page = await col<EntryRecord>(ctx, "aiEntries").query({ where, orderBy: { updated: "desc" }, limit: 50, cursor });
				return { items: page.items.map((i) => i.data), cursor: page.cursor, hasMore: page.hasMore };
			},
		})),

		/** One entry's analysis, for the entry editor's AI suggestions panel. */
		"ai/entry": readOnlyRoute(definePluginRoute({
			permission: "plugins:manage",
			methods: ["POST"],
			request: { body: "json" },
			handler: async (raw) => {
				const ctx = asCtx(raw);
				await requireFeature(ctx, "ai");
				const { collection, id } = parseInput(entryRef, (raw as { input: unknown }).input);
				const [record, staged, features, settings] = await Promise.all([
					col<EntryRecord>(ctx, "aiEntries").get(entryKey(collection, id)),
					Promise.resolve(optionalCol<DraftRecord>(ctx, "aiDrafts")?.get(entryKey(collection, id)) ?? null).catch(() => null),
					ctxFeatures(ctx),
					readSettings(ctx, options).then(async (s) => ({ provider: s.provider, collections: await targetCollections(ctx, s) })).catch(() => null),
				]);
				const covered = !settings || settings.collections.includes(collection);
				const links = isOn(features, "ai.entities") && isOn(features, "ai.glossaryLinks");
				const images = isOn(features, "ai.imageText");
				return {
					record: record ?? null,
					/** AI Enrich's analysis of the entry's unpublished text, waiting for its publish (null when there's none, or it stopped early). */
					staged: staged && !staged.partial ? { entities: staged.entities, description: staged.description, updated: staged.updated } : null,
					covered,
					features: { entities: isOn(features, "ai.entities"), descriptions: isOn(features, "ai.descriptions") },
					/**
					 * The panel's AI Enrich button (since 0.52.0): shown only when a click could do something (`available`: the
					 * collection is covered and glossary.io links or Image text is on), with what it adds and where the entry's
					 * text and images go (the provider's name). A missing API key still shows it: a click says so.
					 */
					enrich: {
						available: Boolean(settings) && covered && (links || images),
						links,
						images,
						describe: links && isOn(features, "ai.descriptions"),
						provider: PROVIDERS.find((p) => p.id === settings?.provider)?.label ?? "the AI provider",
					},
				};
			},
		})),

		/**
		 * AI Enrich, the button in the entry editor's AI suggestions panel (src/ai/editor-enrich.ts, src/admin/enrich.tsx):
		 * `{ collection, entryId, draft: { revision, fields, fieldDefinitions }, round }`, the editor's draft as EmDash's
		 * editorDraft.get() reads it. Answers `{ toast, patch?, review?, revision, more?, running?, progress? }`; never
		 * fails, and never writes to the entry (the panel applies the patch after a review). Not a settings change
		 * (NO_SETTINGS_CHANGE in src/pageCache/lib.ts). EmDash reads at most 1 MiB of a declared JSON body unless
		 * the route says more: this one takes MAX_BODY_BYTES (2 MiB), and refuses more itself too.
		 */
		"ai/editor-enrich": definePluginRoute({
			permission: "plugins:manage",
			methods: ["POST"],
			request: { body: "json", maxBytes: MAX_BODY_BYTES },
			handler: async (raw) => editorEnrich(asCtx(raw), options, (raw as { input: unknown }).input),
		}),

		"ai/entry/reanalyze": definePluginRoute({
			permission: "plugins:manage",
			methods: ["POST"],
			request: { body: "json" },
			handler: async (raw) => {
				const ctx = asCtx(raw);
				const features = await ctxFeatures(ctx);
				if (!isOn(features, "ai.entities") && !isOn(features, "ai.descriptions")) throw PluginRouteError.notFound("Turn on AI entities or descriptions first.");
				const { collection, id } = parseInput(entryRef, (raw as { input: unknown }).input);
				await enqueue(ctx, { kind: "entry", collection, entryId: id, due: Date.now(), force: true });
				return { queued: true };
			},
		}),

		/**
		 * glossary.io links for entries analyzed before the part was on (or to redo
		 * a batch): the same code the analysis runs. `keys` ("posts:<id>") or pages
		 * of analyzed entries (`cursor`); `dryRun` plans without writing (allowed
		 * with the part off); `exclude` lists QIDs never to link, per entry key.
		 * `only: "possessive"` fixes the possessives after existing glossary.io
		 * links and nothing else (no links made or switched; `exclude` is ignored).
		 * `move` (since 0.57.0, with `keys` only, not with `only`, `exclude` or
		 * `gone`) moves each listed term's one link to an earlier first mention,
		 * and nothing else.
		 * `gone` is Remove links to deleted terms instead: "status", or "approve" /
		 * "dismiss" with the `slugs` the AI Enrichment page showed.
		 */
		"ai/glossary-links": definePluginRoute({
			permission: "plugins:manage",
			methods: ["POST"],
			request: { body: "json" },
			handler: async (raw) => {
				const ctx = asCtx(raw);
				const input = parseInput(glossaryLinksInput, (raw as { input: unknown }).input);
				if (input.move) {
					if (input.only || input.exclude || input.gone) throw PluginRouteError.badRequest("move can't be combined with only, exclude or gone.");
					const move = input.move;
					if (!input.keys || input.keys.some((k) => !Object.hasOwn(move, k)) || Object.keys(move).some((k) => !input.keys!.includes(k))) {
						throw PluginRouteError.badRequest("move needs keys, and a list of QIDs for each of them and no other entry.");
					}
				}
				const features = await ctxFeatures(ctx);
				if (input.gone === "status") return { gone: goneSummary(await readGoneState(ctx)) };
				if (input.gone) {
					if (!removeGoneOn(features)) throw PluginRouteError.notFound("Turn on Remove links to deleted glossary.io terms first (AI Enrichment).");
					if (!input.slugs?.length) throw PluginRouteError.badRequest("List the terms (slugs) this decision is for.");
					const action = input.gone;
					const slugs = input.slugs;
					// Never alongside the scheduled AI run, which updates the same record.
					const decided = await withLock(ctx, 60_000, () => decideGone(ctx, action, slugs));
					if (!decided) throw new PluginRouteError("CONFLICT", "The scheduled AI run is working; try again in a minute.", 409);
					if (!decided.ok) throw PluginRouteError.badRequest(decided.message);
					ctx.log.info("glossary.io links: a person decided about deleted terms", { action, slugs: slugs.slice(0, 50) });
					return { gone: decided.summary, message: decided.message };
				}
				if (!input.dryRun && !isOn(features, "ai.glossaryLinks")) throw PluginRouteError.notFound("Turn on glossary.io links first (AI Enrichment).");
				const records = col<EntryRecord>(ctx, "aiEntries");
				let keys = input.keys;
				let cursor: string | undefined;
				let hasMore = false;
				if (!keys) {
					const page = await records.query({ where: { status: "ok" }, orderBy: { updated: "desc" }, limit: input.limit ?? 10, cursor: input.cursor });
					keys = page.items.map((i) => i.id);
					cursor = page.cursor;
					hasMore = page.hasMore;
				}
				const s = await readSettings(ctx, options);
				const list = keys;
				const queue = col<QueueJob>(ctx, "aiQueue");
				const run = async () => {
					const out: Array<LinkOutcome | { key: string; slug: null; status: "skipped" | "error"; changes: never[]; reason: string }> = [];
					for (const key of list) {
						const colon = key.indexOf(":");
						const collection = key.slice(0, colon);
						const id = key.slice(colon + 1);
						if (colon < 1 || !id) {
							out.push({ key, slug: null, status: "skipped", changes: [], reason: "bad key" });
							continue;
						}
						try {
							const record = await records.get(key);
							if (input.only || input.move) {
								// Possessives only, or a move: no new links are planned, and nothing about the entry's text or links is remembered.
								// An analysis made before 0.51.0 gets its text hash first (a dry run only checks that it would): without one, and
								// with other settings than the analysis had, this edit's publish would queue a paid re-analysis of the same text.
								const unsafe = await textHashBeforeEdit(ctx, s, features, key, record, Boolean(input.dryRun));
								if (unsafe) {
									out.push({ key, slug: null, status: "skipped", changes: [], reason: unsafe });
									continue;
								}
								const mode = input.move ? { move: input.move[key] } : { only: input.only };
								out.push(await linkEntry(ctx, options, collection, id, { dryRun: input.dryRun, record: record ?? undefined, ...mode }));
								continue;
							}
							const item = record?.status === "ok" ? await ctx.content?.get(collection, id) : null;
							// The text hash is remembered unless a re-analysis is queued (it may find other entities and should still link).
							const queued = await queue.get(queueId({ kind: "entry", collection, entryId: id }));
							const t = item && !queued ? await entryText(ctx, collection, item.data, s, features) : null;
							out.push(await linkEntry(ctx, options, collection, id, { dryRun: input.dryRun, exclude: input.exclude?.[key], record: record ?? undefined, textHash: t?.textHash, ...(queued ? { forgetNew: true as const } : {}) }));
						} catch (error) {
							out.push({ key, slug: null, status: "error", changes: [], reason: String(error).slice(0, 300) });
							// Tried again by the scheduled run (an unpublished edit of its own is finished then). Never after a possessives-only run or a move: a retry would link.
							if (!input.dryRun && !input.only && !input.move) {
								const memos = linkMemos(ctx);
								const memo = await memos.get(key).catch(() => null);
								await memos.put(key, withRetry(memo ?? { collection, entryId: id, linked: [], updated: new Date().toISOString() }, "error")).catch(() => undefined);
							}
						}
					}
					return out;
				};
				// Writes never run alongside the scheduled AI run (it analyzes and links too); a dry run writes nothing.
				const results = input.dryRun ? await run() : await withLock(ctx, 5 * 60_000, run);
				if (!results) throw new PluginRouteError("CONFLICT", "The scheduled AI run is working; try again in a minute.", 409);
				return { results, cursor, hasMore };
			},
		}),

		/**
		 * Text hashes for analyses made before 0.51.0, so a save that leaves an
		 * entry's title and text as they are stops re-analyzing it (the
		 * scheduled run does the same a few at a time; fillTextHashes in
		 * src/ai/worker.ts). `keys` ("posts:<id>") or pages of analyses
		 * (`limit`, `cursor`), up to 50; `dryRun` writes nothing. No model calls,
		 * and nothing a page shows changes.
		 */
		"ai/text-hashes": readOnlyRoute(definePluginRoute({
			permission: "plugins:manage",
			methods: ["POST"],
			request: { body: "json" },
			handler: async (raw) => {
				const ctx = asCtx(raw);
				const input = parseInput(textHashesInput, (raw as { input: unknown }).input);
				const run = async () => {
					const { complete: _c, ...result } = await fillTextHashes(ctx, options, { dryRun: input.dryRun, keys: input.keys, cursor: input.cursor, limit: input.limit ?? 50 });
					return result;
				};
				// Never alongside the scheduled AI run, which analyzes (and fills) the same records; a dry run writes nothing.
				const result = input.dryRun ? await run() : await withLock(ctx, 5 * 60_000, run);
				if (!result) throw new PluginRouteError("CONFLICT", "The scheduled AI run is working; try again in a minute.", 409);
				if (!input.dryRun && result.counts.filled) ctx.log.info("AI: text hashes recorded", { filled: result.counts.filled, skipped: result.counts.skipped });
				return result;
			},
		})),

		"ai/description/apply": definePluginRoute({
			permission: "plugins:manage",
			methods: ["POST"],
			request: { body: "json" },
			handler: async (raw) => {
				const ctx = asCtx(raw);
				await requireFeature(ctx, "ai.descriptions");
				const input = parseInput(entryRef.extend({ description: z.string().min(1).max(500), replace: z.boolean().optional() }), (raw as { input: unknown }).input);
				const description = cleanText(input.description, DESCRIPTION_MAX * 2);
				const applied = await applyDescription(ctx, input.collection, input.id, description, input.replace ?? false);
				if (!applied) throw PluginRouteError.badRequest("This entry already has a meta description (or its collection has no SEO panel). Choose Replace to overwrite it.");
				const records = col<EntryRecord>(ctx, "aiEntries");
				const key = entryKey(input.collection, input.id);
				const prev = await records.get(key);
				if (prev) await records.put(key, { ...prev, description, descriptionStatus: "applied", updated: new Date().toISOString() });
				return { applied: true };
			},
		}),

		"ai/description/dismiss": definePluginRoute({
			permission: "plugins:manage",
			methods: ["POST"],
			request: { body: "json" },
			handler: async (raw) => {
				const ctx = asCtx(raw);
				const { collection, id } = parseInput(entryRef, (raw as { input: unknown }).input);
				const records = col<EntryRecord>(ctx, "aiEntries");
				const prev = await records.get(entryKey(collection, id));
				if (prev) await records.put(entryKey(collection, id), { ...prev, descriptionStatus: "dismissed", updated: new Date().toISOString() });
				return { dismissed: true };
			},
		}),

		"ai/media": readOnlyRoute(definePluginRoute({
			permission: "plugins:manage",
			methods: ["POST"],
			request: { body: "json" },
			handler: async (raw) => {
				const ctx = asCtx(raw);
				const { cursor, filter } = parseInput(listInput, (raw as { input: unknown }).input);
				const where: Record<string, string> | undefined = filter && ["suggested", "applied", "skipped", "error"].includes(filter) ? { status: filter } : undefined;
				const page = await col<MediaRecord>(ctx, "aiMedia").query({ where, orderBy: { updated: "desc" }, limit: 50, cursor });
				return { items: page.items.map((i) => i.data), cursor: page.cursor, hasMore: page.hasMore };
			},
		})),

		"ai/media/generate": definePluginRoute({
			permission: "plugins:manage",
			methods: ["POST"],
			request: { body: "json" },
			handler: async (raw) => {
				const ctx = asCtx(raw);
				await requireFeature(ctx, "ai.imageText");
				const { mediaId } = parseInput(z.object({ mediaId: z.string().min(1).max(200) }), (raw as { input: unknown }).input);
				await enqueue(ctx, { kind: "media", mediaId, due: Date.now(), force: true });
				return { queued: true };
			},
		}),

		"ai/media/apply": definePluginRoute({
			permission: "plugins:manage",
			methods: ["POST"],
			request: { body: "json" },
			handler: async (raw) => {
				const ctx = asCtx(raw);
				await requireFeature(ctx, "ai.imageText");
				const input = parseInput(
					z.object({ mediaId: z.string().min(1).max(200), alt: z.string().max(1000).optional(), caption: z.string().max(1000).optional(), replace: z.boolean().optional() }),
					(raw as { input: unknown }).input,
				);
				const alt = cleanText(input.alt ?? "", ALT_MAX);
				const caption = cleanText(input.caption ?? "", CAPTION_MAX);
				const written = await applyImageText(ctx, input.mediaId, { alt, caption }, { caption: Boolean(caption), overwrite: input.replace ?? false });
				const records = col<MediaRecord>(ctx, "aiMedia");
				const prev = await records.get(input.mediaId);
				if (prev && written.length) await records.put(input.mediaId, { ...prev, status: "applied", written, updated: new Date().toISOString() });
				return { written };
			},
		}),

		"ai/media/dismiss": definePluginRoute({
			permission: "plugins:manage",
			methods: ["POST"],
			request: { body: "json" },
			handler: async (raw) => {
				const ctx = asCtx(raw);
				const { mediaId } = parseInput(z.object({ mediaId: z.string().min(1).max(200) }), (raw as { input: unknown }).input);
				const records = col<MediaRecord>(ctx, "aiMedia");
				const prev = await records.get(mediaId);
				if (prev) await records.put(mediaId, { ...prev, status: "dismissed", updated: new Date().toISOString() });
				return { dismissed: true };
			},
		}),

		"ai/usage": {
			permission: "plugins:manage" as const,
			handler: async (raw: unknown) => {
				const ctx = asCtx(raw);
				const page = await col<UsageRow>(ctx, "aiUsage").query({ orderBy: { time: "desc" }, limit: 100 });
				return { items: page.items.map((i) => i.data), callsToday: await callsToday(ctx) };
			},
		},

		"ai/queue/clear": definePluginRoute({
			permission: "plugins:manage",
			methods: ["POST"],
			request: { body: "json" },
			handler: async (raw) => {
				const ctx = asCtx(raw);
				const queue = col<QueueJob>(ctx, "aiQueue");
				let removed = 0;
				for (let i = 0; i < 20; i++) {
					const page = await queue.query({ limit: 100 });
					if (!page.items.length) break;
					removed += await queue.deleteMany(page.items.map((j) => j.id));
				}
				await ctx.kv.delete(bulkKey("entries"));
				await ctx.kv.delete(bulkKey("media"));
				return { removed };
			},
		}),
	};
}
