/**
 * Styled image block (Custom Blocks module): an image with CSS classes for the
 * theme, which EmDash's own image block can't carry (emdash-cms/emdash#3871:
 * its Image settings panel is fixed, and saving drops any field it doesn't
 * know). WordPress has the same thing as "Additional CSS class(es)".
 *
 * The block's fields mirror EmDash's image block (alt, caption, link,
 * alignment, display width) plus `className`, sanitized the way #3871
 * proposes for EmDash, so styledImageAsImage() turns a block into an EmDash
 * image block with nothing lost: themes render it with their own image
 * component, and the blocks can be converted once EmDash keeps classes.
 *
 * Pure, no imports beyond siblings: runs in the Worker, the admin and tests.
 */
import { safeUrl } from "./rich.js";

export const STYLED_IMAGE_TYPE = "coywolf-image";

/** At most this many classes, each at most this long (#3871's limits). */
export const MAX_CLASSES = 10;
const MAX_CLASS_LENGTH = 64;
/** EmDash's image alignments, plus none. */
export const IMAGE_ALIGNMENTS = ["left", "center", "right", "wide", "full"] as const;
export type ImageAlignment = (typeof IMAGE_ALIGNMENTS)[number];
const MAX_DISPLAY_WIDTH = 4000;

export interface StyledImage {
	/** The image's URL (the media picker stores the media library file's URL), or empty. */
	src: string;
	alt: string;
	caption: string;
	/** Class names, sanitized (see cssClassNames). */
	classes: string[];
	alignment: ImageAlignment | null;
	/** Width to show it at, in CSS pixels, or null for the image's own width. */
	displayWidth: number | null;
	/** http(s), site-relative or #anchor, or empty. */
	link: string;
	/** Open the link in a new tab (never for a #anchor). */
	linkBlank: boolean;
}

/**
 * Class names from a field: split on whitespace (or commas), keep names that
 * work as written in a CSS selector (a letter or underscore first, after an
 * optional hyphen; then letters, digits, hyphens and underscores), drop
 * duplicates, at most MAX_CLASSES. A leading dot is dropped, so ".bordered"
 * works too.
 */
export function cssClassNames(value: unknown): string[] {
	if (typeof value !== "string") return [];
	const out: string[] = [];
	for (const raw of value.slice(0, 2000).split(/[\s,]+/)) {
		const name = raw.replace(/^\.+/, "");
		if (!name || name.length > MAX_CLASS_LENGTH || !/^-?[A-Za-z_][A-Za-z0-9_-]*$/.test(name) || out.includes(name)) continue;
		out.push(name);
		if (out.length === MAX_CLASSES) break;
	}
	return out;
}

/**
 * A field's URL as the editor typed it (trimmed), when it's an allowed kind.
 * The fields are plain text, so the value is printed as typed (Astro escapes
 * it); safeUrl's entity-decoded copy is only used to check the scheme, so
 * `?utm=1&amp=1` stays as typed. Both copies must be an allowed kind:
 * http(s), site-relative (`/`, never `//` or `/\`, which browsers read as
 * another host) or, for links, a #anchor.
 */
