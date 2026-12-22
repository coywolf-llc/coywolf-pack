/**
 * Blocked senders on the EmDash Forms plugin. Part of the wrapper privateFormUploads() puts around the plugin
 * (../formUploads/wrap.ts), and does nothing until Blocked Senders is on and has a rule.
 *
 * The decision is made where the Forms plugin's submit handler stores the submission, its last step before
 * anyone hears about it: spam protection, validation and file checks have all passed by then, so a blocked
 * sender gets the same answers as everyone else, errors included. A blocked submission is stored under a form
 * id no form has (so the Forms plugin's lists, counts, digests and exports don't see it) with a note of what
 * matched, and the rest of that request can't send email or call a webhook. The handler then answers with the
 * form's own confirmation.
 *
 * The copies are listed on the Blocked Senders page, can be moved to the form's submissions, and are deleted
 * after KEEP_DAYS by the wrapper's daily task.
 */
import { PluginRouteError, type StorageCollection } from "emdash";
import { z } from "zod";

import { errorSummary } from "../core/error-summary.js";
import { STORAGE_IN_LIMIT, deleteManyBatched } from "../core/storage.js";
import type { Deps, FormsCtx } from "../formUploads/wrap.js";
import { submissionPreview } from "../formUploads/lib.js";
import { parseInput } from "../shared.js";
import {
	BLOCKED_FORM_ID,
	KEEP_DAYS,
	MAX_RULES,
	ROUTE_PREFIX,
	RULES_KEY,
	expiresAt,
	isOneSendersDomain,
	matchRule,
	normalizeRules,
	parseAddress,
	parseRule,
	type BlockRule,
	type BlockedInfo,
} from "./lib.js";

interface FormField {
	name: string;
	label?: string;
	type: string;
}
interface FormDefinition {
	name: string;
	slug: string;
	pages?: Array<{ fields?: FormField[] }>;
	settings?: { retentionDays?: number };
	submissionCount?: number;
}
interface Submission {
	formId: string;
	data: Record<string, unknown>;
	files?: Array<{ filename: string; mediaId: string }>;
	status?: string;
	createdAt: string;
	blocked?: BlockedInfo;
}

const formsOf = (ctx: FormsCtx) => ctx.storage.forms as StorageCollection<FormDefinition>;
const submissionsOf = (ctx: FormsCtx) => ctx.storage.submissions as StorageCollection<Submission>;
const fieldsOf = (form: FormDefinition | null | undefined) => (form?.pages ?? []).flatMap((p) => p.fields ?? []);

/** The addresses someone gave in a form's email fields. */
function addressesIn(form: FormDefinition | null | undefined, data: Record<string, unknown> | undefined): string[] {
	return fieldsOf(form)
		.filter((f) => f.type === "email")
		.map((f) => data?.[f.name])
		.filter((v): v is string => typeof v === "string" && v.trim() !== "");
}

// ── Submitting ───────────────────────────────────────────────────

/** `target` with some of its methods replaced; everything else is still its own. */
function overlay<T extends object>(target: T, methods: Partial<T>): T {
	return new Proxy(target, {
		get: (t, prop) => {
			if (Object.hasOwn(methods, prop)) return (methods as Record<PropertyKey, unknown>)[prop];
			const value = Reflect.get(t, prop, t) as unknown;
			return typeof value === "function" ? value.bind(t) : value;
		},
	});
}

/** Whether this request's submission was blocked (set when it's stored). */
export interface BlockState {
	blocked: boolean;
}

