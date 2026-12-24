# bitextual-epub

### [▶ Open the web app](https://anaxonda.github.io/bitextual-epub/) · [See an example: *Candide*, French ↔ English](https://anaxonda.github.io/bitextual-epub/examples/candide.html)

Nothing to install: it runs in your browser, and your books are never uploaded.

bitextual-epub takes an EPUB and its translation, aligns them paragraph by
paragraph, and writes:

- a **bilingual footnote EPUB**: the original book, unchanged, with a ↔ link
  after each passage that opens its translation as a footnote (on KOReader and
  Kobo, as a popup)
- an inline bilingual EPUB, with each translation right after its passage
- a **web reader**: one HTML file for any browser, with a table of contents,
  search, and side-by-side, alternating or tap-to-reveal layouts
- a KOReader sidecar JSON file, for the experimental KOReader plugin in this repo

It is meant for reading translated literature in the original language. For a book
with no published translation, it can also make the footnote EPUB from a **machine
translation** by a language model (see [Machine translation](#machine-translation)).

**Start with the footnote EPUB.** It needs nothing installed, works in KOReader and
in Kobo's own reader, and each translation is tied to its passage, so it is always
the right one.

**The [web app](https://anaxonda.github.io/bitextual-epub/)** does everything the
command line does, on your device: your books are never uploaded, and for machine
translation your API key goes only to the provider you choose. See [Website](#website).

**The [example](https://anaxonda.github.io/bitextual-epub/examples/candide.html)** is
Voltaire's *Candide* in the web reader: the French original with the 1918 English
translation, both from Project Gutenberg. The French edition's 50 editor's notes and its
preface, which the English has no counterpart for, were machine-translated with
`--fill-gaps passages` (marked MT; $0.009). It is built by
`packages/web/tools/example.ts`.

## Ways to read

All screenshots are KOReader showing *Madame Bovary* (French, with Eleanor
Marx-Aveling's English translation; both public domain), made from the books in
`packages/test`.

| Footnote EPUB, popup | Footnote EPUB, in-page footnotes |
|---|---|
| <img alt="Tapping the ↔ after a paragraph opens its translation in a popup" src="docs/koreader-popup.png" width="300"> | <img alt="The translations of the page's paragraphs printed at the foot of the page" src="docs/koreader-inpage.png" width="300"> |
| Tap ↔ after a passage: just that translation opens in a popup at the bottom of the screen. Works on Kobo's own reader too. | KOReader's in-page footnotes (on by default) print all of a page's translations at its foot. |
| **Inline EPUB** | **Sidecar file and plugin (experimental)** |
| <img alt="Each paragraph followed by its translation in smaller italic grey text" src="docs/koreader-inline.png" width="300"> | <img alt="A popup with the selected passage beside its translation" src="docs/koreader-sidecar.png" width="300"> |
| Each passage followed by its translation, smaller, italic and grey. | Keep the original EPUB; select text and tap *Bitextual* to see the passage beside its translation. |

- **Footnote EPUB** (`--epub`): the original book, unchanged, plus a ↔ link after
  each passage. The translations live in separate files outside the reading
  order, so they appear only when asked for. For the popup in KOReader, turn off
  *Style tweaks → In-page footnotes* (it is on by default) and turn on
  *Settings → Links → Show footnotes in popup*.
- **Inline EPUB** (`--inline-epub`): for reading both languages side by side,
  passage by passage.
- **Sidecar** (`--sidecar`), **experimental**: a JSON file next to the original
  EPUB, for the KOReader plugin in `koreader-plugins/bitextualpopup.koplugin`.
  Nothing in the book changes. See [KOReader plugin](#koreader-plugin-experimental)
  for its limits.
- **Web reader** (`--html`): one self-contained HTML file. It keeps the book's
  formatting, headings and images, and has a table of contents that follows
  where you are, search in both languages, three layouts, adjustable text size,
  and remembers your place. Dark by default; follows the browser's light or dark
  setting. Works offline and prints cleanly.

> **This is a fork** of [bitextual](https://github.com/wydengyre/bitextual) by
> wydengyre, which powers [bitextual.net](https://bitextual.net). It builds on
> that project's alignment, and adds the EPUB, web reader and KOReader outputs,
> chapter-aware alignment for long novels, EPUB chapter repair, machine
> translation and a KOReader plugin. Its website (`packages/web`) is rebuilt
> around these outputs; the original's site is
> [bitextual.net](https://bitextual.net).

Footnote EPUBs made with it work with
[koreader-vocabanki](https://github.com/anaxonda/koreader-vocabanki), which turns
KOReader dictionary lookups into Anki cards that use the published translation.

Run it with Node.js (see `.node-version`) after `npm install`.

## CLI

Footnote EPUB:

```sh
node packages/cli/main.ts --epub "source.epub" "translation.epub" > "book-footnotes.epub"
```

Inline EPUB. Like the footnote EPUB it keeps the original package, but puts
each translation right after its passage, smaller (0.9em), italic, muted and
slightly indented:

```sh
node packages/cli/main.ts --inline-epub "source.epub" "translation.epub" > "book-inline.epub"
```

KOReader sidecar, named after the book so the plugin finds it:

```sh
node packages/cli/main.ts --sidecar "book.epub" "translation.epub" > "book.bitextual.json"
```

Web reader:

```sh
node packages/cli/main.ts --html packages/test/bovary.french.epub packages/test/bovary.english.epub > bovary.html
```

![Madame Bovary in French and English in the web reader](docs/web-reader.png)

Layouts: side by side (also on phones, in two narrower columns; there a
translation runs on where the original does, which keeps matching sentences close
to level), alternating,
or tap-to-reveal. **Aa** opens the text settings: scroll or pages, size, font
(book, classic or sans), line spacing, width and theme (auto, dark, light or
sepia), kept per book. **Pages** (or G) shows the book a page at a time, in any
layout, plus **Facing** on wide screens: the original on the left page, its
translation on the right, each spread holding the same paragraphs. Turn pages by
clicking or tapping the outer third of the page (with definitions or reveal on,
a narrow strip at each edge), swiping, the wheel, or ←/→, Page Up/Down and
Space; chapters run on. A paragraph that doesn't fit continues on the next
page, cut between lines. Keys in the reader: ← and → move between chapters
(turn pages in pages mode), T opens the contents, R switches to tap-to-reveal,
+ and − change the size, / searches, F goes full screen, H lists highlights, W
the looked-up words, and ? lists all the keys. The book's own footnotes are set
apart, and their markers open them in a popup by the text; links inside the
book, such as a contents page, work.

The toolbar slides away while you read and comes back when you scroll up, tap
the middle of the page or move the pointer to the top (Aa → Toolbar → Always
keeps it); a thin progress line stays. **⛶** (or F) goes full screen where the
browser allows it. In tap-to-reveal, the ↔ after a paragraph shows its translation;
a tap anywhere in the paragraph does too, unless definitions are on (or you choose
**↔ only**). View also sets where it appears: **Below**, **Beside** (on wide screens),
in a **Popup** that moves nothing, or **Auto** (beside on wide screens, else below).
View → **Show chapter** reveals every
translation of the chapter and **Hide all** hides them again; what you revealed
is remembered.

**Highlights, notes and looked-up words.** Select a passage and choose
**Highlight** or **Note…**: highlights come back when you reopen the book, and
Contents → Highlights (H) lists them to jump to, delete, or export as Markdown or
CSV. Every word whose definition you read and every passage you had translated
is kept with its sentence, the published translation of its paragraph, the book
and the chapter: Contents → Looked-up words (W) lists them to search, jump back
to, delete or export as CSV, and on the website as an Anki deck (`.apkg`, a Basic
card each: the word and its sentence, the word in bold, on the front; the
definition and translations on the back). All of it stays in the browser, per
book.

**Downloads from the reader.** A reader `.html` opened on its own has a
**Download ▾** menu that makes the books itself, offline: EPUB with translations
as popup notes, EPUB with the translation under each paragraph (with the
reader's ¶ setting), EPUB of the original only, EPUB of the translation only, or
PDF (print). **Only some chapters…** picks chapters from a list (Shift-click
for a range). A book without translations offers just "EPUB".

**Settings** (⚙) is one window: Appearance, Reading, Read aloud, Words and
translation, Accounts (API keys) and Storage. **Aa** and **View** are shortcuts to the
first two.

**Read aloud and audiobooks.** The headphones button (or L) reads from the top of
the screen, or from selected text, and marks the sentence it is on. It reads the
original, the translation, or both in turn.

**Aa** or the player's ⋯ menu sets how the text is marked (highlight, underline or none), and ⋯
what is marked: the original, the translation, or both. After scrolling away, **Back to the voice** returns to the sentence being read.
On a phone the player hides a few seconds after the voice starts, leaving a thin progress
line; scrolling up, a tap in the middle or the line brings it back (⋯ turns this off). The matching
sentence is found from sentence length and shared names, numbers and look-alike words; it
is right most of the time, not always. The pauses after sentences, paragraphs and headings
are set under ⚙ → **Read aloud**, and what to skip (footnotes, code, reference numbers).

Each language has its own voices, saved from any source; the languages of one book can use
different ones. **+ Find a voice** lists all of them, to search, filter by source, company or
model, and sort by popularity, price, release date or name, either way round. ▶ beside a voice plays a sample. The small headphones beside a paragraph
read from there; the loudspeaker in a popup says just that word or selection.

- **System speech**, the device's own voices, is free. Voices known to speak many
  languages (Edge's "Multilingual" ones, or Grok and ElevenLabs through a speech app) are
  offered for every language. It stops when a phone's screen
  locks, so the screen is kept on while it reads.
- **Free voices** are downloaded once and then need no connection:

  | Voices | Languages | Download |
  |---|---|---|
  | Pocket TTS, the most natural | English, French, German, Spanish, Italian, Portuguese, Dutch | 140 MB a language |
  | Kitten TTS, small | English, French, German, Spanish, Italian, Portuguese, Russian, Hindi | 33 MB a language |
  | Piper | 54 languages, 179 voices | 30 to 130 MB a voice |
  | eSpeak NG, robotic but fast | about 100 languages | 9 MB for all |

  They prepare about two minutes ahead of what you hear; ⚙ → **Read aloud** → **Prepare
  ahead** can make it the whole chapter (and the next one near its end), which uses more
  battery. **Processor use** there sets how many sentences are made at once: Automatic adds
  workers only while one can't keep up, and leaves a core free. With the screen off, a phone runs slower: on a Galaxy S10e
  (charging) Kitten, Piper and Pocket all kept up. **Your own voice file** takes
  a Phonon, Pocket or Piper voice, from its Hugging Face address (`owner/name`) or as
  files chosen together.
- **Paid voices** from OpenRouter, ElevenLabs, xAI, OpenAI or Google, with your own key.
  The voices come from the provider when the list opens. Prices are looked up too
  (OpenRouter's own list, and a file this site refreshes daily); one that can't be found
  says "price unknown". The cost of the chapter and of the whole book is under ⚙ → **Read
  aloud**; pressing play starts at once. The sound
  starts after the first block or two, and the rest is made in parts of about 15 minutes
  that play on with the screen locked, so a very long chapter isn't bought all at once. The text goes
  straight from the page to the provider. OpenAI and Google have not been tested with a
  real key yet.
- **Audiobook (MP3)…** in the Download menu makes chosen chapters or the whole book,
  as one MP3 each or one MP3 with chapter marks, with the cost, size and time first. Long
  chapters can be split, at scene breaks where the book has them: every 15 minutes with a
  free voice, not at all with a paid one, unless you choose otherwise. Finished files can
  be saved while the rest is made. Keep the page open and the screen on: leaving stops it.
  Chapters already made in different voices are saved as separate files.

15 minutes of audio took about 5 minutes to make with Piper, 7 with Kitten and 10 with
Pocket on a 2017 laptop, and 6, 8 and 10 on a 2019 phone; eSpeak needs seconds. For a
whole book, eSpeak or a paid voice is the practical choice.

Audio isn't kept unless **Keep audio** is on: a chapter's goes once the voice has moved on
to the next, an audiobook's when its window closes after the download. A stopped audiobook
keeps what's made, so finishing it isn't paid for twice.

The free voices: Kyutai's [Pocket TTS](https://github.com/kyutai-labs/pocket-tts)
(CC BY 4.0, in [8-bit copies](https://huggingface.co/touwer/pocket-tts-q8)),
[Kitten TTS 2 nano](https://huggingface.co/KittenML/kitten-tts-2-nano) (Apache-2.0),
[Piper voices](https://huggingface.co/rhasspy/piper-voices) (each has its own licence,
in its `MODEL_CARD`) and [eSpeak NG](https://github.com/espeak-ng/espeak-ng)
(GPL-3.0-or-later), which also gives Kitten and Piper their pronunciation, as the
separate file `espeak-ng.wasm` from the npm package
[espeak-ng](https://www.npmjs.com/package/espeak-ng). They run on Gradium's
[phonon-tts](https://www.npmjs.com/package/phonon-tts) (MIT or Apache-2.0) and
[ONNX Runtime](https://www.npmjs.com/package/onnxruntime-web) (MIT); MP3s are encoded by
[wasm-media-encoders](https://www.npmjs.com/package/wasm-media-encoders) (MIT).

**Definitions and translations in the reader.** Both are off until used, and
work in a downloaded file, in the website's preview and in the example:

- **Definitions (the translate icon, or D):** with it on, rest the pointer on a word (on a
  phone, tap it) and its definition shows in about half a second. It comes from
  English Wiktionary (free, no key). In ⚙ you choose what each language's words
  open: the definition in English, a translation into the book's other language
  (Google Translate, free), or a definition in the word's own language (from
  the Spanish Wiktionary for Spanish, and so on); the popup links to the other
  ways. Tapping away, or ×, closes it. An inflected form leads to its base
  word (*chassé* → *chasser*: to hunt, to chase, to drive off). With a model
  set up in ⚙, the meaning in this sentence follows underneath ("was driven
  out"), about $0.0001 a word with gpt-6-luna (December 2026).
- **A selection stays on its side:** begun in the original, it takes in only the
  original, however many paragraphs it covers, and the same for the translation.
  Begun in the margin or between the columns, it's the nearest column. The popup
  shows each paragraph's counterpart, and Highlight marks each one. Copying (Ctrl+C,
  or **Copy** in the popup) takes just that text, without note markers; **Copy both**
  adds its translation. Ctrl+A still takes both languages.
- **Select a passage:** its paragraph's published translation shows at once,
  with the likely matching sentence underlined (a free guess, from sentence
  length and shared words). With a model, a fresh translation and a short note on
  meaning and idiom stream in, and the exact published words are highlighted
  ("we must cultivate our garden"), about $0.0001–0.001 a selection
  with gpt-6-luna (December 2026). Without a model set up, the reader doesn't offer either.

Every answer is cached in the browser. The model is asked not to reason
first: with gpt-6-luna that brings its first words from about 2.4 s to 0.5 s,
with answers as good. The key is the one the website remembered, or one entered
in ⚙; it goes only to the provider. Looking things up needs a connection.

**Filling the gaps with machine translation.** A published translation rarely
has the original's own footnotes (an edition's notes are its editor's), and may
lack whole passages: a preface, a dedication, an epigraph. `--fill-gaps` has a
model translate what is missing, and marks it as machine translation, in the
EPUB and in the web reader:

- `passages` (recommended): the footnotes, and passages the translation lacks.
  A passage is a stretch of paragraphs that read as prose (eight words or more,
  ending like a sentence), with its heading: at least three untranslated in a
  row, or a page with nothing translated. Contents entries and title-page lines
  are skipped, and so is a lone paragraph between translated ones: that is
  usually one the matcher merged into its neighbour's translation.
- `notes`: only the footnotes.
- `all`: everything left without a translation, including contents pages and
  title-page lines.

On Candide, `passages` translates the 50 editor's notes and the 16-paragraph
editor's preface ($0.009); `all` adds 45 contents entries and title lines. On
the five other books tested it found a dedication letter, an epigraph, a scene
the English edition lacks and two back-cover blurbs, and skipped every lone
paragraph between translated ones. The model's settings are those of
[machine translation](#machine-translation) (`--provider`, `--model`,
`--env-file`, ...):

```sh
node packages/cli/main.ts --epub "source.epub" "translation.epub" --fill-gaps passages > "book-footnotes.epub"
```

See the [example](https://anaxonda.github.io/bitextual-epub/examples/candide.html).

**Paragraph breaks in a translation.** Where the translation splits one of the
original's paragraphs into several, `--paragraph-breaks` sets how the EPUB shows
it: `lines` (each on its own line; the default), `slash` (joined by " / ") or
`none` (one continuous paragraph). The web reader has the same choice as a
button (¶, or the P key), whatever the book was made with.

**Parts only the translation has.** A foreword, a translator's note or a passage
the original lacks has nothing to stand beside, so it is left out, and the report
says so. `--keep-unmatched` (or the checkbox on the website) keeps such parts as
footnotes marked ✻, long ones too, each starting "Only in the translation". They
stand after the paragraph they follow; a foreword is at the start of the book.
Publisher's pages, adverts, contents lists and licences are still left out.

**Missing chapters are restored automatically.** When the original has lost its
chapter headings and table of contents (common in converted EPUBs) and the
translation still has them, `--epub`, `--inline-epub` and `--html` put them back,
from the translation, and say so. `--no-repair` keeps the original as it is. To
repair the original without making a bilingual book:

```sh
node packages/cli/main.ts --repair-epub "source.epub" "translation.epub" > "source-fixed.epub"
```

## Machine translation

For a book with no published translation, `--translate` has a language model
translate it passage by passage and writes the same footnote EPUB (or an inline one
with `--inline`):

```sh
node packages/cli/main.ts --translate "book.epub" --to English \
  --env-file ~/.config/bitextual-epub/env > "book-translated.epub"
```

- **Providers:** OpenRouter (default, key `OPENROUTER_API_KEY`), OpenAI
  (`--provider openai`, `OPENAI_API_KEY`), any OpenAI-compatible server such as a
  local Ollama (`--provider compatible --base-url http://localhost:11434/v1 --model …`),
  DeepL (`--provider deepl`, `DEEPL_API_KEY`; a Free key works), or Google Translate's
  free service (`--provider google`, no key). Keys come from the
  environment or from `--env-file`. The default model is `openai/gpt-6-luna`;
  `--model` picks any other the provider offers (for DeepL: `quality_optimized` or
  `latency_optimized`).
- **Google Translate, free** (`--provider google`): no key and no cost. It's Google's
  free web service, so it's rate-limited and unofficial: fine for articles and
  short books (all of *Candide*, 412 paragraphs, took 85 seconds), but a long
  novel may hit the limit. It then stops with a message; finished paragraphs are
  kept, and running again later continues. Like DeepL it gets no story summary,
  and the translations are more literal than a language model's.
- **DeepL vs a language model:** DeepL translates sentence by sentence. It gets the
  passages just before each request as context, and a `--glossary` becomes a DeepL
  glossary, but it has no story summary and learns no terms, so names and forms of
  address can drift more over a long book. It is billed by character (the run
  reports how many); a language model by token. DeepL support is tested against a
  stand-in server built from DeepL's API documentation, not yet against DeepL
  itself.
- **Consistency across the book:** each request carries a short summary of the story
  so far, the names and terms already settled, and the passages just before, with
  their translations. The model updates the summary and terms as it goes, so names,
  forms of address and tone stay the same from chapter to chapter. The term list
  grows with the book, but each request carries only the terms its passages use.
- **A glossary**, `--glossary names.txt` with `source = target` lines, fixes how
  names or terms are translated.
- **Nothing is left out:** every passage must come back translated. A request that
  drops one is split and retried; a passage that still fails stops the run instead
  of leaving a gap. A translation much shorter than is usual for the book (a dropped
  sentence) is redone on its own.
- **One note per paragraph, whatever the layout:** the book is translated paragraph
  element by paragraph element: `<p>`, headings, list items, quotations, captions,
  table cells, `<div>` paragraphs (with or without a `<span>` inside), and the
  `<span>…</span><br/>` layout. A poem or letter whose lines are separated by
  `<br/>` is translated as one passage and keeps its line breaks. A paragraph too
  long for one request (a chapter written as a single element) is translated in
  pieces and joined.
- **Only the book is paid for:** a Project Gutenberg licence (before "*** START OF
  THE PROJECT GUTENBERG EBOOK" and after "*** END OF …") is left out automatically,
  and `--skip REGEX` leaves out more.
- **Terms are checked:** a name or term the model reports is kept only if it occurs
  in the passages, so an invented one cannot steer the rest of the book.
- **Resuming:** finished requests are kept in a cache
  (`~/.cache/bitextual-epub/`, or `--cache PATH`), so an interrupted run picks up
  where it stopped and a second run costs nothing.
- **Trying it out:** `--limit 40` translates only the first 40 passages (of the chosen chapters, with `--chapters`).
- **Choosing chapters:** `--list-chapters` lists the book's chapters with their
  paragraph counts and estimated cost; `--chapters 1-3,7` translates only those,
  and the rest of the book stays as it is. Translating more chapters later reuses
  the finished ones from the cache at no cost.
- **Cost before spending:** `--estimate` prints the paragraphs, requests, time and
  cost (from OpenRouter's price list) for the book or the chosen chapters, and
  translates nothing.
- **Web reader:** `--html` writes the web reader instead of an EPUB.
- **Marked as machine-made:** every note carries the class
  `bitextual-machine-translation`. [koreader-vocabanki](https://github.com/anaxonda/koreader-vocabanki)
  labels cards from such books "machine translation", and tells the model the
  translation is only a guide.

**Cost, speed and quality** (`openai/gpt-6-luna` through OpenRouter, December 2026):
Voltaire's *Candide* (French, about 30,000 words, 412 paragraphs) took 9 minutes
and $0.057. Graded against the published English translation by a second model,
246 paragraphs averaged 4.8 out of 5; 9 had a real error in meaning, mostly
18th-century vocabulary (*feuillée* as "latrine" instead of "bower", *un petit homme
noir* as "a little black man" instead of a little man in black). Quality did not
drop towards the end, and names stayed consistent across all 30 chapters
(Cunégonde, Thunder-ten-tronckh, "the old woman" every time). A full-length novel
(about 700,000 characters) comes to roughly $0.20–0.30 and 30–40 minutes. Treat it
as a reading aid, and prefer a published translation when there is one.

## Website

[anaxonda.github.io/bitextual-epub](https://anaxonda.github.io/bitextual-epub/)
runs the same code as the command line, entirely in the browser: choose the book,
then a published translation or machine translation, and make it. The book is
saved to [My books](#my-books) (when keeping books is on) and can be read on the
page at once; the format (footnote EPUB, inline EPUB or web reader) is chosen when
you download it, as often as you like.

<img alt="The website with a book chosen, machine translation selected and a chapter list with per-chapter costs" src="docs/website.png" width="560">

- **Published translation:** free. The two books are matched on your device, in a
  background thread; missing chapters are restored from the translation (a
  checkbox turns that off). You get a short summary of how well they matched.
- **Machine translation:** OpenRouter, OpenAI or a local server (Ollama, LM
  Studio; allow the site's address in the server's settings). Pick chapters from
  a list showing each one's estimated cost: click to toggle, Shift-click for a
  range, or All/None. *Try 30 paragraphs* checks the quality for a fraction of a
  cent before you commit.
- **Your key:** *Connect OpenRouter* signs you in on OpenRouter and gives this
  page a new key capped at a limit you set ($5 by default) that expires in 30
  days; or paste a key. Either way it stays in the page's memory and is lost on
  closing the tab, unless you tick *Remember the key on this device*. It is sent
  only to the provider. The site loads nothing from other servers, and its
  Content-Security-Policy lets the page talk only to OpenRouter, OpenAI and your
  own computer (and, in the reader, Wiktionary and, if you turn it on, Google
  Translate).
- **Interrupted?** Finished requests are kept in the browser (IndexedDB). Choose
  the same book and settings again and it carries on where it stopped, at no cost
  for what was done.
- **Results:** read it right on the page, or download it in the format you choose,
  with the paragraph-break style you like. With keeping books off, nothing is
  stored, and this is the only copy: download it before leaving.
- **DRM:** an EPUB locked by DRM (Adobe, Apple, Readium LCP, Kobo) can't be read,
  and the page says so. Obfuscated fonts, which DRM-free books use too, are fine.

Other web pages can do all of this too: the site publishes a browser bundle,
[`lib/bitextual.js`](https://anaxonda.github.io/bitextual-epub/lib/bitextual.js),
one ES module; see [docs/bundle-api.md](docs/bundle-api.md).

### My books

Books you make, and any EPUB you open, are kept in **My books** on the page, in
the browser's own storage on that device: nothing is uploaded. From there you can:

- **Open a file:** any DRM-free EPUB, bilingual or not, a web reader `.html` made
  earlier (it gets today's reader script), or a library `.zip` from *Download all*.
  A book with no translation reads at once, in one column.
- **Read** a book full-screen in the web reader, with its contents, layouts,
  footnote popups, definitions and selection translations. The card shows where
  you stopped ("XIII · 58%"). In a book without a translation, a selected passage
  is translated by your model if one is set in ⚙, or, once you ask for it, by
  Google Translate's free service.
- **Add translation** to a book: the form above is set up for it, with the book's
  original as the book. Pair it with a published translation, or machine-translate
  chosen chapters; for a book that already has a translation, the model fills what
  it lacks (notes, passages, or everything left). The book is updated in place,
  keeping its title and your place in it, and *Undo* puts it back.
- **Download** it again in any format: footnote EPUB, inline EPUB, the original
  only, the translation only (its own book, in the translation's language, titled
  as the translation) or web reader, with the paragraph-break style of your
  choice, or the **original EPUB** exactly as it was uploaded (for a book made on
  the page, the book you chose). Each book is kept once, as its footnote EPUB, and
  the others are made from it when asked for. The reader's own Download menu has
  the same, plus PDF and **Only some chapters…**. A web reader `.html` opened here
  can be made into any of these EPUBs again.
- **Send / Share…** it (next to *Download*, here and on a book just made): see
  [below](#send-to-kindle-kobo-or-another-reader).
- **Download all** as one `.zip`, originals included, as a backup or to move the
  library to another device, where *Open a file* brings it in.

Keeping books is a setting (*Keep my books in this browser*). Turning it off
deletes the saved books and the saved translation batches from the browser;
then nothing is stored, and opening a file just reads it.

### Send to Kindle, Kobo or another reader

*Send / Share…* hands the book (the footnote EPUB, or whichever format is
chosen) to the device's own share menu. On a phone, share it to **Mail** and
send it to your Kindle's @kindle.com address; Amazon converts the EPUB. The
first time, add the address you send from to the approved list on Amazon
(*Manage Your Content and Devices → Preferences → Personal Document Settings*,
where your @kindle.com address is listed too). The Kindle app may be in the
share menu as well. Where the browser can't share files (Android Chrome won't
share an EPUB; Firefox shares no files; most desktop browsers), the book is
downloaded and a short how-to opens: on a computer, drop it on Amazon's
[Send to Kindle](https://www.amazon.com/sendtokindle) page or use its app
(email takes up to 50 MB, these up to 200 MB). For Kobo, copy it over USB or
use Dropbox or Google Drive linked on the Kobo; in KOReader, turn on
*Settings → Links → Show footnotes in popup*. If the ↔ notes don't work well on
a Kindle, send the inline EPUB. Nothing goes through a server: the file goes
from the page to your own apps.

**Install it as an app.** The site can be added to the Home Screen (iPhone,
iPad, Android) or installed from the address bar (Chrome, Edge). Once visited,
it works offline: making books from a published translation, and reading. Only
machine translation and look-ups need a connection. A new version of the site
waits until you choose *Reload* on the notice that appears.

**Where it works.** It uses only standard browser features (IndexedDB, a service
worker). It has been checked in the three browser engines, Chromium (Chrome,
Edge, Android), Firefox and WebKit (Safari), at desktop and phone sizes: keeping
and opening books, reading, definitions, downloads, offline use and turning
storage off. Not yet checked on a real iPhone: how long a Home Screen app keeps
its books. WebKit
[exempts Home Screen web apps](https://webkit.org/?p=14403) from Safari's
seven-day limit on site storage, and the page asks the browser to keep the
library each time it opens, but a downloaded copy is the safe backup. The library belongs to one browser on one device; nothing syncs
between devices (use *Download all*). Browsers may clear a site's storage when
space runs low, and Safari on iPhone and iPad does so after a few weeks without
a visit unless the site is on the Home Screen, so keep a downloaded copy of
books you care about.

**On iPhone and iPad**, a downloaded web reader `.html` opens in a preview
that doesn't run its script; read it in My books instead. The footnote EPUB also
opens in Apple Books. Its notes are written the way Apple's
[Books Asset Guide](https://help.apple.com/itc/booksassetguide/en.lproj/itccf8ecf5c8.html)
describes for popup footnotes (an `epub:type="noteref"` link to an
`<aside epub:type="footnote">`), so Apple Books should show each ↔ note as a
popup; this hasn't been seen on a device yet.

Build and try it locally:

```sh
npm install
node packages/web/tools/build.ts && node packages/web/tools/serve.ts
```

The site is published to GitHub Pages by `.github/workflows/pages.yml` on every
push to `main`. Its tests drive the built site in a headless Chromium and check
that a book aligned on the page is identical to the command line's.

## Alignment planning

The EPUB and sidecar modes run an alignment planner before paragraph alignment:

1. Match likely corresponding sections by chapter anchors, exact durable titles,
   or cautious spine order when the section counts are the same. Chapter headings
   are recognised as bare numerals ("XXIII", "12") or with a word for "chapter" in
   English, French, Spanish, German, Italian, Dutch, Czech, Polish, Russian or
   Finnish, also with the title on the same line ("CHAPITRE VII. Comment…").
   A Project Gutenberg licence is cut off first.
2. Split packed EPUB spine files at chapter headings before matching.
3. When converted source EPUBs have missing chapter headings, align the combined
   source span against the corresponding target chapter range.
4. Align paragraphs only inside matched sections. When the editions paragraph very
   differently (one runs a dialogue together, the other gives each speech its own
   paragraph), hunalign refuses the pair; it is then aligned sentence by sentence
   and mapped back to paragraphs, with a split by length as the last resort.
5. Skip translations for unmatched sections rather than inserting a likely wrong
   translation.
6. Fall back to full-book global alignment only when no reliable section plan can
   be made.

Known weak spot: paragraphs that only one edition has, in the middle of a chapter
(an annotated edition's notes, a variant passage), can shift the next few
translations by a paragraph. On the Gutenberg *Candide*, whose French edition has
both, about 82% of paragraphs got the right translation.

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

## Footnote EPUB details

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

The books written are EPUB 3, checked with the official
[EPUBCheck](https://github.com/w3c/epubcheck): an EPUB 2 book (common among
older and Calibre-made books) is made into an EPUB 3 one, so the notes' markup
(`<aside epub:type="footnote">`, `role`) is valid in it: its package becomes
3.0, a navigation document is made from its NCX (which stays, for older
readers), and its pages get the HTML doctype, with named entities such as
`&nbsp;` written out. In the inline EPUB, a table cell's translation goes inside
the cell, and a line's beside it as a `<span>`, where a paragraph isn't allowed.
Errors in the source book's own markup are left as they are.

## KOReader plugin (experimental)

The plugin in `koreader-plugins/bitextualpopup.koplugin` reads a sidecar file
(`--sidecar`) next to the book and adds a *Bitextual* button to the text selection
and dictionary popups, which shows the selected passage beside its translation.

It is an experiment, and the footnote EPUB is the recommended way to read:

- it finds the passage by comparing text across the whole book, so with a short
  selection it can show the wrong one;
- it reads the whole sidecar file on every tap, which may be slow for long books
  on e-readers.

## Notes

- Alignment is paragraph/chunk based.
- EPUB and sidecar alignment prefers section-local matches to avoid full-book
  drift.
- The footnote EPUB path preserves original assets much better than the older
  text-only rebuild approach.

This project relies on a WebAssembly fork of
[hunalign](https://github.com/wydengyre/hunalign) for text alignment.
