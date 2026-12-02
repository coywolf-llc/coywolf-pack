// Run: node --test test/ai-image-context.test.mjs
// AI image text with the article an image is used in (as Coywolf SEO's WordPress plugin did): title, the heading
// above the image, and a window of text on each side with the image's place marked.
import "./ts-resolve.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";

const { buildImageContext, CONTEXT_MARKER, CONTEXT_WINDOW_CHARS, localMediaKey } = await import("../src/ai/image-context.ts");
const { imagePrompt } = await import("../src/ai/prompts.ts");

const block = (text, style = "normal") => ({ _type: "block", _key: text.slice(0, 8), style, children: [{ _type: "span", text }] });
const image = (ref, extra = {}) => ({ _type: "image", _key: `i-${ref}`, asset: { _ref: ref, url: `/_emdash/api/media/file/${ref}.jpg` }, ...extra });

test("title, the nearest heading above the image, and the text around its marker", () => {
	const body = [
		block("Intro paragraph."),
		block("Setting up APO", "h2"),
		block("Install the plugin first."),
		image("M1"),
		block("Then turn it on."),
		{ _type: "code", _key: "c", code: "const secret = 1;" },
		block("Later heading", "h2"),
	];
	const out = buildImageContext("Cloudflare APO for WordPress", [body], "M1", null);
	assert.equal(
		out,
		`Article title: Cloudflare APO for WordPress\nSection heading: Setting up APO\n\nIntro paragraph.\nSetting up APO\nInstall the plugin first.\n${CONTEXT_MARKER}\nThen turn it on.\nLater heading`,
	);
	assert.doesNotMatch(out, /secret/, "code blocks aren't sent");
});

test("the window is capped on each side; only the first use is marked; HTML blocks count as text", () => {
	const long = "word ".repeat(600).trim();
	const out = buildImageContext("T", [[block(long), image("M1"), { _type: "htmlBlock", _key: "h", html: "<p>After <strong>this</strong>.</p>" }, image("M1"), block(long)]], "M1", null);
	const [before, after] = out.split(CONTEXT_MARKER);
	assert.ok(before.startsWith("Article title: T\n\n…"), "trimmed before");
	assert.equal([...before.split("\n\n")[1]].length, CONTEXT_WINDOW_CHARS + 1, "900 characters plus the ellipsis");
	assert.ok(after.endsWith("…"));
	assert.ok(after.includes("After this ."), "HTML stripped to text");
	assert.equal(out.split(CONTEXT_MARKER).length, 2, "one marker");
});

test("found by storage key when the block has only a URL; the title alone when the image isn't found", () => {
	const urlOnly = { _type: "image", _key: "u", asset: { url: "/_emdash/api/media/file/01KEY.webp" } };
	assert.match(buildImageContext("T", [[block("Before."), urlOnly]], "M9", "01KEY.webp"), new RegExp(`Before\\.\\n${CONTEXT_MARKER}`));
	assert.equal(buildImageContext("Only the title", [[block("No image here.")]], "M9", null), "Article title: Only the title");
	assert.equal(buildImageContext("", [[block("x")]], "M9", null), "");
});

test("the prompt: article context switches the intro and is appended with the marker rules; none keeps the stand-alone intro", () => {
	const base = { filename: "a.jpg", site: "Coywolf", locale: "en" };
	const without = imagePrompt(base);
	assert.match(without, /you are given no specific post context, so it must stand on its own/);
	assert.doesNotMatch(without, /appears in the article below/);
	const ctx = `Article title: T\n\nBefore.\n${CONTEXT_MARKER}\nAfter.`;
	const withIt = imagePrompt({ ...base, articleContext: ctx });
	assert.match(withIt, /it appears in the article shown below, so make the alternative text and caption fit how it is used there/);
	assert.match(withIt, /The marker «THE IMAGE BEING DESCRIBED» shows exactly where it sits/);
	assert.match(withIt, /never restate or summarize the article text/);
	assert.ok(withIt.endsWith(ctx));
	assert.match(withIt, /Add editorial context a sighted reader would value/);
});

