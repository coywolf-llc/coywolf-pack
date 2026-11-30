/**
 * Astro components for the pack's Portable Text blocks, auto-merged into
 * EmDash's <PortableText> (componentsEntry). Keys are block types. Each
 * component checks its feature switch and renders nothing (or EmDash's own
 * renderer) when it's off.
 */
import CodeBlock from "./codeBlocks/CodeBlock.astro";
import FileCard from "./files/FileCard.astro";
import BreadcrumbsComponent from "./breadcrumbs/Breadcrumbs.astro";
import BreadcrumbsBlock from "./breadcrumbs/BreadcrumbsBlock.astro";
import HeadingBlock from "./headings/HeadingBlock.astro";
import TableOfContents from "./headings/TableOfContents.astro";
import CoywolfVideo from "./videos/CoywolfVideo.astro";
import CoywolfReview from "./reviews/CoywolfReview.astro";
import Review from "./reviews/Review.astro";
import Note from "./customBlocks/Note.astro";
import Details from "./customBlocks/Details.astro";
import Disclosure from "./customBlocks/Disclosure.astro";
import Quote from "./customBlocks/Quote.astro";
import Testimonial from "./customBlocks/Testimonial.astro";
import Podcast from "./customBlocks/Podcast.astro";
import StyledImage from "./customBlocks/StyledImage.astro";
import CaptionedTable from "./tables/CaptionedTable.astro";

export const blockComponents = {
	"coywolf-toc": TableOfContents,
	"coywolf-breadcrumbs": BreadcrumbsBlock,
	code: CodeBlock,
	"coywolf-file": FileCard,
	"coywolf-video": CoywolfVideo,
	"coywolf-review": CoywolfReview,
	"coywolf-note": Note,
	"coywolf-details": Details,
	"coywolf-disclosure": Disclosure,
	"coywolf-quote": Quote,
	"coywolf-testimonial": Testimonial,
	"coywolf-podcast": Podcast,
	"coywolf-image": StyledImage,
};

/** EmDash's table, keyboard-scrollable, with its `caption` (tables imported from WordPress). In `portableTextComponents`. */
export { CaptionedTable };

/** Videos module: the Stream player, for theme code. */
export { CoywolfVideo };
export { hostedPosterImage } from "../videos/poster.js";

/** Breadcrumb trail for theme layouts (Breadcrumb Nav module). */
export { BreadcrumbsComponent as Breadcrumbs };

/**
 * Pagination module (docs/pagination.md): the Pagination nav for archive
 * routes; archivePage reads the page number from a route's path (and says
 * where to redirect); countEntries counts the archive's entries for the last
 * page; pageHref builds a page's URL (for canonicals). lastPage, pageItems,
 * parsePagePath and PAGINATION_CSS are the pieces, for themes that render
 * their own nav or ship the CSS themselves.
 */
export { default as Pagination } from "./pagination/Pagination.astro";
export { archivePage } from "../pagination/pack.js";
export type { ArchivePage, ArchivePageOptions } from "../pagination/pack.js";
export { countEntries } from "../pagination/count.js";
export type { CountFilter, CountOptions } from "../pagination/count.js";
export { PAGE_NUMBER, pageHref, parsePagePath } from "../pagination/urls.js";
export type { PageForm, PageHrefOptions, PagePath, PagePathOptions, PageQuery } from "../pagination/urls.js";
export { lastPage, pageItems } from "../pagination/pages.js";
export type { PageItem, PageLevel } from "../pagination/pages.js";
export { PAGINATION_CSS } from "../pagination/css.js";

/**
 * Pass to <PortableText components={...}> so headings get their anchor ids
 * (Headings & TOC module) and tables are keyboard-scrollable, with their
 * caption. Plugins can't override EmDash's `block` renderer.
 */
export const portableTextComponents = { block: HeadingBlock, type: { table: CaptionedTable } };
/** Search module: the SearchBox component and OR-fallback search for site search pages. */
export { default as SearchBox } from "./search/SearchBox.astro";
export { searchWithFallback } from "../search/query.js";
export type { PackSearchOptions, PackSearchResponse, PackSearchResult } from "../search/query.js";
export { entryUrl, entryUrls, matchEntryPath } from "../core/content-url.js";
export type { EntryRef, MatchedEntry } from "../core/content-url.js";
/** Child Pages: the page tree with nested URLs, the catch-all route's page lookup (flat → nested 301), and nested menu URLs. */
export { isPreviewRequest, loadPageTree, nestMenuUrls, previewedEntry, resolvePagePath } from "../childPages/theme.js";
export type { PagePathMatch, PageTrailItem, PageTree, PageTreeItem } from "../childPages/theme.js";
/**
 * Custom Blocks' Styled image: the block's component, and styledImageAsImage,
 * which turns a block into an EmDash image block (with `className`) for themes
 * that render images with their own component. cssClassNames sanitizes class
 * names the same way.
 */
export { StyledImage };
export { STYLED_IMAGE_TYPE, cssClassNames, styledImageAsImage } from "../customBlocks/styled-image.js";
export type { ImageBlock as StyledImageAsImage } from "../customBlocks/styled-image.js";
/** Reviews module: the review box for theme code, and legacy WordPress review marker attrs → review fields. */
export { Review };
export { reviewFromAttrs } from "../reviews/lib.js";

/**
 * Clean Image URLs module: cleanImageUrl builds resized-image URLs for theme
 * images on the media host (null when the feature is off or there's no media
 * host); originalImageUrl (alias mediaUrl) gives the original file on the
 * media host (falls back to the source).
 */
export { cleanImageUrl, imageDimensions, mediaUrl, originalImageUrl } from "../images/pack.js";
export type { ImageDimensions } from "../images/pack.js";
/**
 * Stored image sizes: imageInfo reads every image of a page in one query
 * (call it once with all of them); responsiveImage (widths) and croppedImage
 * (the site's crops) then give AVIF and WebP srcsets for a <picture>, or null
 * until they exist (fall back to cleanImageUrl). markPendingMedia marks a
 * page that showed a stopgap so it's cached briefly.
 */
export { croppedImage, imageInfo, responsiveImage } from "../images/pack.js";
export type { ImageInfo, ResponsiveImage as ResponsiveImageSources } from "../images/pack.js";
export { markPendingMedia } from "../images/pending.js";
export { default as ResponsiveImage } from "./images/ResponsiveImage.astro";
export { cleanImagePath, mediaFile } from "../images/lib.js";
