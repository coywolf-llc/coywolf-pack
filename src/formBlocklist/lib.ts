/**
 * Blocked senders: the pure parts (no EmDash, Astro or Cloudflare imports), so tests run them directly and a
 * site's own code can import them (`@coywolf/emdash/blocked-senders`) from middleware without pulling in the
 * rest of the pack. See ./wrap.ts for what happens to a blocked submission.
 */

import { errorSummary } from "../core/error-summary.js";

export const FEATURE = "formBlocklist";
/** Forms plugin KV: the rules, one document. */
export const RULES_KEY = "coywolf-blocked-senders:rules";
/** Route names added to the Forms plugin, under /_emdash/api/plugins/emdash-forms/. */
export const ROUTE_PREFIX = "coywolf-blocked-senders/";
/**
 * The form id blocked copies are stored under, in the Forms plugin's own submissions. No form has it, so the
 * Forms plugin's lists, exports, counts, digests and retention cleanup (all by form id) never see them.
 */
export const BLOCKED_FORM_ID = "coywolf-blocked";
/** How long a blocked copy is kept. */
export const KEEP_DAYS = 30;
export const MAX_RULES = 1000;

const FEATURES_OPTION = "plugin:coywolf-pack:settings:features";
const RULES_OPTION = `plugin:emdash-forms:${RULES_KEY}`;
const DAY = 86_400_000;

export interface BlockRule {
	/** A full address ("sam@example.com"), or a domain ("example.com": the domain and its subdomains). */
	value: string;
	type: "address" | "domain";
	addedAt: string;
}

/** What a blocked copy records next to the submission's own fields. */
export interface BlockedInfo {
	/** The form it was sent to (the copy's own formId is BLOCKED_FORM_ID). */
	formId: string;
	/** The rule that matched, and the address it matched. */
	rule: string;
	address: string;
	at: string;
	expiresAt: string;
}

// ── Addresses ────────────────────────────────────────────────────

export interface Address {
	local: string;
	domain: string;
}

const LABEL = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/;

/** A host name in lower-case ASCII (IDNs as xn--…), or null when it isn't one with at least two labels. */
export function normalizeDomain(raw: string): string | null {
	let host = raw.normalize("NFKC").trim().toLowerCase().replace(/^\.+|\.+$/g, "");
	if (!host || host.length > 253 || /[^\p{L}\p{M}\p{N}.-]/u.test(host)) return null;
	try {
		host = new URL(`http://${host}`).hostname;
	} catch {
		return null;
	}
	const labels = host.split(".");
	// The last label of a domain is never a number (that's an IP address).
	if (labels.length < 2 || !labels.every((l) => l.length <= 63 && LABEL.test(l)) || /^\d+$/.test(labels.at(-1)!)) return null;
	return host;
}

/**
 * The address in an email field's value. The Forms plugin's check is loose (anything with an @ and a dot after
 * it, without spaces), so `"Sam"<sam@example.com>`, `sam@example.com,` and capitals all get through it, and
 * none of them gets around a rule.
 */
