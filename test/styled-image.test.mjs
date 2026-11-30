// Run: node --test test/styled-image.test.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import "./ts-resolve.mjs";

const S = await import("../src/customBlocks/styled-image.ts");
const { customBlocksPack } = await import("../src/customBlocks/pack.ts");
const { portableTextToMarkdown } = await import("../src/discovery/markdown.ts");
const { imagesWithoutAlt } = await import("../src/audit/checks.ts");
const { extractLinks, transformLinks } = await import("../src/links/pt.ts");
const { buildImageContext } = await import("../src/ai/image-context.ts");

const SRC = "/_emdash/api/media/file/01ABC.jpg";
const block = (o = {}) => ({ _type: "coywolf-image", _key: "k1", image: SRC, ...o });

test("cssClassNames: split on spaces (or commas), selector-safe names only, no duplicates, at most 10", () => {
	assert.deepEqual(S.cssClassNames("bordered  screenshot\tdark-bg"), ["bordered", "screenshot", "dark-bg"]);
	assert.deepEqual(S.cssClassNames(".bordered, .wide_shot"), ["bordered", "wide_shot"], "leading dots and commas are forgiven");
	assert.deepEqual(S.cssClassNames('ok bad"x <script> a:b a.b a{} ok'), ["ok"], "a name with any other character is dropped whole");
	assert.deepEqual(S.cssClassNames(Array.from({ length: 12 }, (_, i) => `c${i}`).join(" ")), Array.from({ length: S.MAX_CLASSES }, (_, i) => `c${i}`));
	assert.deepEqual(S.cssClassNames(`${"a".repeat(65)} b`), ["b"]);
	assert.deepEqual(S.cssClassNames("9x -1abc --x -x _y a-1"), ["-x", "_y", "a-1"], "a name must start like a CSS identifier");
	assert.deepEqual(S.cssClassNames(""), []);
	assert.deepEqual(S.cssClassNames(null), []);
	assert.deepEqual(S.cssClassNames(["a"]), []);
});

test("imageLinkUrl: http(s), site-relative and #anchors; nothing else", () => {
	assert.equal(S.imageLinkUrl(" https://example.com/a?b=1 "), "https://example.com/a?b=1");
	assert.equal(S.imageLinkUrl("/guides/x/"), "/guides/x/");
	assert.equal(S.imageLinkUrl("#setup"), "#setup");
	for (const bad of ["javascript:alert(1)", "java\tscript:alert(1)", "&#x6a;avascript:alert(1)", "//evil.example/x", "/\\evil.example/x", "&#47;&#47;evil.example", "data:text/html,x", "mailto:a@b.c", "#", "a b", 5, null]) {
		assert.equal(S.imageLinkUrl(bad), "", String(bad));
	}
});

test("URLs are kept as typed: entity-like query parameters aren't decoded", () => {
	assert.equal(S.imageLinkUrl("https://example.com/story?utm=1&amp=1"), "https://example.com/story?utm=1&amp=1");
	assert.equal(S.imageLinkUrl("/a/?x=1&lt=5&gt=2"), "/a/?x=1&lt=5&gt=2");
	assert.equal(S.normalizeStyledImage(block({ image: "https://cdn.example.com/a.png?w=1&amp=2" })).src, "https://cdn.example.com/a.png?w=1&amp=2");
});

test("normalizeStyledImage: fields cleaned; alignment and width checked; new tab only for a real link", () => {
	const s = S.normalizeStyledImage(
		block({ alt: "  A  chart\n", caption: " Fig. 1 ", className: "bordered x", alignment: "right", displayWidth: "320.4", link: "https://example.com", linkBlank: true }),
	);
	assert.deepEqual(s, { src: SRC, alt: "A chart", caption: "Fig. 1", classes: ["bordered", "x"], alignment: "right", displayWidth: 320, link: "https://example.com", linkBlank: true });
	assert.equal(S.normalizeStyledImage(block({ alignment: "none" })).alignment, null);
	assert.equal(S.normalizeStyledImage(block({ alignment: "diagonal" })).alignment, null);
	assert.equal(S.normalizeStyledImage(block({ displayWidth: 0 })).displayWidth, null);
	assert.equal(S.normalizeStyledImage(block({ displayWidth: -5 })).displayWidth, null);
	assert.equal(S.normalizeStyledImage(block({ displayWidth: "" })).displayWidth, null);
	assert.equal(S.normalizeStyledImage(block({ displayWidth: 99999 })).displayWidth, 4000);
	assert.equal(S.normalizeStyledImage(block({ displayWidth: "0x10" })).displayWidth, null);
	assert.equal(S.normalizeStyledImage(block({ displayWidth: "1e3" })).displayWidth, null);
	assert.equal(S.normalizeStyledImage(block({ linkBlank: true })).linkBlank, false, "no link, no new tab");
	assert.equal(S.normalizeStyledImage(block({ link: "#top", linkBlank: true })).linkBlank, false, "an on-page jump never opens a tab");
	assert.equal(S.normalizeStyledImage(block({ image: "javascript:alert(1)" })).src, "");
	assert.equal(S.normalizeStyledImage(block({ image: "https://cdn.example.com/a.png" })).src, "https://cdn.example.com/a.png");
});

test("styledImageAsImage: an EmDash image block with className, ready for a theme's image component", () => {
	assert.deepEqual(S.styledImageAsImage(block({ alt: "A", caption: "C", className: "b  a b", alignment: "center", displayWidth: 300, link: "/x/", linkBlank: true })), {
		_type: "image",
		_key: "k1",
		asset: { _ref: SRC, url: SRC },
		alt: "A",
		caption: "C",
		alignment: "center",
		displayWidth: 300,
		link: { href: "/x/", blank: true },
		className: "b a",
	});
	assert.deepEqual(S.styledImageAsImage(block()), { _type: "image", _key: "k1", asset: { _ref: SRC, url: SRC } }, "empty fields are left out");
	assert.deepEqual(S.styledImageAsImage(block({ link: "/x/" })).link, { href: "/x/" });
	assert.equal(S.styledImageAsImage(block({ image: "" })), null, "no image, nothing to render");
	assert.equal(S.styledImageAsImage(null), null);
});

