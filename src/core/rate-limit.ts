/**
 * What the pack's rate limits (search, video plays and likes) share: the
 * Workers Rate Limiting binding they use when the site has one, and how a
 * visitor's address becomes the key they count by. No imports, so tests can
 * load it.
 *
 * The binding (wrangler.jsonc "ratelimits") counts across every isolate in a
 * Cloudflare location, which the pack's per-isolate memory counters can't:
 * Workers spread a visitor's requests over many short-lived isolates. One
 * binding serves every limit, each with keys of its own ("search:…",
 * "play:…", "like:…"), at the limit the binding sets. See docs/performance.md.
 */

/** The binding name the pack looks for when no other is configured. */
export const DEFAULT_RATE_LIMITER = "COYWOLF_RATE_LIMITER";

/** The Workers Rate Limiting binding's API. */
export interface RateLimitBinding {
	limit(options: { key: string }): Promise<{ success: boolean }>;
}

/** The binding named `name` (default DEFAULT_RATE_LIMITER) in the Worker's env, if it's there. */
export function rateLimitBinding(env: Record<string, unknown>, name: string = DEFAULT_RATE_LIMITER): RateLimitBinding | undefined {
	const binding = env[name] as Partial<RateLimitBinding> | undefined;
	return binding && typeof binding.limit === "function" ? (binding as RateLimitBinding) : undefined;
}

/**
 * Whether the binding lets one more request for `key` through. True when
 * there's no binding (the caller's memory counter decides) or the binding
 * fails (the memory counter still applies; a broken binding mustn't block
 * every visitor).
 */
export async function bindingAllows(binding: RateLimitBinding | undefined, key: string): Promise<boolean> {
	if (!binding) return true;
	try {
		return (await binding.limit({ key })).success;
	} catch {
		return true;
	}
}

/**
 * The eight groups of an IPv6 address (lowercase), or null when it isn't one. The rules of EmDash's parseIpv6
 * (emdash/src/security/ssrf.ts): `::` at most once and for at least one group, and an IPv4 address only as the
 * last two groups, in plain dotted decimal.
 */
function ipv6Groups(ip: string): number[] | null {
	let address = ip;
	if (address.includes(".")) {
		const at = address.lastIndexOf(":");
		if (at === -1) return null;
		const octets = address.slice(at + 1).split(".");
		if (octets.length !== 4 || octets.some((o) => !/^(?:0|[1-9]\d{0,2})$/.test(o) || Number(o) > 255)) return null;
		const [a, b, c, d] = octets.map(Number);
		address = `${address.slice(0, at + 1)}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
	}
	const halves = address.split("::");
	if (halves.length > 2) return null;
	const head = halves[0] ? halves[0].split(":") : [];
	const tail = halves[1] ? halves[1].split(":") : [];
	const parts = [...head, ...tail];
	if (parts.some((part) => !/^[0-9a-f]{1,4}$/.test(part))) return null;
	if (halves.length === 2 ? parts.length > 7 : parts.length !== 8) return null;
	return [...head, ...Array<string>(8 - parts.length).fill("0"), ...tail].map((part) => Number.parseInt(part, 16));
}

/**
 * The /96 prefixes (first six groups) whose last 32 bits are an IPv4 address, as EmDash's clientNetwork reads them:
 * IPv4-compatible (::a.b.c.d), IPv4-mapped (::ffff:a.b.c.d), IPv4-translated (::ffff:0:a.b.c.d) and NAT64
 * (64:ff9b::a.b.c.d).
 */
const IPV4_IN_IPV6 = [
	[0, 0, 0, 0, 0, 0],
	[0, 0, 0, 0, 0, 0xffff],
	[0, 0, 0, 0, 0xffff, 0],
	[0x64, 0xff9b, 0, 0, 0, 0],
];

/** The IPv4 address inside an IPv6 one, dotted, or null. `::` and `::1` keep their IPv6 meaning. */
function embeddedIpv4(groups: number[]): string | null {
	const prefix = IPV4_IN_IPV6.findIndex((p) => p.every((group, i) => groups[i] === group));
	if (prefix === -1 || (prefix === 0 && groups[6] === 0 && groups[7] <= 1)) return null;
	return `${groups[6] >> 8}.${groups[6] & 255}.${groups[7] >> 8}.${groups[7] & 255}`;
}

/**
 * The part of a visitor's address the limits count by, as EmDash 1.7 counts
 * its own limits (clientNetwork in emdash/src/auth/rate-limit.ts): an IPv4
 * address as is, an IPv6 address by its /64. One connection gets a whole /64
 * (often 2^64 addresses to choose from), so counting full IPv6 addresses let
 * one visitor be any number of visitors. An IPv6 address that carries an IPv4
 * one (::ffff:a.b.c.d and the other forms above) counts as that IPv4 address.
 * A zone id (%eth0) is dropped. Anything else is kept as it came (trimmed,
 * lowercase), so a malformed value is its own key.
 */
export function addressKey(raw: string): string {
	const ip = raw.trim().toLowerCase().replace(/%.*$/, "");
	if (!ip.includes(":")) return ip;
	const groups = ipv6Groups(ip);
	if (!groups) return ip;
	return embeddedIpv4(groups) ?? `${groups.slice(0, 4).map((group) => group.toString(16)).join(":")}::/64`;
}
