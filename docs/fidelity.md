# Book fidelity in the web reader

What the web reader (`packages/core/reader.ts`) keeps of a book's own layout,
and how a small test corpus renders. Checked in December 2026 with Chromium,
Firefox and WebKit at 390×844 (touch) and 1280×860, each book served under
the website's Content-Security-Policy: no page errors and no CSP violations in
any of them; pages mode turns pages in all of them.

## What is kept

| Feature | How |
| --- | --- |
| Small pictures in a paragraph (drop caps, symbols, ornaments) | Stay in the text as `<img class="ii">`, sized in em from their pixel size (16 px = 1 em), set by the script (no inline styles under the CSP). A drop cap (class/alt hint such as `dropcap`, `initial`, or a tall picture first in its paragraph) floats left, about three lines high. A picture of a single letter just before a paragraph that starts with the rest of the word (Gutenberg's `<div class="figleft"><img alt="C"></div><p>URIOUSER…`) becomes that paragraph's drop cap. |
| Figures and captions | `<figure>` with `<figcaption>`: from `figcaption`, a caption-class paragraph or span right after the picture, a paragraph right after a picture inside a figure-like container, or the picture's `title`. A translated caption stays a pair (`.pair.cap`, centred, smaller) right under the picture, so it keeps its place, search and reveal. |
| Picture sizes | `width`/`height` from the file's header (PNG, JPEG, GIF, WebP, SVG) or the book's attributes; shown at natural size, never upscaled, `max-width:100%`, `max-height:70vh` (pages mode: the page height). |
| Large pictures | In the website's worker, pictures over 1600 px on the long side or 400 KB are redrawn at 1600 px with `OffscreenCanvas` (JPEG q 0.85; transparent ones WebP where the browser writes it, else PNG), kept only if smaller. Pride and Prejudice (Gutenberg 42671, four 1 MB plates): reader 6.9 MB → 3.0 MB. The command line has no canvas and no native dependencies are added, so it keeps pictures as they are (as before, pictures over 1.5 MB are left out). |
| Inline SVG drawings | Kept as pictures: the drawing, cleaned (no scripts, event handlers, `foreignObject`, links or addresses outside the drawing), as a `data:image/svg+xml` `<img>`, so nothing in it can run; on a light ground for dark themes. SVG pages in the spine work too. |
| Tables | Real `<table>`s with caption, `th`/`td`, `colspan`/`rowspan`, cell alignment and inline emphasis; nothing else of the book's markup. Scroll sideways on phones. In a footnote EPUB each translated cell shows its translation under the original (`.ctgt`). One-cell tables and `role="presentation"` tables (layout only), and tables holding pictures, are read as ordinary text. |
| Lists | Each item is its own block (a pair when translated), its marker kept as a one-item `<ol start=n type>`/`<ul>` in both columns, so numbering follows `start` and `value`; nesting indents (`ld1`–`ld4`). Lists in a `<nav>` have no markers. |
| Verse | Line breaks kept; poems (`z3998:poem`, `poem`, `stanza`, `linegroup`, `verse` classes) get tight line spacing and space between stanzas; indents from classes like `i2`, `indent`, or the book's margins for them, on lines (spans) or line blocks; line numbers (`lnum`) float right. |
| MathML | Passed through with known MathML elements and drawing attributes only; `mfenced`, which browsers no longer draw, becomes `mrow` with `mo` brackets. |
| Ruby | `ruby`, `rb`, `rt`, `rp`, `rtc` kept: furigana above the text. |
| Right to left | `dir="rtl"` on the reader's `<html>` for Arabic, Hebrew, Persian, Urdu… (the toolbar stays left to right); a paragraph's own `lang`/`dir`/`xml:lang` on its source; spans with another language keep it; the translation column gets its own direction. Side by side puts the original on the right. Pages mode and comics turn the other way (left arrow, left tap and swipe right go forward). |
| Vertical writing | Shown horizontally: the book's CSS is not applied, so `writing-mode: vertical-rl` books read as horizontal text with ruby. |
| Publisher styles | The book's style sheets are read for simple `.class` / `tag.class` rules (and `style` attributes); italics, bold, small caps, uppercase, centred and right-aligned text, text indent, left margins, smaller/larger text, drop caps (`::first-letter`) and block quotes become the reader's own classes (`ps-i`, `ps-sc`, `ps-center`, `ps-ml2`, `ps-dc`…). No book CSS reaches the page. Switch: Aa → Publisher styles On/Off (`html[data-ps]`, remembered, on by default; the row shows only for books that have such styles). Scene breaks (`<hr>`) and `* * *` lines are always shown, centred. |
| Fixed layout | Books with `rendition:layout pre-paginated` (comics, picture books): each page's main picture as a page, read-only, opening in pages mode. Facing pages (by `page-spread-left/right`, else after a first page alone) are shown side by side on landscape screens and one at a time on portrait ones; right-to-left books (`page-progression-direction="rtl"`) put the first page on the right. A page without a picture shows its text. Fixed-layout pages inside a reflowable book show their main picture. |

## Corpus

| Book | What's in it | Renders | Remaining issues |
| --- | --- | --- | --- |
| IDPF *Moby-Dick* (EPUB 3) | Novel, extracts with attributions, a few verses | Good | — |
| IDPF *The Waste Land* | Poem as `div` lines in `linegroup`s, line numbers, notes, German lines | Good: stanzas, line numbers right, notes as popups | Long lines don't hang-indent |
| IDPF *A First Course in Linear Algebra* | 10,000 MathML formulas, layout tables | Good (formulas drawn in Chromium, Firefox, WebKit) | Large: 6 MB, ~10 s to build, slow to open in Firefox (as before) |
| IDPF *Le régime anticancer* (Arabic) | RTL text, figures | Good: RTL page, side by side with the original on the right | — |
| IDPF *Kusamakura* (Japanese, vertical) | 4,600 ruby, vertical writing | Good, horizontal: furigana above the text (before: each ruby broke the paragraph, 12,898 → 1,161 paragraphs) | Vertical layout itself is not reproduced (by design). The translator can't read this book (BOM before the XML declaration), so no translated check |
| IDPF *Haruko* (manga, fixed layout, RTL) | Picture pages with spreads | Good: spreads right-to-left on wide screens, single pages on phones | — |
| IDPF *Page blanche* (fixed layout) | Picture pages | Good | — |
| IDPF *SVG in spine* (fixed layout) | SVG pages, an SVG drawing cover | Good (before: an empty reader) | — |
| IDPF *Voyage of Life* (mixed layout) | Fixed-layout painting pages in a reflowable book | Good: each painting page shows its picture | — |
| IDPF *Children's Literature* | Long nested contents lists, poems | Acceptable | In a footnote EPUB, short list items are joined into one passage by the translation step (↔ marks), so their translation is one block |
| IDPF *EPUB 3.0 Specification* | 35 tables, 1,000 list items, code | Good, also translated (cell translations under cells) | — |
| IDPF *Israel sailing* (Hebrew) | RTL, pictures | Good | — |
| Standard Ebooks: Frost, *North of Boston* | Poems as `<p>` with spans and `<br>` | Good | "Split" lines (`p.right span.first-child`, a complex selector) are not right-aligned |
| Standard Ebooks: Dostoevsky, *Notes from Underground* | Endnotes, epigraph, small caps | Good | — |
| Gutenberg 28885, *Alice* (Rackham, EPUB 3) | Drop-cap pictures, figures with captions, plates in layout tables | Good: drop caps in the text, figures with captions | Plates placed in 2-cell layout tables lose their table (shown as figures) |
| Gutenberg 42671, *Pride and Prejudice* (EPUB 3) | Four 1 MB plates | Good; 6.9 MB → 3.0 MB on the website | — |
| Gutenberg 11, *Alice* (EPUB 2, NCX only, no images) | Poems, a table | Good | — |
| *Los detectives salvajes* (footnote EPUB) | Long novel, epigraphs | Good: epigraph indents and small caps now shown | — |

## Timings

*Los detectives salvajes* footnote EPUB (2,480 pairs), on a busy machine
(load average 20–40), interleaved runs:

- `createReaderHtml`: before 1.7–2.2 s, after 1.4–2.1 s (median ~1.9 s both).
- Opening the reader in Chromium with 4× CPU throttling (load event + two
  frames): before 1.7–2.4 s, after 1.7–2.5 s in the same rounds.
- Reader file: 3.560 MB → 3.568 MB.

## Test corpus

Downloaded one at a time, used for the checks above, then deleted.

- https://github.com/IDPF/epub3-samples/releases/tag/20230704: moby-dick,
  wasteland, linear-algebra, regime-anticancer-arabic,
  kusamakura-japanese-vertical-writing, haruko-html-jpeg, page-blanche,
  svg-in-spine, cole-voyage-of-life, childrens-literature, trees,
  epub30-spec, israelsailing (`…/download/20230704/<name>.epub`)
- https://standardebooks.org/ebooks/robert-frost/north-of-boston
- https://standardebooks.org/ebooks/fyodor-dostoevsky/notes-from-underground/constance-garnett
- https://www.gutenberg.org/ebooks/28885.epub3.images
- https://www.gutenberg.org/ebooks/42671.epub3.images
- https://www.gutenberg.org/ebooks/11.epub.noimages

Translated (footnote EPUB) versions for the checks were made with stand-in
translations (`createTranslatedEpub` with made-up text), not a translation
service.
