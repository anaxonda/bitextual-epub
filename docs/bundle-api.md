# bitextual.js: the browser bundle

Everything the website does, as one ES module for other web pages to use
(such as [epub-tools](https://github.com/anaxonda/epub-tools)): describe a
book, pair it with its published translation, machine-translate it, convert
between layouts, make the web reader, and keep books in IndexedDB.

It is published with the website:

    https://anaxonda.github.io/bitextual-epub/lib/bitextual.js
    https://anaxonda.github.io/bitextual-epub/lib/hunalign.wasm
    https://anaxonda.github.io/bitextual-epub/lib/dictionaries/*.dic

`npm run build -w packages/web` writes the same files to
`packages/web/dist/lib/`. Copy the whole folder to host it yourself: the
bundle finds `hunalign.wasm` and the word lists beside itself
(`new URL("./…", import.meta.url)`), and fetches a word list only when
pairing books in that language pair.

- One ES module (about 760 KB minified, 250 KB gzipped). It does nothing on
  import and touches no DOM, so it runs on the page or in a module Worker
  (`new Worker(url, { type: "module" })`). For long books, call it from a
  Worker so the page stays responsive.
- EPUBs go in as `Uint8Array` or `ArrayBuffer` and come out as `Uint8Array`;
  the web reader is an HTML string.
- Keys are passed in with each call and sent only to the chosen provider.
  The bundle stores no keys.
- Text leaves the browser only for the translation provider you choose.

## Example

```js
import * as bitextual from "https://anaxonda.github.io/bitextual-epub/lib/bitextual.js";

const original = new Uint8Array(await originalFile.arrayBuffer());
const translation = new Uint8Array(await translationFile.arrayBuffer());

const info = await bitextual.describeEpub(original);
// { title: "Madame Bovary", author: "Gustave Flaubert", language: "fr",
//   kind: "plain", chapters: [{ number: 1, title: "…", paragraphs: 61 }, …] }

const controller = new AbortController();
try {
	// with a published translation: free, all in the browser
	const book = await bitextual.pair(original, translation, {
		onProgress: (done, total, message) => console.log(message, done, total),
		onReport: (lines) => console.log(lines.join("\n")),
		signal: controller.signal,
	});

	// or a machine translation of the first two chapters
	const machine = await bitextual.translate(original, {
		provider: "openrouter",
		key: myKey,
		targetLanguage: "English",
		chapters: [1, 2],
		signal: controller.signal,
	});

	const html = await bitextual.readerHtml(book); // the web reader
	const inline = await bitextual.convert(book, { to: "inline" });
	const id = await bitextual.library.put({
		title: info.title,
		master: book,
		original,
	});
} catch (error) {
	// error.message is plain words for people; error.code says what kind
	if (error.code === "key") askForKey();
	else if (error.code !== "cancelled") show(error.message);
}
```

## Errors

Every call rejects with a `BitextualError` (exported): an `Error` whose
`message` can be shown as it is, and a `code` for the kinds a caller handles:

| code | meaning |
|---|---|
| `"drm"` | the EPUB is DRM-protected and can't be read |
| `"key"` | the provider refused the key, or none was given |
| `"credit"` | the key is out of credit or over its limit |
| `"rate-limit"` | the provider is limiting requests (Google's free endpoint); try later: finished batches are cached |
| `"cancelled"` | the call's `signal` was aborted |
| `"network"` | the provider couldn't be reached |
| `"format"` | not an EPUB (or web reader, or saved library) |

Other failures have no code.

## API

Types below are TypeScript; `Bytes` is `Uint8Array | ArrayBuffer`.

### `version: string`

The git commit the bundle was built from.

### `describe()`

`{ name, version, homepage, docs, functions: [{ name, summary, options }] }`,
for an About page.

### `describeEpub(book: Bytes | string): Promise<BookDescription>`

```ts
type BookDescription = {
	title: string;
	author: string;
	language: string; // "fr"
	chapters: { number: number; title: string; paragraphs: number }[];
	kind: "plain" | "footnote" | "inline" | "reader-html";
	translationLanguage?: string; // for a bilingual book
	machine?: boolean; // some translations are machine-made
};
```

Accepts any EPUB or a web reader's HTML (its chapters are then the reader's
sections, numbered as `convert`'s `chapters` option takes them, and
`translationLanguage` is set for a bilingual reader). Throws `drm`,
`format`.

### Long calls

`pair` and `translate` take these as well:

```ts
type RunOptions = {
	onProgress?(done: number, total: number, message: string, dollars?: number): void;
	signal?: AbortSignal;
	onReport?(lines: string[]): void; // what was done, in sentences
};
```

`done`/`total` are paragraphs while translating and 0/0 for steps that can't
be counted; `dollars` is the cost so far where the provider reports it
(OpenRouter).

### `pair(original: Bytes, translation: Bytes, options?): Promise<Uint8Array>`

The original aligned with its published translation (hunalign in
WebAssembly, helped by word lists for English with French, German,
Italian, Spanish and Turkish, and Spanish with French and German) into a
footnote EPUB: each paragraph followed by a ↔ link to its translation.

```ts
type PairOptions = RunOptions & {
	repair?: boolean; // restore chapter headings from the translation (true)
	fillGaps?: "none" | "notes" | "passages" | "all"; // machine-translate what the translation lacks ("none")
	translator?: TranslatorOptions; // needed for fillGaps
	paragraphBreaks?: "lines" | "slash" | "none"; // how a translation's paragraphs are separated ("lines")
	assetsUrl?: string | URL; // where dictionaries/ is; the bundle's folder by default
};
```

### `translate(original: Bytes, options): Promise<Uint8Array>`

A machine translation, as a footnote EPUB whose translations are marked as
machine-made.

```ts
type TranslatorOptions = {
	provider: "google" | "openrouter" | "openai" | "compatible" | "deepl";
	key?: string; // openrouter, openai, deepl; optional for compatible
	model?: string; // openrouter "openai/gpt-6-luna", openai "gpt-6-luna" by default
	baseUrl?: string; // compatible: e.g. "http://localhost:11434/v1"
	cache?: boolean | Map<string, BatchResult>; // reuse finished batches (true: IndexedDB)
	fetch?: typeof fetch; // used for the provider's requests instead of the global fetch
	appName?: string; // OpenRouter's X-Title ("bitextual-epub")
	appUrl?: string; // OpenRouter's HTTP-Referer (the page's address)
};
type TranslateOptions = TranslatorOptions & RunOptions & {
	targetLanguage: string; // "English" or "en"
	chapters?: number[]; // from describeEpub; all by default
	limit?: number; // only the first N paragraphs, to try a model
	glossary?: string | { source: string; target: string }[]; // "source = target" lines
};
```

- `google`: Google Translate's free web endpoint. No key and no cost, but
  it is unofficial and rate-limited: fine for articles and short books. A
  whole novel may hit the limit (`rate-limit`); run it again later and the
  cache carries on.
- `openrouter`, `openai`: chat models, with a running summary and glossary
  for consistency across the book.
- `compatible`: any OpenAI-compatible server (Ollama, LM Studio, vLLM). The
  server has to allow the page's origin (CORS).
- `deepl`: DeepL's API refuses requests from web pages, so pass a `fetch`
  that goes through your own proxy.

With `cache: true` (the default) finished batches are kept in IndexedDB
(the library's database), so a stopped or failed run resumes for free.

### `estimate(original: Bytes, options?): Promise<Estimate>`

```ts
type EstimateOptions = {
	chapters?: number[];
	limit?: number;
	provider?: Provider; // "google" gives dollars: 0
	prices?: { input: number; output: number }; // US dollars per token
};
type Estimate = {
	paragraphs: number;
	characters: number;
	requests: number;
	inputTokens: number;
	outputTokens: number;
	minutes: number;
	dollars?: number; // with prices
};
```

### `convert(book: Bytes | string, options): Promise<Uint8Array | string>`

```ts
type ConvertOptions = {
	to: "footnote" | "inline" | "plain" | "translation" | "reader-html";
	paragraphBreaks?: "lines" | "slash" | "none";
	chapters?: number[]; // only these, numbered as describeEpub lists them
	keepUntranslated?: boolean; // "translation": keep paragraphs without one, in the original
	translationTitle?: string; // "translation": the book's title
	banner?: { text: string; href: string }; // reader-html
	resizeImage?: ResizeImage | false; // reader-html
	bookId?: string; // reader-html, see readerHtml
	back?: boolean; // reader-html, see readerHtml
	download?: boolean | ReaderDownloadMenu; // reader-html, see readerHtml
	autoHide?: boolean; // reader-html, see readerHtml
	fullscreen?: boolean; // reader-html, see readerHtml
};
```

Any layout to any other: `plain` removes the translations (the original
book); `translation` is the translation alone, as a book of its own;
`reader-html` returns a string, the others EPUB bytes. A plain book can
become `plain` or `reader-html`.

- **From a web reader.** A reader `.html` made by this bundle (or the CLI)
  holds every paragraph pair, the chapters, the pictures and the title and
  author, so it becomes any EPUB again: `footnote`, `inline`, `plain`
  (the original) and `translation`. `reader-html` brings it up to date (and
  with `chapters`, keeps only those).
- **The translation alone** (`to: "translation"`): the same chapters,
  headings and pictures, each paragraph replaced by its translation, with
  `dc:language` the translation's and a new identifier. Paragraphs without
  a translation are left out, or with `keepUntranslated: true` kept in the
  original language. Its title: `translationTitle`, else the translation's
  own title when the book was made by `pair` (kept in the EPUB as
  `<meta name="bitextual:translation-title">`), else the original title
  with the language after it, "Madame Bovary (English)". With
  `paragraphBreaks: "lines"` a translation of several paragraphs is several
  paragraphs again.
- **Some chapters** (`chapters: [3, 4, 5]`): the chapter numbers
  `describeEpub` gives (for a plain or bilingual EPUB, its table of
  contents, as `translate`'s `chapters`; for a reader, its sections).
  Pages with nothing left are dropped from the book, its contents and its
  spine. Throws `format` when none of them is in the book.

### `takeApart(book: Bytes | string, options?): Promise<{ original: Uint8Array; translation: Uint8Array }>`

A bilingual book (footnote or inline EPUB made by this tool, or a web
reader) as its two books: `convert(book, { to: "plain" })` and
`convert(book, { to: "translation" })`, with the same `chapters`,
`keepUntranslated`, `translationTitle` and `paragraphBreaks` options.
Throws `format` for a book without translations.

### `readerHtml(book: Bytes | string, options?): Promise<string>`

The web reader: one self-contained HTML file with the book, its
translations a tap away, pictures, and a reading position kept in
`localStorage`. Same as `convert(book, { to: "reader-html" })`.

- `banner`: a line under the toolbar linking somewhere.
- `resizeImage`: large pictures are made smaller with `OffscreenCanvas`
  where there is one; pass `false` to keep them, or your own function
  `(bytes, type, maxSide) => Promise<{ bytes, type } | undefined>`.
- `bookId`: keep the reading position under this id (a saved book's), as
  `data-book-id` on the reader's `<html>`. The reader then opens where it
  was left whatever page shows it, and `library.list()` /
  `readingPosition(id)` say where that is. Without it the position is
  kept under the file's name and title.
- `back: true`: a "←" button (`aria-label="Back"`) at the start of the
  reader's toolbar that calls `parent.postMessage("close", "*")`, for a
  page that shows the reader in a frame and closes it on that message.
  Escape is left to the reader (it closes its own panels).
- `download: true` or `download: { formats: [...], chapters?, anki? }`: a
  "Download ▾" menu in the toolbar, after the back button (on narrow
  screens just "⤓ ▾"), for a reader shown in a frame. The reader makes no
  files there: choosing an item calls

  ```js
  parent.postMessage({ type: "download", format, paragraphBreaks, chapters }, "*")
  ```

  and the page makes it. `paragraphBreaks` is the reader's current ¶
  setting (`"lines"`, `"slash"` or `"none"`), for the inline and
  translation EPUBs. `chapters` is there only when the reader chose some
  chapters ("Only some chapters…", a checklist; Shift-click ticks a
  range): the reader's section numbers, so make that file from the
  reader's HTML, `convert(readerHtml, { to: format, chapters,
  paragraphBreaks })` (for `"original"` the reader asks for no chapters).
  The formats, in the menu's order:

  | `format`        | item                                   |
  | --------------- | -------------------------------------- |
  | `"footnote"`    | EPUB, translations as popup notes      |
  | `"inline"`      | EPUB, translation under each paragraph |
  | `"plain"`       | EPUB, original only (just "EPUB" for a book without translations) |
  | `"translation"` | EPUB, translation only                 |
  | `"reader-html"` | Web page (.html)                       |
  | `"pdf"`         | PDF                                    |
  | `"original"`    | Original file                          |

  `true` lists them all, with "Only some chapters…"; `{ formats }` only the
  ones the page can provide, `chapters: true` adds the checklist, and
  `anki: true` adds an "Anki deck" button to the looked-up words, which
  posts `{ type: "export-words", format: "apkg" }` (make it with
  `exportWords(readerNotes(id).words, { format: "apkg" })`). A book
  without translations never lists `"footnote"`, `"inline"` or
  `"translation"`. Check `event.source` is your frame's window before
  acting on a message.

  A reader opened on its own (a downloaded `.html`, not in a frame) always
  has the menu and makes the files itself, offline: every EPUB above (all
  chapters or some), the web page again, and "PDF (print)".
- `autoHide: false`: keep the toolbar in view. By default it slides away
  while reading (scrolling down, turning a page) and comes back on
  scrolling up, a tap in the middle of the page, the pointer at the top or
  Tab; a thin progress line stays. The reader's Aa panel has the same
  choice ("Toolbar: Auto-hide / Always"), kept per browser.
- `fullscreen: false`: no full-screen button. By default "⛶" (and F)
  puts the reader full screen where the browser allows it (not iPhone
  Safari; the button is hidden there). A frame needs
  `<iframe allow="fullscreen">`. The reader keeps clear of a phone's notch
  and rounded corners (`viewport-fit=cover` and safe-area insets).

The reader also keeps, per book (under `bookId`, or the file's name and
title): highlights and notes (select text, then Highlight or Note…; listed
under Contents → Highlights, or H), the words and passages looked up
(definitions and selection translations, with the sentence, the
published translation of the paragraph, the chapter; Contents →
Looked-up words, or W; exported as CSV, or as an Anki deck from a page
that offers it), and in "Tap to reveal" which translations are shown
("Show chapter" / "Hide all" in the Aa panel). `?` lists the keys.

### `readerCsp: { scripts: string[]; styles: string[] }`

The reader has one inline `<script>` and one inline `<style>`, the same
for every book and every option. A reader opened in a frame from a
`blob:` address runs under the Content-Security-Policy of the page that
made it, so that policy must allow them; `readerCsp` holds their hashes,
computed when the bundle is built:

```js
const csp = [
	`script-src 'self' ${bitextual.readerCsp.scripts.join(" ")}`,
	`style-src 'self' ${bitextual.readerCsp.styles.join(" ")}`,
	"img-src 'self' data: blob:",
	"frame-src blob:",
].join("; ");
// { scripts: ["'sha256-…'"], styles: ["'sha256-…'"] }
```

The reader has no inline event handlers or `style` attributes. They can
change when the bundle does, so read them from the bundle you load.

### `readerNotes(id: string): { highlights: Highlight[]; words: LookedUpWord[] }`

The highlights and looked-up words the reader kept for a book read with
`readerHtml(…, { bookId: id })`, from `localStorage` like
`readingPosition` (empty lists in a Worker). Kept under
`bt:lib:<id>:hl` and `bt:lib:<id>:words` (JSON arrays), the revealed
translations under `bt:lib:<id>:shown`.

```ts
type Highlight = {
	id: string;
	at: string; // the paragraph's id in the reader, "p12"
	side: "src" | "tgt" | "solo";
	start: number; // characters into the paragraph's text
	end: number;
	text: string;
	note: string;
	chapter: string;
	t: number; // when, ms since 1970
};
type LookedUpWord = {
	word: string;
	lang: string; // the language it was read in
	def: string; // Wiktionary's definition, shortened
	tr: string; // a selection's translation
	ctx: string; // the model's meaning in this sentence
	sentence: string;
	pub: string; // the paragraph's published translation (or original)
	book: string;
	chapter: string;
	at: string;
	t: number;
};
```

### `exportWords(words, { format: "csv" | "apkg", deck? }): Promise<string | Uint8Array>`

Looked-up words as CSV (UTF-8 with a BOM, for spreadsheets) or as an Anki
deck (`.apkg` bytes): a "Basic (bitextual)" note type, one card a word,
the word and its sentence (the word in bold) on the front, the
definition, translations, published translation and where it was read on
the back; tagged `bitextual` and the language. The deck is called
`deck` ("bitextual words" by default). The `.apkg` is written without
SQLite or WebAssembly, so a reader opened on its own offers CSV only.

### `exportHighlights(highlights, { format: "markdown" | "csv", title? }): string`

Highlights as Markdown (by chapter, each passage quoted with its note
under it) or CSV.

### `readingPosition(id: string): { percent: number; chapter: string } | undefined`

Where the reader is in a book read with `readerHtml(…, { bookId: id })`:
`percent` 0–100 and the chapter's title. Read from `localStorage` (the
reader keeps it there, on the origin of the page that made its `blob:`
address), so undefined in a Worker or before the book was read.

### `library` and `openLibrary(database?)`

Saved books in IndexedDB. `library` keeps them in a database of its own,
`"bitextual-lib"`; `openLibrary(name)` opens another (the bitextual-epub
website's is `"bitextual-epub"`, on its own origin).

```ts
type LibraryEntry = {
	id: string;
	title: string;
	kind: "plain" | "footnote" | "inline" | "reader-html";
	added: number; // ms since 1970
	opened: number;
	size: number; // bytes
	hasOriginal: boolean;
	meta: Record<string, unknown>; // what was given to put()
	position?: { percent: number; chapter: string }; // see readingPosition
	cover?: string; // a small picture of the cover: a data: URL
};
type LooseBook = {
	id: string;
	title: string;
	master: Uint8Array;
	original?: Uint8Array;
	meta: Record<string, unknown>;
};
type Library = {
	list(): Promise<LibraryEntry[]>; // most recently opened first
	get(id: string): Promise<(LibraryEntry & { master: Uint8Array; original?: Uint8Array }) | undefined>;
	put(book: { id?: string; title: string; master: Bytes | string; original?: Bytes; meta?: Record<string, unknown> }): Promise<string>;
	remove(id: string): Promise<void>;
	touch(id: string): Promise<void>; // opened now
	exportAll(books?: { id: string; title: string; master: Bytes | string; original?: Bytes; meta?: Record<string, unknown> }[]): Promise<Uint8Array>; // a zip
	importAll(zip: Bytes, options?: { store?: true }): Promise<string[]>; // the new ids
	importAll(zip: Bytes, options: { store: false }): Promise<LooseBook[]>; // nothing saved
};
```

`master` is the footnote EPUB (any EPUB or a web reader's HTML also works);
`original` is the EPUB it was made from. `put` with an existing `id`
replaces that book. `exportAll` writes the same zip as the website's *Save
all books*, and `importAll` reads either (or a single EPUB). `meta` must
be storable in IndexedDB (plain data).

`exportAll(books)` writes the given books instead of the saved ones
(nothing is read from IndexedDB), and `importAll(zip, { store: false })`
returns the books instead of saving them, each with the `id` and `meta` it
was exported with (a new id for a single EPUB): for a page that keeps
books only in memory.

- `cover`: made by `put()` from the EPUB's cover image (the OPF's
  `cover-image` item, its `<meta name="cover">`, or an image named
  "cover"; the original's when the master has none) as a JPEG at most 160
  pixels tall, about 20 KB at most. Undefined for a web reader, a book
  without a cover, where there is no `OffscreenCanvas`, and for books
  saved before this version (save them again to get one).
- `position`: from `localStorage`, so `list()` on the page has it but
  `list()` in a Worker doesn't; there, call `readingPosition(id)` on the
  page for each entry.