export function parseAddress(raw: unknown): Address | null {
	if (typeof raw !== "string") return null;
	const value = raw.slice(0, 1000).normalize("NFKC").trim().toLowerCase();
	const at = value.lastIndexOf("@");
	if (at < 0) return null;
	const domain = normalizeDomain(/^[\p{L}\p{M}\p{N}.-]*/u.exec(value.slice(at + 1))![0]);
	if (!domain) return null;
	const before = value.slice(0, at);
	const quoted = /"([^"]*)"$/.exec(before);
	const local = quoted ? quoted[1]! : before.split(/[<>"'(),:;\s]/).pop()!;
	return { local, domain };
}

const withoutTag = (local: string) => {
	const plus = local.indexOf("+");
	return plus > 0 ? local.slice(0, plus) : local;
};

/** The first rule that blocks an address: a domain rule covers its subdomains, an address rule its +tags. */
export function matchRule(rules: readonly BlockRule[], raw: unknown): BlockRule | null {
	const address = parseAddress(raw);
	if (!address) return null;
	for (const rule of rules) {
		if (rule.type === "domain") {
			if (address.domain === rule.value || address.domain.endsWith(`.${rule.value}`)) return rule;
			continue;
		}
		const at = rule.value.lastIndexOf("@");
		if (rule.value.slice(at + 1) !== address.domain) continue;
		const local = rule.value.slice(0, at);
		if (local === (local.includes("+") ? address.local : withoutTag(address.local))) return rule;
	}
	return null;
}

// ── Rules ────────────────────────────────────────────────────────

/** The biggest mail services: blocking one of them as a domain would block ordinary people, so it's refused. */
const SHARED_PROVIDERS = new Set(
	(
		"gmail.com googlemail.com outlook.com hotmail.com live.com msn.com yahoo.com ymail.com rocketmail.com aol.com icloud.com me.com mac.com privaterelay.appleid.com " +
		"proton.me protonmail.com protonmail.ch pm.me fastmail.com fastmail.fm hey.com zoho.com tutanota.com tutanota.de tutamail.com tuta.com tuta.io duck.com mozmail.com posteo.de mailbox.org hushmail.com " +
		"gmx.com gmx.net gmx.de gmx.at gmx.ch web.de mail.com email.com onmicrosoft.com " +
		"comcast.net xfinity.com att.net sbcglobal.net bellsouth.net verizon.net cox.net charter.net spectrum.net optonline.net earthlink.net juno.com netzero.net frontier.com windstream.net centurylink.net " +
		"shaw.ca rogers.com telus.net sympatico.ca videotron.ca bigpond.com bigpond.net.au optusnet.com.au xtra.co.nz " +
		"btinternet.com sky.com virginmedia.com ntlworld.com blueyonder.co.uk talktalk.net t-online.de freenet.de orange.fr wanadoo.fr free.fr sfr.fr laposte.net libero.it"
	).split(" "),
);
/** Their addresses in other countries: outlook.co.uk, hotmail.com.au, yahoo.fr. */
const SHARED_ABROAD = /^(gmail|googlemail|outlook|hotmail|live|msn|yahoo|aol|icloud|gmx|zoho)\.(com?\.)?[a-z]{2}$/;
/**
 * Mail services many people use in one country. An owner without readers there may want one gone, so typing it
 * works; it only gets no one-click button.
 */
const REGIONAL_PROVIDERS = new Set(
	(
		"mail.ru inbox.ru list.ru bk.ru internet.ru rambler.ru ya.ru yandex.ru yandex.com yandex.ua yandex.by yandex.kz ukr.net i.ua qq.com foxmail.com 163.com 126.com 139.com yeah.net sina.com sohu.com aliyun.com " +
		"naver.com hanmail.net daum.net nate.com kakao.com docomo.ne.jp ezweb.ne.jp softbank.ne.jp rediffmail.com seznam.cz email.cz centrum.cz wp.pl o2.pl onet.pl op.pl interia.pl gazeta.pl abv.bg inbox.lv freemail.hu citromail.hu " +
		"uol.com.br bol.com.br terra.com.br ig.com.br globo.com walla.co.il walla.com bluewin.ch hispeed.ch telenet.be skynet.be ziggo.nl kpnmail.nl planet.nl home.nl xs4all.nl hetnet.nl tiscali.it virgilio.it alice.it tin.it telia.com online.no"
	).split(" "),
);
/** Endings such as co.uk, com.au and k12.ca.us, where every name belongs to someone else. */
const PUBLIC_ENDING = /^((co|com|net|org|gov|edu|ac|or|ne|go|gob|gouv)\.[a-z]{2}|(me|ltd|plc|sch|nhs|police|mod)\.uk|(id|asn)\.au|(k12\.)?[a-z]{2}\.us)$/;

export const isSharedProvider = (domain: string) => SHARED_PROVIDERS.has(domain) || SHARED_ABROAD.test(domain) || [...SHARED_PROVIDERS].some((p) => p.endsWith(`.${domain}`));

/** Whether to offer blocking a sender's whole domain with one click. */
export const isOneSendersDomain = (domain: string) => !isSharedProvider(domain) && !REGIONAL_PROVIDERS.has(domain) && !PUBLIC_ENDING.test(domain);

export type ParsedRule = { ok: true; rule: Omit<BlockRule, "addedAt"> } | { ok: false; message: string };

/** What someone typed or pasted, as a rule: an address (also as Name <address>), or a domain (also as @example.com, *.example.com or a URL). */
export function parseRule(raw: unknown): ParsedRule {
	const pasted = typeof raw === "string" ? raw.trim() : "";
	if (!pasted) return { ok: false, message: "Enter an email address or a domain." };
	const wrong: ParsedRule = { ok: false, message: `"${pasted.slice(0, 80)}" isn't an email address or a domain. Enter one like sam@example.com or example.com.` };
	const text = (/<([^<>]*)>$/.exec(pasted)?.[1] ?? pasted).trim().replace(/^mailto:/i, "");
	const url = /^[a-z][a-z0-9+.-]*:\/\//i.test(text);
	if (!url && text.split("@").length > 2) return { ok: false, message: "Enter one address or domain at a time." };
	const at = url ? -1 : text.indexOf("@");
	if (at > 0 && text.slice(0, at) !== "*") {
		const address = parseAddress(text);
		// Nothing left out: what's stored has to be what was typed, not the part of it that looks like an address.
		if (!address?.local || address.local.length > 64 || address.local !== text.slice(0, at).normalize("NFKC").toLowerCase() || /[\s/\\]/.test(address.local)) return wrong;
		return { ok: true, rule: { type: "address", value: `${address.local}@${address.domain}` } };
	}
	const domain = normalizeDomain(
		text
			.slice(at + 1)
			.replace(/^[a-z][a-z0-9+.-]*:\/\/([^/?#@]*@)?/i, "")
			.replace(/[/?#:].*$/s, "")
			.replace(/^\*\./, "")
			.replace(/^www\.(?=[^.]+\.)/i, ""),
	);
	if (!domain) return wrong;
	if (PUBLIC_ENDING.test(domain)) return { ok: false, message: `${domain} would block every address that ends in .${domain}. Enter the full domain.` };
	if (isSharedProvider(domain)) return { ok: false, message: `Many people have an address at ${domain}, so the whole domain can't be blocked. Block the full address instead.` };
	return { ok: true, rule: { type: "domain", value: domain } };
}

/** The stored rules, with anything that isn't one left out. */
export function normalizeRules(value: unknown): BlockRule[] {
	const list = value && typeof value === "object" ? (value as { rules?: unknown }).rules : null;
	if (!Array.isArray(list)) return [];
	return list
		.filter((r): r is BlockRule => !!r && typeof r.value === "string" && !!r.value && (r.type === "domain" || (r.type === "address" && r.value.includes("@"))))
		.map((r) => ({ value: r.value, type: r.type, addedAt: typeof r.addedAt === "string" ? r.addedAt : "" }))
		.slice(0, MAX_RULES);
}

// ── Reading them ─────────────────────────────────────────────────

/** The part of D1Database this uses. */
interface Database {
	prepare(sql: string): { bind(...values: unknown[]): { all<T>(): Promise<{ results?: T[] }> } };
}

/** The switch (Coywolf Pack → Features → Blocked Senders) and the rules, in one query. Throws when the database can't be read. */
export async function readBlocklist(db: Database): Promise<{ enabled: boolean; rules: BlockRule[] }> {
	const { results = [] } = await db.prepare("SELECT name, value FROM options WHERE name IN (?, ?)").bind(FEATURES_OPTION, RULES_OPTION).all<{ name: string; value: string }>();
	const stored = (name: string): unknown => {
		const row = results.find((r) => r.name === name);
		return row?.value ? JSON.parse(row.value) : null;
	};
	const features = stored(FEATURES_OPTION) as Record<string, unknown> | null;
	return { enabled: features?.[FEATURE] === true, rules: normalizeRules(stored(RULES_OPTION)) };
}

/**
 * Whether an address is on this site's block list, for site code that acts on a form submission itself (its own
 * emails, a CRM). `db` is the site's D1 database. False when Blocked Senders is off, and when the list can't be
 * read: a message that should have been blocked does less harm than a real one that's lost.
 */
export async function isSenderBlocked(db: Database, address: unknown): Promise<boolean> {
	try {
		const { enabled, rules } = await readBlocklist(db);
		return enabled && matchRule(rules, address) !== null;
	} catch (error) {
		console.error("coywolf-pack: could not read the blocked senders; treating the sender as not blocked", errorSummary(error), error);
		return false;
	}
}

/** When a blocked copy is deleted: after KEEP_DAYS, or sooner when the form keeps its submissions for less. */
export function expiresAt(now: number, formRetentionDays: unknown): string {
	const days = Number(formRetentionDays);
	return new Date(now + (Number.isFinite(days) && days > 0 ? Math.min(days, KEEP_DAYS) : KEEP_DAYS) * DAY).toISOString();
}