test("URL-only image blocks match by storage key in _ref or url, with a query string or percent-encoding, as EmDash reads them", () => {
	const at = (asset) => buildImageContext("T", [[block("Before."), { _type: "image", _key: "x", asset }]], "M9", "01KEY Ü.webp");
	for (const asset of [{ _ref: "/_emdash/api/media/file/01KEY%20%C3%9C.webp" }, { url: "https://media.example.com/01KEY%20%C3%9C.webp?w=800" }, { src: "/_emdash/api/media/file/01KEY Ü.webp#x" }]) {
		assert.match(at(asset), new RegExp(CONTEXT_MARKER), JSON.stringify(asset));
	}
	assert.equal(at({ url: "/_emdash/api/media/file/OTHER.webp" }), "Article title: T");
});

test("an image nested in another block (a Details body) is found, with the text before it", () => {
	const details = { _type: "coywolf-details", _key: "d", summary: "More", body: [block("Inside the details."), image("M1")] };
	assert.match(buildImageContext("T", [[block("Top."), details]], "M1", null), new RegExp(`Inside the details\\.\\n${CONTEXT_MARKER}`));
});


test("localMediaKey: the storage key of this site's own media file URL only (AI Enrich matches Styled images by it)", () => {
	const site = "https://coywolf.com";
	const cases = [
		["/_emdash/api/media/file/01KEY.webp", site, "01KEY.webp"],
		["/_emdash/api/media/file/01KEY.webp", null, "01KEY.webp"],
		["  /_emdash/api/media/file/01KEY.webp  ", site, "01KEY.webp"],
		["/_emdash/api/media/file/01KEY%20%C3%9C.webp", site, "01KEY Ü.webp"],
		["/_emdash/api/media/file/Photo.JPG?w=800#top", site, "Photo.JPG"],
		["https://coywolf.com/_emdash/api/media/file/01KEY.webp", site, "01KEY.webp"],
		["https://coywolf.com/_emdash/api/media/file/01KEY.webp", "https://coywolf.com/blog/", "01KEY.webp"],
		// Read as a browser requests it.
		["/_emdash/api/media/other/../file/01KEY.webp", site, "01KEY.webp"],
		// Another host, or no site URL to tell: never.
		["https://other.com/_emdash/api/media/file/01KEY.webp", site, null],
		["http://coywolf.com/_emdash/api/media/file/01KEY.webp", site, null],
		["https://user:pw@coywolf.com/_emdash/api/media/file/01KEY.webp", site, null],
		["https://coywolf.com/_emdash/api/media/file/01KEY.webp", null, null],
		["https://coywolf.com/_emdash/api/media/file/01KEY.webp", "not a url", null],
		["//other.com/_emdash/api/media/file/01KEY.webp", site, null],
		["/\\other.com/_emdash/api/media/file/01KEY.webp", site, null],
		["https://other.com/Photo.JPG", site, null],
		["https://media.coywolf.com/01KEY.webp", site, null],
		// Not a file of the library's file route.
		["/_emdash/api/media/asset/01ID/photo.jpg", site, null],
		["/_emdash/api/media/file/a/b.png", site, null],
		["/_emdash/api/media/file/", site, null],
		["/_emdash/api/media/file/%2e%2e", site, null],
		["/_emdash/api/media/file/" + "x".repeat(256), site, null],
		["/images/01KEY.webp", site, null],
		["javascript:alert(1)", site, null],
		["01KEY.webp", site, null],
		["", site, null],
	];
	for (const [url, siteUrl, key] of cases) assert.equal(localMediaKey(url, siteUrl), key, `${url} on ${siteUrl}`);
});

