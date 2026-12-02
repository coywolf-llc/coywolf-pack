# Custom Blocks

[Coywolf Pack documentation](README.md) · [Getting started](../README.md#getting-started)

Seven editor blocks (slash menu → Content, and Styled image under Media), each with its own switch, named after Coywolf's WordPress plugin, Custom Blocks. They're server-rendered plain HTML with no script, accessible (landmarks with names, native disclosure widgets, real quotations), and share one small stylesheet (under 5 KB) inlined once per page before the first block (the Styled image has its own, smaller one). They're rendered by the pack's components rather than stored as HTML, so EmDash's HTML sanitizer doesn't strip `<details>`, `<summary>`, `<aside>` or `<figure>`.

| Feature | Default | Block | Fields |
| --- | --- | --- | --- |
| `customBlocks` | off | (module switch; the Custom Blocks page) | |
| `customBlocks.note` | off | **Note**: a callout in an `<aside>` labeled by its title | Kind (Note, Editor's note, Tip, Warning), title (empty = the kind's name), hide title, title style (bold text or an H2–H4), text |
| `customBlocks.details` | off | **Details**: native `<details>`/`<summary>` | Style (Details, or Transcript: the hidden text sits in a tinted panel), summary (default "Details" / "Read the transcript"), hidden text, open when the page loads |
| `customBlocks.disclosure` | off | **Affiliate disclosure**: small, muted text in an `<aside>` labeled "Affiliate disclosure" | Disclosure (Affiliate links or Amazon Associates), wording for this page (optional; empty uses the site's) |
| `customBlocks.quote` | off | **Quote**: `<figure><blockquote cite>…</blockquote><figcaption><cite>…</cite></figcaption></figure>` | Quote, who said it, source URL (the `cite` attribute) |
| `customBlocks.testimonial` | off | **Testimonial**: `<figure><blockquote>…</blockquote><figcaption>` photo, name, title `</figcaption></figure>`; the quote sits in a speech bubble with the person below it | What they said, name, title, photo (media library), link for the name (e.g. a social profile), link for the title (e.g. their company) |
| `customBlocks.podcast` | off | **Podcast links**: a `<section>` labeled by its heading, with a list of links named by service (Apple Podcasts, Spotify, YouTube, Amazon Music, Overcast, Pocket Casts, RSS feed), each with a small line icon | Links (the site's podcast from the Custom Blocks page, or only this block's), heading (empty = the site's), a link per service |
| `customBlocks.image` | off | **Styled image**: an image in a `<figure>` with your CSS classes on it, for the theme to style (see [Styled image](#styled-image)) | Image (media library), alt text, caption, CSS classes, alignment (None, Left, Center, Right, Wide, Full), width in pixels, link, open the link in a new tab |

**Text fields** are plain text: a blank line starts a new paragraph, a single line break is a line break, `[link text](https://…)` is a link and `**text**` is bold. Simple HTML works too, so imported WordPress content keeps its exact markup: links (`href`, `title`, `rel` limited to `nofollow`, `sponsored`, `ugc` and the like), bold, italics, `<code>`, `<abbr title>`, `<q cite>`, `<mark>`, `<sub>`/`<sup>`, lists, paragraphs, H2–H6, `<figure>` and `<img>`, and text styling in `style` (color, font size and weight, …). Everything else is dropped (its text stays), links are limited to http(s), mailto, tel and site-relative URLs, and tags left open are closed, so a block can't break the page around it. Titles, summaries and citations are one line (no paragraphs or block tags). A testimonial's name and title are plain text.

**Testimonials** have no schema: Google doesn't show review rich results for reviews a site collects and shows about itself, and a testimonial has no rating. The photo's alt text is empty because the name right next to it says who it is.

**Custom Blocks page** (**Content Tools → Custom Blocks**): the site's disclosure wording for affiliate links and for Amazon Associates (Amazon requires "As an Amazon Associate I earn from qualifying purchases."), an optional disclosure page linked after it ("Learn more" by default); the podcast's links (one per service; empty ones are left out), heading ("Subscribe to the podcast" by default), heading style (H2–H4 or bold text) and whether to show icons; and live previews of every block. A Podcast links block with no links shows nothing.

**Styling**: colors are mixed from the theme's text color (`currentColor`), so the blocks follow light and dark themes; notes add a hue per kind, a little stronger in dark mode. Override with the theme's CSS: `--cw-note-accent` on `.cw-note` (or `.cw-note--tip`, …), and the classes `.cw-note`, `__title`, `__body`; `.cw-details`, `--transcript`, `__summary`, `__body`; `.cw-disclosure`, `__text`, `__link`; `.cw-quote`, `__text`, `__caption`; `.cw-testimonial`, `__quote`, `__person`, `__photo`, `__name`, `__title`; `.cw-podcast`, `__title`, `__links`, `__link` (and `--apple`, `--spotify`, … per service), `__icon`.

**Renamed in 0.12.0**: this module was called Content Blocks. Its page moved from `/content-blocks` to `/custom-blocks` (the old address still opens it), and its feature ids from `contentBlocks*` to `customBlocks*`; saved switches carry over, and the block types (`coywolf-note`, `coywolf-details`, `coywolf-disclosure`, `coywolf-quote`) and the saved disclosure wording are unchanged.

`customBlocks: false` leaves the module out (`contentBlocks: false` still works).

## Styled image

EmDash's own image block has no field for CSS classes, and a plugin can't add one: its Image settings panel is fixed, and saving a post drops any image field EmDash doesn't know. WordPress has one as **Additional CSS class(es)**, and themes use it to style one image differently from the rest (a bordered screenshot, a diagram that shouldn't stretch, a logo on a dark background). The Styled image block is that image, with the classes. Use it only for images that need a class; EmDash's own image block is still the right choice for the rest. The proposal to add classes to EmDash's image block is [emdash-cms/emdash#3871](https://github.com/emdash-cms/emdash/discussions/3871).

**CSS classes**: separate them with spaces (commas and a leading dot are forgiven, so `.bordered, .dark` works). A name starts with a letter or an underscore (after an optional hyphen) and continues with letters, digits, hyphens and underscores, so it works as written in a CSS selector; any other name is dropped, as are repeats, and at most 10 are kept.

**On the page**:

```html
<figure class="emdash-image cw-styled-image emdash-image--align-right bordered dark">
  <a href="…"><picture>…<img …></picture></a>
  <figcaption>…</figcaption>
</figure>
```

- Your classes go on the `<figure>`, as WordPress does and as #3871 proposes for EmDash, so theme CSS written for them keeps working if the images are later converted to EmDash images with classes. Style them in the theme's stylesheet: `.bordered img { border: 1px solid; }`, `.dark { background: #111; }`.
- The figure also has EmDash's own image classes (`emdash-image`, and `emdash-image--align-<alignment>` when an alignment is set), so the theme's CSS for images applies too, and `cw-styled-image`. EmDash's default image styles (spacing, the caption, alignment) come with it, at zero specificity, so any theme rule wins.
- The image is the media library's stored sizes as a `<picture>` (AVIF, then WebP), or sizes from the media host, as [`ResponsiveImage`](images.md) makes them, with the image's width and height. With a width set, the image is shown at that width (never wider than its column), and the sizes offered still come from the image's own width. It loads lazily, unless it's the page's priority image (`Astro.locals.coywolfPriorityKey`, set to the block's key): a theme that picks the first image of an article for it should count `coywolf-image` blocks too, and include their `image` URLs in its `imageInfo` prefetch.
- Alt text empty means the image is decorative (`alt=""`). The content audit reports Styled images without alt text, like other images. The AI Enrich button proposes alt text for a Styled image without any, as for other images: to keep a decorative one empty, dismiss that image's suggestion on the AI page, and AI Enrich leaves it alone while its media library item has no alt text either.
- A link opens in the same tab unless "Open the link in a new tab" is on. A `#heading` link never opens a new tab.
- Switched off, the block renders nothing, like the other Custom Blocks.

**Themes with their own image component** can render Styled images with it, so they look exactly like the site's other images. `styledImageAsImage(node)` (from `@coywolf/emdash/astro`) turns a block into an EmDash image block (`asset`, `alt`, `caption`, `alignment`, `displayWidth`, `link`) with a `className` field, or null when it has no image:

```astro
---
// src/components/blocks/StyledArticleImage.astro
import { styledImageAsImage } from "@coywolf/emdash/astro";
import ArticleImage from "./ArticleImage.astro";
const image = styledImageAsImage(Astro.props.node);
---
{image && <ArticleImage node={image} />}
```

Then add it to the theme's Portable Text types next to its image component (`{ image: ArticleImage, "coywolf-image": StyledArticleImage }`), and have the image component put `node.className` on its `<figure>`. A theme's types override the pack's, and its component renders whether or not the switch is on. The block has no width and height of the image itself (the media picker stores only its URL), so the image component looks them up (`imageDimensions` or `imageInfo`) if it needs them.

**Elsewhere in the pack**: Markdown versions of pages and Buttondown email drafts show a Styled image as an image (with its alt text, link and caption; classes only style the page). Link tools find, change and remove its link like an image's (removing it also turns off "Open the link in a new tab"). Since 0.54.0 the [AI Enrich button](ai.md#ai-enrich-button) fills a Styled image's empty alt text and caption like any other image's, when its image is a file in the site's media library (its URL on the site or on the site's own media host). These follow the content, not the switch: with the switch off, the page shows nothing but the Markdown version still shows the image. Not yet: EmDash's media library doesn't count a Styled image as a use of its image (the media picker stores only the file's URL; the same goes for a Testimonial's photo), so check before deleting media the library calls unused.

**Converting to EmDash images later**: the block keeps everything EmDash's image block does, with the same names, and `styledImageAsImage` is the conversion of one block. If EmDash adds classes to its image block, a script can swap every Styled image for an EmDash image, adding each image's width and height from the media library (EmDash's renderer needs them to apply a display width), and saving each entry as a normal revision.
