# Bitextual

Bitextual takes two translated EPUBs, aligns them at paragraph/chunk level, and
can emit:

- bilingual HTML
- a KOReader-oriented sidecar JSON file
- a bilingual footnote EPUB

This is useful for translated literature and for intermediate-to-advanced
language learning.

![Madame Bovary in French and English, aligned by bitextual](docs/html-output.png)

> **This is a fork** of [wydengyre/bitextual](https://github.com/wydengyre/bitextual).
> It adds the bilingual footnote EPUB and KOReader sidecar
> outputs, better alignment for long novels, and a KOReader plugin. The web version at
> bitextual.net is the original project's.

Footnote EPUBs made by this fork work with
[koreader-vocabanki](https://github.com/anaxonda/koreader-vocabanki), which turns
KOReader dictionary lookups into Anki cards that use the published translation.

You can use Bitextual on the web at [bitextual.net](https://bitextual.net), or
run it locally with Node.js from this repo.

## CLI

HTML output:

```sh
node packages/cli/main.ts --html packages/test/bovary.french.epub packages/test/bovary.english.epub > packages/web/dist/bovary.aligned/index.html
```

KOReader sidecar output:

```sh
node packages/cli/main.ts --sidecar "source.epub" "translation.epub" > "book.bitextual.json"
```

Footnote EPUB output:

```sh
node packages/cli/main.ts --epub "source.epub" "translation.epub" > "book-footnotes.epub"
```

Inline translation:

```sh
node packages/cli/main.ts --inline-epub "source.epub" "translation.epub" > "book-inline.epub"
```

Repair missing source chapter headings and navigation using the translation as
a structural reference:

```sh
node packages/cli/main.ts --repair-epub "source.epub" "translation.epub" > "source-fixed.epub"
```

It preserves the original EPUB package like the other EPUB path, but instead of
footnotes it injects inline translation blocks directly after matched source
blocks. The inserted translation is styled smaller and visually distinct:

- font-size: 0.9em
- italic
- muted color
- slight indent

## Alignment planning

The EPUB and sidecar modes run an alignment planner before paragraph alignment:

1. Match likely corresponding sections by chapter anchors, exact durable titles,
   or cautious spine order when the section counts are the same.
2. Split packed EPUB spine files at chapter headings before matching.
3. When converted source EPUBs have missing chapter headings, align the combined
   source span against the corresponding target chapter range.
4. Align paragraphs only inside matched sections.
5. Skip translations for unmatched sections rather than inserting a likely wrong
   translation.
6. Fall back to full-book global alignment only when no reliable section plan can
   be made.

These modes print a JSON alignment report to stderr, while the generated EPUB or
sidecar still goes to stdout. Redirect stdout as usual:

```sh
node packages/cli/main.ts --epub "source.epub" "translation.epub" > "book-footnotes.epub"
```

The report includes the strategy used, matched/unmatched section counts,
per-section match method and confidence, paragraph count ratios, empty-target
alignment counts, and split/merge diagnostics.

EPUB output modes automatically restore missing visible chapter headings and
EPUB2/EPUB3 navigation entries when an exact target chapter marker is aligned
to a non-empty source paragraph. Ambiguous boundaries are left unchanged.

## EPUB modes

The default `--epub` mode preserves the original EPUB package and injects
translation noterefs without splitting chapters. Translation bodies are stored
in dedicated manifest-only XHTML files outside the reading spine, so they can
open as footnote popups without appearing as normal chapter text.

If you want the experimental split-chapter EPUB mode, opt in explicitly:

```sh
BITEXTUAL_ENABLE_EPUB_SPLIT=1 node packages/cli/main.ts --epub "source.epub" "translation.epub" > "book-footnotes-split.epub"
```

Use the split mode only for testing stability with large books. The default
remains non-split.

## KOReader plugin

The KOReader plugin source lives in:

```text
koreader-plugins/bitextualpopup.koplugin
```

It uses the sidecar JSON path, not the footnote EPUB path.

## Notes

- Alignment is paragraph/chunk based.
- EPUB and sidecar alignment prefers section-local matches to avoid full-book
  drift.
- The footnote EPUB path preserves original assets much better than the older
  text-only rebuild approach.
- The plugin path remains the richer UX for dense bilingual lookup.

This project relies on a WebAssembly fork of
[hunalign](https://github.com/wydengyre/hunalign) for text alignment.