/** `ctx` for the submit handler when there are rules: see the top of this file. */
export function guardSubmit(ctx: FormsCtx, rules: readonly BlockRule[], state: BlockState): FormsCtx {
	const submissions = submissionsOf(ctx);
	const forms = formsOf(ctx);
	const email = ctx.email as { send(message: unknown): Promise<void> } | undefined;
	const http = ctx.http as { fetch(url: string, init?: RequestInit): Promise<Response> } | undefined;

	const blockedBy = async (record: Submission): Promise<{ form: FormDefinition; rule: BlockRule; address: string } | null> => {
		try {
			const form = await forms.get(record.formId);
			for (const address of addressesIn(form, record.data)) {
				const rule = matchRule(rules, address);
				if (rule) return { form: form!, rule, address };
			}
		} catch (error) {
			// Can't tell who it's from: let it through, a real message is never lost to the block list.
			ctx.log?.error("Couldn't check a form submission against the blocked senders; delivering it", { error: errorSummary(error) });
		}
		return null;
	};

	return {
		...ctx,
		storage: {
			...ctx.storage,
			submissions: overlay(submissions, {
				put: async (id, record) => {
					const match = await blockedBy(record);
					if (!match) return submissions.put(id, record);
					const now = Date.now();
					const blocked: BlockedInfo = {
						formId: record.formId,
						rule: match.rule.value,
						address: match.address,
						at: new Date(now).toISOString(),
						expiresAt: expiresAt(now, match.form.settings?.retentionDays),
					};
					// When this fails, the visitor gets the same error as for any submission that can't be saved.
					await submissions.put(id, { ...record, formId: BLOCKED_FORM_ID, blocked });
					state.blocked = true;
					ctx.log?.info("Form submission from a blocked sender", { form: match.form.slug, rule: match.rule.value });
				},
			}),
			// The form's own count and last submission date stay as they were.
			forms: overlay(forms, {
				put: async (id, data) => (state.blocked ? undefined : forms.put(id, data)),
				updateIf: async (id, args) => (state.blocked ? { applied: false } : forms.updateIf(id, args)),
			}),
		},
		...(email && { email: overlay(email, { send: async (message) => (state.blocked ? undefined : email.send(message)) }) }),
		...(http && { http: overlay(http, { fetch: async (url, init) => (state.blocked ? new Response(null, { status: 204 }) : http.fetch(url, init)) }) }),
	};
}

// ── The copies ───────────────────────────────────────────────────

type Row = { id: string; data: Submission };

/** Delete blocked copies and their files (`ctx.media` deletes private ones too). A copy whose file can't be deleted stays, and is tried again. */
async function deleteCopies(ctx: FormsCtx, rows: readonly Row[]): Promise<{ deleted: number; failed: number }> {
	const ready: string[] = [];
	let failed = 0;
	for (const row of rows) {
		try {
			for (const file of row.data.files ?? []) await ctx.media?.delete?.(file.mediaId);
			ready.push(row.id);
		} catch (error) {
			failed++;
			ctx.log?.error("Couldn't delete a file of a blocked form submission", { id: row.id, error: errorSummary(error) });
		}
	}
	return { deleted: await deleteManyBatched(submissionsOf(ctx), ready), failed };
}

/** How long one daily run may take; the uploads' own tidy comes after it, and the rest waits for the next run. */
const SWEEP_MS = 15_000;

/** Daily: delete the blocked copies that are past their date. */
export async function sweepBlocked(ctx: FormsCtx, now = Date.now()): Promise<{ deleted: number; failed: number }> {
	const started = Date.now();
	const expired: string[] = [];
	let cursor: string | undefined;
	do {
		const page = await submissionsOf(ctx).query({ where: { formId: BLOCKED_FORM_ID }, orderBy: { createdAt: "asc" }, limit: 100, cursor });
		for (const { id, data } of page.items) if (!(Date.parse(data.blocked?.expiresAt ?? expiresAt(Date.parse(data.createdAt), 0)) > now)) expired.push(id);
		cursor = page.hasMore === false ? undefined : page.cursor;
	} while (cursor);
	const result = { deleted: 0, failed: 0 };
	// A few at a time, files and rows together, so a run that's cut short leaves whole copies.
	for (let i = 0; i < expired.length && Date.now() - started < SWEEP_MS; i += 20) {
		// Read again: one that was moved to its form's submissions meanwhile stays.
		const rows = [...(await submissionsOf(ctx).getMany(expired.slice(i, i + 20)))].map(([id, data]) => ({ id, data })).filter((row) => row.data.formId === BLOCKED_FORM_ID);
		const { deleted, failed } = await deleteCopies(ctx, rows);
		result.deleted += deleted;
		result.failed += failed;
	}
	if (expired.length) ctx.log?.info("Blocked form submissions past their date deleted", result);
	return result;
}

// ── Admin routes (added to the Forms plugin) ─────────────────────

interface VersionedKv {
	getVersioned<T>(key: string): Promise<{ value: T; revision: string } | null>;
	compareAndSet(key: string, expectedRevision: string | null, value: unknown): Promise<{ applied: boolean }>;
}

/** Change the rules without losing a change someone else saves at the same moment. */
async function changeRules(ctx: FormsCtx, change: (rules: BlockRule[]) => BlockRule[]): Promise<BlockRule[]> {
	const kv = ctx.kv as unknown as VersionedKv;
	for (let attempt = 0; attempt < 5; attempt++) {
		const current = await kv.getVersioned(RULES_KEY);
		const rules = change(normalizeRules(current?.value));
		if ((await kv.compareAndSet(RULES_KEY, current?.revision ?? null, { rules })).applied) return rules;
	}
	throw PluginRouteError.conflict("The list was being changed at the same time. Try again.");
}