test("figure classes: EmDash's image classes, the block's, then the editor's", () => {
	assert.equal(S.styledImageFigureClasses(S.normalizeStyledImage(block({ className: "bordered dark", alignment: "left" }))), "emdash-image cw-styled-image emdash-image--align-left bordered dark");
	assert.equal(S.styledImageFigureClasses(S.normalizeStyledImage(block())), "emdash-image cw-styled-image");
});

test("the default CSS has zero specificity, so the theme's rules win", () => {
	for (const rule of S.STYLED_IMAGE_CSS.replace(/@media[^{]*\{/, "").split("}")) {
		const selector = rule.split("{")[0].trim();
		if (selector) assert.match(selector, /^:where\(/, selector);
	}
});

test("the block's fields are the ones normalizeStyledImage reads, and its alignments match", () => {
	const def = customBlocksPack().portableTextBlocks.find((b) => b.type === S.STYLED_IMAGE_TYPE);
	assert.ok(def, "registered");
	assert.equal(def.label, "Styled image");
	assert.deepEqual(def.fields.map((f) => f.action_id), ["image", "alt", "caption", "className", "alignment", "displayWidth", "link", "linkBlank"]);
	assert.equal(def.fields[0].type, "media_picker");
	assert.deepEqual(def.fields.find((f) => f.action_id === "alignment").options.map((o) => o.value), ["none", ...S.IMAGE_ALIGNMENTS]);
	const width = def.fields.find((f) => f.action_id === "displayWidth");
	assert.equal(width.type, "number_input");
	assert.equal(S.normalizeStyledImage(block({ displayWidth: width.max + 1 })).displayWidth, width.max);
});

test("the Astro entry renders coywolf-image with StyledImage and exports the theme helpers", () => {
	const entry = readFileSync(new URL("../src/astro/index.ts", import.meta.url), "utf8");
	assert.match(entry, /"coywolf-image": StyledImage,/);
	assert.match(entry, /export \{ STYLED_IMAGE_TYPE, cssClassNames, styledImageAsImage \} from "\.\.\/customBlocks\/styled-image\.js";/);
	const component = readFileSync(new URL("../src/astro/customBlocks/StyledImage.astro", import.meta.url), "utf8");
	assert.match(component, /siteFeatureOn\("customBlocks\.image"\)/, "renders nothing when switched off");
	assert.doesNotMatch(component, /from "emdash\/ui"/, "no static emdash/ui import (the block components import cycle)");
});

test("Markdown versions and email drafts: written as the image it shows", () => {
	assert.equal(portableTextToMarkdown([block({ alt: "A [chart]", caption: "Fig. 1", link: "https://example.com/" })]), `[![A \\[chart\\]](${SRC})](https://example.com/)\n\n_Fig. 1_`);
	assert.equal(portableTextToMarkdown([block({ image: "" })]), "", "no image, nothing written");
	// A caller's image hook (Buttondown Drafts resizes images for email) applies to it too.
	assert.equal(portableTextToMarkdown([block({ alt: "A" })], { image: (url) => `https://media.example.com${url}` }), `![A](https://media.example.com${SRC})`);
});

test("content audit: a Styled image without alt text counts as missing it (only one the page shows)", () => {
	assert.equal(imagesWithoutAlt([block(), block({ alt: "Has alt" }), block({ image: "", alt: "" }), block({ image: "//cdn.example/x.png" })]), 1);
});

test("link tools: a Styled image's link is found as an image link, replaced and removed", () => {
	const value = [block({ link: "https://old.example/a", linkBlank: true })];
	assert.deepEqual(extractLinks(value), [{ href: "https://old.example/a", kind: "image", anchor: "" }]);
	const replaced = transformLinks(value, (h) => h === "https://old.example/a", { type: "replace", to: "https://new.example/a" });
	assert.equal(replaced.value[0].link, "https://new.example/a");
	const removed = transformLinks(value, (h) => h === "https://old.example/a", { type: "unlink" });
	assert.equal(removed.value[0].link, undefined);
	assert.equal(removed.value[0].linkBlank, undefined, "the new-tab switch goes with the link");
	assert.equal(removed.value[0].image, SRC, "the image stays");
});

test("AI image context: a Styled image showing the media item is where the context centers", () => {
	const fields = [[
		{ _type: "block", _key: "a", style: "normal", children: [{ _type: "span", text: "Before the image." }], markDefs: [] },
		block(),
		{ _type: "block", _key: "b", style: "normal", children: [{ _type: "span", text: "After the image." }], markDefs: [] },
	]];
	const found = buildImageContext("Title", fields, "01ABC", "01ABC.jpg");
	const other = buildImageContext("Title", fields, "01XYZ", "01XYZ.jpg");
	assert.notDeepEqual(found, other);
	assert.match(JSON.stringify(found), /Before the image[\s\S]*After the image/);
	// Another Styled image adds only its caption: no classes, link or URL in the context.
	const withOther = buildImageContext("Title", [[block({ _key: "o", image: "/_emdash/api/media/file/01OTHER.jpg", className: "bordered screenshot", caption: "The other one", link: "https://x.example/ y" }), ...fields[0]]], "01ABC", "01ABC.jpg");
	assert.match(withOther, /The other one/);
	assert.doesNotMatch(withOther, /bordered|x\.example|01OTHER/);
});