test("localMediaKey: a file on one of the site's own media bases counts too, and only on exactly those (the WordPress Migration's \"Rewrite to media host\" writes them)", () => {
	const site = "https://coywolf.com";
	const bases = ["https://media.coywolf.com", "https://cdn.example.net/files"];
	const cases = [
		// <base>/<key>, as the rewrite tool and EmDash's publicUrl write it.
		["https://media.coywolf.com/01KEY.webp", "01KEY.webp"],
		["  https://media.coywolf.com/01KEY.webp  ", "01KEY.webp"],
		["https://MEDIA.coywolf.com/Photo.JPG?w=800#top", "Photo.JPG"],
		["https://media.coywolf.com/01KEY%20%C3%9C.webp", "01KEY Ü.webp"],
		["https://media.coywolf.com/s/../01KEY.webp", "01KEY.webp"],
		["https://cdn.example.net/files/01KEY.webp", "01KEY.webp"],
		// The file route on the site still counts with bases given.
		["/_emdash/api/media/file/01KEY.webp", "01KEY.webp"],
		["https://coywolf.com/_emdash/api/media/file/01KEY.webp", "01KEY.webp"],
		// A lookalike host.
		["https://media.coywolf.com.evil.com/01KEY.webp", null],
		["https://evil-media.coywolf.com/01KEY.webp", null],
		["https://media.coywolf.co/01KEY.webp", null],
		["https://media.coywolf.com@evil.com/01KEY.webp", null],
		["https://user:pw@media.coywolf.com/01KEY.webp", null],
		["https://evil.com/https://media.coywolf.com/01KEY.webp", null],
		["https://media.coywolf.com:8443/01KEY.webp", null],
		["http://media.coywolf.com/01KEY.webp", null],
		["//media.coywolf.com/01KEY.webp", null],
		// Another site's media host, or the same file name anywhere else.
		["https://media.wellbeing.io/01KEY.webp", null],
		["https://other.com/01KEY.webp", null],
		["https://coywolf.com/01KEY.webp", null],
		// A different path prefix: resized and stored sizes, folders, the base itself, another base's path.
		["https://media.coywolf.com/s/800/01KEY.webp", null],
		["https://media.coywolf.com/v1/01KEY/800.webp", null],
		["https://media.coywolf.com/uploads/01KEY.webp", null],
		["https://media.coywolf.com/", null],
		["https://media.coywolf.com", null],
		["https://media.coywolf.com/..", null],
		["https://media.coywolf.com/" + "x".repeat(256), null],
		["https://media.coywolf.com/_emdash/api/media/file/01KEY.webp", null],
		["https://cdn.example.net/01KEY.webp", null],
		["https://cdn.example.net/filesystem/01KEY.webp", null],
		["https://cdn.example.net/other/01KEY.webp", null],
		["https://cdn.example.net/files/a/01KEY.webp", null],
		["https://cdn.example.net/files/../01KEY.webp", null],
	];
	for (const [url, key] of cases) assert.equal(localMediaKey(url, site, bases), key, url);
	// Without bases, or with ones that aren't plain http(s) bases, a media host URL never counts.
	assert.equal(localMediaKey("https://media.coywolf.com/01KEY.webp", site), null);
	assert.equal(localMediaKey("https://media.coywolf.com/01KEY.webp", site, []), null);
	for (const bad of ["", "media.coywolf.com", "not a url", "ftp://media.coywolf.com", "https://media.coywolf.com/?x=1", "https://user@media.coywolf.com"]) {
		assert.equal(localMediaKey("https://media.coywolf.com/01KEY.webp", site, [bad]), null, `base ${bad}`);
	}
	// A media host URL needs no site URL: the base says whose it is.
	assert.equal(localMediaKey("https://media.coywolf.com/01KEY.webp", null, bases), "01KEY.webp");
	assert.equal(localMediaKey("https://coywolf.com/_emdash/api/media/file/01KEY.webp", null, bases), null);
});

test("a Styled image is found by its storage key, the same key localMediaKey gives", () => {
	const styled = { _type: "coywolf-image", _key: "s", image: "/_emdash/api/media/file/01KEY.webp", alt: "", caption: "Its caption." };
	const key = localMediaKey(styled.image, "https://coywolf.com");
	assert.match(buildImageContext("T", [[block("Before."), styled]], "M9", key), new RegExp(`Before\\.\\n${CONTEXT_MARKER}`));
	assert.equal(buildImageContext("T", [[block("Before."), styled]], "M9", null), "Article title: T", "without the key it can't be pinpointed: the title alone");
});