async function allForms(ctx: FormsCtx): Promise<Map<string, FormDefinition>> {
	const forms = new Map<string, FormDefinition>();
	let cursor: string | undefined;
	do {
		const page = await formsOf(ctx).query({ limit: 100, cursor });
		for (const item of page.items) forms.set(item.id, item.data);
		cursor = page.hasMore === false ? undefined : page.cursor;
	} while (cursor);
	return forms;
}

/** Someone who used a form lately, for the Block buttons. */
export interface RecentSender {
	address: string;
	/** The domain, unless many people have an address there. */
	domain: string | null;
	messages: number;
	lastAt: string;
	formName: string;
	preview: string;
	/** The rule that already covers the address. */
	blockedBy: string | null;
}

export interface BlockedCopy {
	id: string;
	createdAt: string;
	expiresAt: string;
	address: string;
	rule: string;
	formName: string;
	/** False when the form was deleted: the copy can't be moved back then. */
	formExists: boolean;
	fields: Array<{ label: string; value: string }>;
	files: string[];
}

const text = (value: unknown): string => (Array.isArray(value) ? value.join(", ") : value === null || value === undefined ? "" : String(value));

function blockedCopy(row: Row, forms: Map<string, FormDefinition>): BlockedCopy {
	const info = row.data.blocked;
	const form = info ? forms.get(info.formId) : undefined;
	const fields = fieldsOf(form);
	return {
		id: row.id,
		createdAt: row.data.createdAt,
		expiresAt: info?.expiresAt ?? "",
		address: info?.address ?? "",
		rule: info?.rule ?? "",
		formName: form?.name ?? "Deleted form",
		formExists: !!form,
		fields: Object.entries(row.data.data ?? {})
			.filter(([name]) => !name.startsWith("_") && name !== "cf-turnstile-response")
			.map(([name, value]) => ({ label: fields.find((f) => f.name === name)?.label || name, value: text(value).slice(0, 20_000) }))
			.filter((f) => f.value.trim() !== ""),
		files: (row.data.files ?? []).map((f) => f.filename),
	};
}

/** Submissions read to find recent senders (one page of plugin storage). */
const RECENT_SUBMISSIONS = 100;
const RECENT_SENDERS = 25;
const PAGE = 25;

/**
 * `withMedia` gives a route the wrapper's own `ctx.media`, which deletes private files; `schedule` makes sure
 * the daily task that deletes old copies is on.
 */
