/**
 * `@coywolf/emdash/page`: how a theme hands the pack what it already loaded
 * for a page (the entry, theme videos, legacy reviews), for Schema & Social
 * and Review schema.
 *
 *   const page = coywolfPage(createPublicPageContext({ … }), { entry, videos, reviews });
 *   <EmDashHead page={page} />
 *
 * Themes used to add a `coywolf` key to the page context themselves. Since
 * EmDash 1.8.0 every plugin hook gets a copy of the page with only the fields
 * EmDash declares, so that key never reaches the pack's `page:metadata` hook.
 * `coywolfPage()` records the data for the current request instead: EmDash
 * opens one request context (an AsyncLocalStorage store) for each page render,
 * and the layout's frontmatter and the page hooks run in the same one. It
 * still adds the `coywolf` key to the page it returns, for code that reads the
 * page outside a request (tests, direct callers).
 *
 * Keep this file light: it may import only `./core/request-memo.js` and
 * types. Themes import it from their layouts, so nothing here may reach
 * `emdash/ui`, Astro components or the plugin modules (see "Block renderers
 * and emdash/ui" in docs/internals.md).
 */
import { requestStore } from "./core/request-memo.js";

/**
 * What a theme passes for a page. The types are loose on purpose: themes pass
 * their own types, and the pack checks each value's shape where it reads it.
 */
export interface CoywolfPageData {
	/** The entry from `getEmDashEntry()` (its `data`, with `id` and hydrated `bylines`). Used only when `entry.data.id` is the page's `content.id`. */
	entry?: unknown;
	/** Just the entry's credits (`entry.data.bylines`). */
	bylines?: unknown;
	/** Videos for the page's VideoObject nodes. */
	videos?: unknown;
	/** Reviews for Review schema (e.g. legacy WordPress markers through `reviewFromAttrs`). */
	reviews?: unknown;
}

const STORE_KEY = Symbol.for("coywolf-pack:page-data");

/**
 * The data recorded per request, keyed on EmDash's request context object.
 * Kept on globalThis so a theme's bundled copy of this module and the
 * plugin's share it.
 */
function records(): WeakMap<object, CoywolfPageData> {
	const g = globalThis as Record<symbol, WeakMap<object, CoywolfPageData> | undefined>;
	let map = g[STORE_KEY];
	if (!map) {
		map = new WeakMap();
		g[STORE_KEY] = map;
	}
	return map;
}

const isEmpty = (value: unknown) => value === undefined || value === null || (Array.isArray(value) && value.length === 0);

function hasData(data: CoywolfPageData | null | undefined): data is CoywolfPageData {
	return Boolean(data && typeof data === "object" && Object.values(data).some((v) => !isEmpty(v)));
}

/**
 * For themes: records `data` for the current request (replacing what an
 * earlier call in the same request recorded; no data clears it) and returns
 * the page context with `coywolf: data` added when there is data, else the
 * page unchanged. Outside a request it only returns the page.
 */
export function coywolfPage<T extends object>(page: T, data?: CoywolfPageData | null): T & { coywolf?: CoywolfPageData } {
	const present = hasData(data);
	const store = requestStore();
	if (store) {
		if (present) records().set(store, data);
		else records().delete(store);
	}
	return present ? { ...page, coywolf: data } : page;
}

/**
 * For the pack's own modules: the data the theme recorded for the current
 * request, else `page.coywolf` (outside a request: tests, admin previews,
 * direct callers), else undefined.
 */
export function themePageData(page: unknown): CoywolfPageData | undefined {
	const store = requestStore();
	const recorded = store ? records().get(store) : undefined;
	if (recorded) return recorded;
	const own = page && typeof page === "object" ? (page as { coywolf?: unknown }).coywolf : undefined;
	return own && typeof own === "object" ? (own as CoywolfPageData) : undefined;
}