function allowedUrl(value: unknown, anchors: boolean): string {
	const raw = typeof value === "string" ? value.trim() : "";
	if (!raw || raw.length > 2000) return "";
	const decoded = safeUrl(raw);
	const ok = (u: string) => /^https?:\/\/[^\s]+$/i.test(u) || /^\/(?![\/\\])\S*$/.test(u) || (anchors && /^#\S+$/.test(u));
	return decoded && ok(decoded) && ok(raw) ? raw : "";
}

/** An image link: http(s), site-relative or a #anchor on the page. "" otherwise. */
export function imageLinkUrl(value: unknown): string {
	return allowedUrl(value, true);
}

/** The image's own URL: http(s) or site-relative (the media library's /_emdash/api/media/file/… URLs). */
function imageSrc(value: unknown): string {
	return allowedUrl(value, false);
}

const str = (v: unknown, max: number) => (typeof v === "string" ? v.slice(0, max) : "");
const truthy = (v: unknown) => v === true || v === "true" || v === "1";

function displayWidth(v: unknown): number | null {
	const n = typeof v === "number" ? v : typeof v === "string" && /^\s*\d+(?:\.\d+)?\s*$/.test(v) ? Number(v) : Number.NaN;
	return Number.isFinite(n) && n >= 1 ? Math.min(Math.round(n), MAX_DISPLAY_WIDTH) : null;
}

export function normalizeStyledImage(node: Record<string, unknown>): StyledImage {
	const link = imageLinkUrl(node.link);
	return {
		src: imageSrc(node.image),
		alt: str(node.alt, 1000).replace(/\s+/g, " ").trim(),
		caption: str(node.caption, 2000).trim(),
		classes: cssClassNames(node.className),
		alignment: IMAGE_ALIGNMENTS.includes(node.alignment as ImageAlignment) ? (node.alignment as ImageAlignment) : null,
		displayWidth: displayWidth(node.displayWidth),
		link,
		linkBlank: Boolean(link) && !link.startsWith("#") && truthy(node.linkBlank),
	};
}

/** EmDash's image block, as its Portable Text stores it, with `className` (#3871's field). */
export interface ImageBlock {
	_type: "image";
	_key: string;
	asset: { _ref: string; url: string };
	alt?: string;
	caption?: string;
	alignment?: ImageAlignment;
	displayWidth?: number;
	link?: { href: string; blank?: boolean };
	/** The classes, space-separated. */
	className?: string;
}

/**
 * A Styled image block as an EmDash image block, or null when it has no
 * image. For themes that render images with their own component:
 *
 * ```astro
 * const types = { image: ArticleImage, "coywolf-image": StyledArticleImage };
 * // StyledArticleImage.astro (ArticleImage puts node.className on its figure)
 * const image = styledImageAsImage(Astro.props.node);
 * {image && <ArticleImage node={image} />}
 * ```
 *
 * The media picker stores only the file's URL, so `asset._ref` is that URL
 * too (EmDash's image renderer and converters accept one there). The image's
 * own width and height aren't on the block: a renderer that needs them looks
 * them up (imageInfo), and so does a conversion to EmDash images.
 */
export function styledImageAsImage(node: unknown): ImageBlock | null {
	if (!node || typeof node !== "object") return null;
	const n = node as Record<string, unknown>;
	const s = normalizeStyledImage(n);
	if (!s.src) return null;
	const out: ImageBlock = { _type: "image", _key: typeof n._key === "string" ? n._key : "", asset: { _ref: s.src, url: s.src } };
	if (s.alt) out.alt = s.alt;
	if (s.caption) out.caption = s.caption;
	if (s.alignment) out.alignment = s.alignment;
	if (s.displayWidth) out.displayWidth = s.displayWidth;
	if (s.link) out.link = s.linkBlank ? { href: s.link, blank: true } : { href: s.link };
	if (s.classes.length) out.className = s.classes.join(" ");
	return out;
}

/** The figure's classes: EmDash's image classes (so theme CSS for images applies), the block's own, then the editor's. */
export function styledImageFigureClasses(s: StyledImage): string {
	return ["emdash-image", "cw-styled-image", s.alignment ? `emdash-image--align-${s.alignment}` : "", ...s.classes].filter(Boolean).join(" ");
}

/**
 * EmDash's default image styles (its Image.astro's, which are scoped to its
 * own component), for the Styled image's figure. Zero specificity, so any
 * theme rule wins.
 */
export const STYLED_IMAGE_CSS = `:where(.cw-styled-image){margin:1.5rem 0}
:where(.cw-styled-image) :where(img){max-width:100%;height:auto}
:where(.cw-styled-image) :where(figcaption){font-size:.875rem;color:var(--emdash-caption-color,var(--color-muted,#666));margin-top:.5rem;text-align:center}
:where(.cw-styled-image.emdash-image--align-left,.cw-styled-image.emdash-image--align-right){width:fit-content;max-width:50%}
:where(.cw-styled-image.emdash-image--align-left){float:left;margin:0 1.5rem 1rem 0}
:where(.cw-styled-image.emdash-image--align-right){float:right;margin:0 0 1rem 1.5rem}
:where(.cw-styled-image.emdash-image--align-center){width:fit-content;margin-inline:auto}
:where(.cw-styled-image.emdash-image--align-wide,.cw-styled-image.emdash-image--align-full){width:100%}
@media (max-width:640px){:where(.cw-styled-image.emdash-image--align-left,.cw-styled-image.emdash-image--align-right){float:none;width:100%;max-width:100%;margin-inline:0}}`;