export function blocklistRoutes(deps: Deps, wrapper: { withMedia(ctx: FormsCtx): FormsCtx; schedule(ctx: FormsCtx, force?: boolean): Promise<void> }) {
	const route = (def: Record<string, unknown>) => ({ permission: "plugins:manage", ...def });
	const get = { methods: ["GET"], request: { body: "none" } };
	const post = { methods: ["POST"], request: { body: "json" } };
	const byId = z.object({ id: z.string().min(1).max(200) });

	const copy = async (ctx: FormsCtx, id: string): Promise<Submission> => {
		const record = await submissionsOf(ctx).get(id);
		if (!record || record.formId !== BLOCKED_FORM_ID) throw PluginRouteError.notFound("That message isn't in the Blocked list any more.");
		return record;
	};

	return {
		[`${ROUTE_PREFIX}status`]: route({
			...get,
			handler: async (ctx: FormsCtx) => {
				await wrapper.schedule(ctx).catch(() => undefined);
				const [live, stored] = await Promise.all([deps.blocklist(), ctx.kv.get(RULES_KEY)]);
				return { enabled: live?.enabled ?? false, readable: live !== null, rules: normalizeRules(stored), keepDays: KEEP_DAYS };
			},
		}),

		[`${ROUTE_PREFIX}rules/add`]: route({
			...post,
			handler: async (ctx: FormsCtx) => {
				const parsed = parseRule(parseInput(z.object({ value: z.string().max(1000) }), ctx.input).value);
				if (!parsed.ok) throw PluginRouteError.badRequest(parsed.message);
				const { rule } = parsed;
				// First: without the daily task, copies would stay past their date.
				await wrapper.schedule(ctx, true).catch((error) => ctx.log?.warn("Couldn't schedule the blocked senders cleanup", { error: errorSummary(error) }));
				const rules = await changeRules(ctx, (current) => {
					if (current.some((r) => r.value === rule.value)) throw PluginRouteError.badRequest(`${rule.value} is already on the list.`);
					if (current.length >= MAX_RULES) throw PluginRouteError.badRequest(`The list is full (${MAX_RULES}). Remove one first.`);
					return [{ ...rule, addedAt: new Date().toISOString() }, ...current];
				});
				ctx.log?.info("Blocked sender added", { rule: rule.value });
				return { added: rule.value, rules };
			},
		}),

		[`${ROUTE_PREFIX}rules/remove`]: route({
			...post,
			handler: async (ctx: FormsCtx) => {
				const { value } = parseInput(z.object({ value: z.string().min(1).max(1000) }), ctx.input);
				const rules = await changeRules(ctx, (current) => current.filter((r) => r.value !== value));
				ctx.log?.info("Blocked sender removed", { rule: value });
				return { rules };
			},
		}),

		/** People who used a form lately, newest first, one row per address. */
		[`${ROUTE_PREFIX}recent`]: route({
			...get,
			handler: async (ctx: FormsCtx) => {
				const [forms, stored] = await Promise.all([allForms(ctx), ctx.kv.get(RULES_KEY)]);
				const rules = normalizeRules(stored);
				if (!forms.size) return { items: [] };
				const ids = [...forms.keys()];
				// Leaves the blocked copies out in the query, so a flood of them can't push everyone else off the page.
				const where = ids.length <= STORAGE_IN_LIMIT ? { formId: { in: ids } } : undefined;
				const page = await submissionsOf(ctx).query({ where, orderBy: { createdAt: "desc" }, limit: RECENT_SUBMISSIONS });
				const senders = new Map<string, RecentSender>();
				for (const { data } of page.items) {
					const form = forms.get(data.formId);
					for (const raw of new Set(addressesIn(form, data.data))) {
						const parsed = parseAddress(raw);
						if (!parsed?.local) continue;
						const address = `${parsed.local}@${parsed.domain}`;
						const seen = senders.get(address);
						if (seen) {
							seen.messages++;
							continue;
						}
						if (senders.size >= RECENT_SENDERS) continue;
						senders.set(address, {
							address,
							domain: isOneSendersDomain(parsed.domain) ? parsed.domain : null,
							messages: 1,
							lastAt: data.createdAt,
							formName: form!.name,
							preview: submissionPreview(data.data, 200),
							blockedBy: matchRule(rules, address)?.value ?? null,
						});
					}
				}
				return { items: [...senders.values()] };
			},
		}),

		[`${ROUTE_PREFIX}blocked/list`]: route({
			...get,
			handler: async (ctx: FormsCtx) => {
				const { cursor } = parseInput(z.object({ cursor: z.string().max(2000).optional() }), ctx.input ?? {});
				const where = { formId: BLOCKED_FORM_ID };
				const [page, total, forms] = await Promise.all([
					submissionsOf(ctx).query({ where, orderBy: { createdAt: "desc" }, limit: PAGE, cursor }),
					submissionsOf(ctx).count(where),
					allForms(ctx),
				]);
				return { items: page.items.map((row) => blockedCopy(row, forms)), total, cursor: page.hasMore === false ? null : (page.cursor ?? null) };
			},
		}),

		/** Put a copy back with its form's submissions, as a new one. Nothing is emailed. */
		[`${ROUTE_PREFIX}blocked/restore`]: route({
			...post,
			handler: async (ctx: FormsCtx) => {
				const { id } = parseInput(byId, ctx.input);
				const { blocked, ...record } = await copy(ctx, id);
				const formId = blocked?.formId ?? "";
				if (!formId || !(await formsOf(ctx).get(formId))) throw PluginRouteError.conflict("The form this message was sent with was deleted, so it can't be moved to its submissions.");
				await submissionsOf(ctx).put(id, { ...record, formId, status: "new" });
				await formsOf(ctx).updateIf(formId, { where: {}, set: { submissionCount: await submissionsOf(ctx).count({ formId }) } });
				ctx.log?.info("Blocked form submission moved to its form", { id });
				return { restored: true };
			},
		}),

		[`${ROUTE_PREFIX}blocked/delete`]: route({
			...post,
			handler: async (ctx: FormsCtx) => {
				const { id } = parseInput(byId, ctx.input);
				const { failed } = await deleteCopies(wrapper.withMedia(ctx), [{ id, data: await copy(ctx, id) }]);
				if (failed) throw PluginRouteError.internal("One of its files couldn't be deleted. Try again.");
				ctx.log?.info("Blocked form submission deleted", { id });
				return { deleted: true };
			},
		}),
	};
}
