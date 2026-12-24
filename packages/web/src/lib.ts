// bitextual.js: the browser bundle. One ES module with a small API for
// other sites (epub-tools) to make bilingual books with: describe, pair,
// translate, estimate, convert, read, and keep books. EPUBs go in and come
// out as Uint8Arrays. It runs in a module Worker or on the page, touches no
// DOM, and fetches its WebAssembly and word lists relative to its own URL.
// The work is done by engine.ts, the same code the website's worker runs.
// See docs/bundle-api.md.

import { ankiPackage, wordCards } from "@bitextual/core/anki.ts";
import type { ParagraphBreaks } from "@bitextual/core/bilingual-epub.ts";
import type { GapKind } from "@bitextual/core/book.ts";
import { describeEpub as describeBilingual } from "@bitextual/core/convert.ts";
import type { ResizeImage } from "@bitextual/core/reader.ts";
import {
	languageName,
	type ReaderDownloadFormat,
	withReaderOptions,
} from "@bitextual/core/reader.ts";
import {
	type BatchResult,
	createDeeplTranslator,
	createGoogleTranslator,
	createLlmTranslator,
	deeplTargetLanguage,
	estimateTranslation,
	type GlossaryTerm,
	languageCode,
	parseGlossary,
	type Translator,
} from "@bitextual/core/translate.ts";
import {
	BitextualError,
	type BookInfo,
	convertBook,
	coverThumbnail,
	type ErrorCode,
	exportLibrary,
	type Fill,
	friendlyError,
	inspectBook,
	isZip,
	openFile,
	pairBooks,
	readerChapterList,
	readerInfo,
	refuseDrm,
	resizeImage,
	translateBook,
} from "./engine.ts";
import { createStore, type LibraryBook, type Store } from "./store.ts";

export {
	BitextualError,
	convert,
	describe,
	describeEpub,
	estimate,
	exportHighlights,
	exportWords,
	library,
	openLibrary,
	pair,
	readerCsp,
	readerHtml,
	readerNotes,
	readingPosition,
	takeApart,
	translate,
	version,
};
export type {
	BookDescription,
	BookKind,
	ConvertOptions,
	ErrorCode,
	Estimate,
	EstimateOptions,
	GlossaryTerm,
	Highlight,
	Library,
	LibraryBookData,
	LibraryEntry,
	LookedUpWord,
	LooseBook,
	ReadingPosition,
	PairOptions,
	Progress,
	Provider,
	ReaderDownloadFormat,
	ReaderOptions,
	RunOptions,
	TakeApartOptions,
	TranslateOptions,
	TranslatorOptions,
};

declare const __BITEXTUAL_VERSION__: string | undefined;
declare const __READER_CSP__:
	| { scripts: string[]; styles: string[] }
	| undefined;

/** The git commit the bundle was built from ("dev" when not built). */
const version: string =
	typeof __BITEXTUAL_VERSION__ === "string" ? __BITEXTUAL_VERSION__ : "dev";

/**
 * What a Content-Security-Policy must allow for the reader's inline
 * script and style, as hash sources ("'sha256-…'") for script-src and
 * style-src: the same for every book. A reader in a frame from a blob:
 * address runs under the policy of the page that made it. Computed when
 * the bundle is built (empty lists in an unbuilt copy).
 */
const readerCsp: { scripts: string[]; styles: string[] } =
	typeof __READER_CSP__ === "object" && __READER_CSP__ != null
		? __READER_CSP__
		: { scripts: [], styles: [] };

type Bytes = Uint8Array | ArrayBuffer;

/** How far a long call is: done of total (0 of 0 while a step can't be counted), and what it's doing. */
type Progress = (
	done: number,
	total: number,
	message: string,
	/** For translating: US dollars spent so far, where the provider says. */
	dollars?: number,
) => void;

type RunOptions = {
	onProgress?: Progress;
	signal?: AbortSignal;
	/** What was done, in plain sentences (e.g. "1,412 of 1,500 passages matched…"). */
	onReport?: (lines: string[]) => void;
};

type BookKind = "plain" | "footnote" | "inline" | "reader-html";

type BookDescription = {
	title: string;
	author: string;
	/** The book's language code ("fr"), when known. */
	language: string;
	/** Numbers are what `translate`'s and `convert`'s `chapters` take (for a web reader: its sections). */
	chapters: { number: number; title: string; paragraphs: number }[];
	kind: BookKind;
	/** The translations' language code, for a bilingual book. */
	translationLanguage?: string;
	/** Some or all translations are machine-made. */
	machine?: boolean;
};

type Provider = "google" | "openrouter" | "openai" | "compatible" | "deepl";

type TranslatorOptions = {
	/**
	 * google: Google Translate's free web endpoint (no key; rate-limited);
	 * openrouter, openai: a key; compatible: any OpenAI-compatible server
	 * at baseUrl (Ollama, LM Studio…); deepl: a DeepL key (DeepL refuses
	 * requests from web pages, so give a `fetch` that goes through a proxy).
	 */
	provider: Provider;
	key?: string;
	/** Defaults: openrouter "openai/gpt-6-luna", openai "gpt-6-luna". */
	model?: string;
	/** compatible: the server's base URL, e.g. http://localhost:11434/v1 */
	baseUrl?: string;
	/**
	 * Finished batches kept and reused (a stopped run resumes for free):
	 * true (the default) keeps them in IndexedDB where there is one; false
	 * keeps nothing; or a Map of your own.
	 */
	cache?: boolean | Map<string, BatchResult>;
	/** Replaces the global fetch for the provider's requests. */
	fetch?: typeof fetch;
	/** OpenRouter: the app name and address it shows on its activity page. */
	appName?: string;
	appUrl?: string;
};

type TranslateOptions = TranslatorOptions &
	RunOptions & {
		/** A language name ("English") or code ("en"). */
		targetLanguage: string;
		/** 1-based chapter numbers (see describeEpub); all when unset. */
		chapters?: number[];
		/** Only the first N paragraphs, to try a model out. */
		limit?: number;
		/** Terms the translation must use: "source = target" lines, or pairs. */
		glossary?: string | GlossaryTerm[];
	};

type PairOptions = RunOptions & {
	/** Restore chapter headings the original lacks from the translation (default true). */
	repair?: boolean;
	/** Machine-translate what the published translation lacks (default "none"). */
	fillGaps?: "none" | GapKind;
	/** The provider for fillGaps. */
	translator?: TranslatorOptions;
	paragraphBreaks?: ParagraphBreaks;
	/** Keep parts only the translation has (a foreword, a translator's note) as ✻ footnotes (default false). */
	keepUnmatched?: boolean;
	/** Where hunalign.wasm's word lists are; the bundle's own folder by default. */
	assetsUrl?: string | URL;
};

type EstimateOptions = {
	chapters?: number[];
	limit?: number;
	provider?: Provider;
	/** US dollars per token, for `dollars`. */
	prices?: { input: number; output: number };
};

type Estimate = {
	paragraphs: number;
	characters: number;
	requests: number;
	inputTokens: number;
	outputTokens: number;
	minutes: number;
	/** With prices, or 0 for Google's free endpoint. */
	dollars?: number;
};

type ReaderOptions = {
	/** A banner under the reader's toolbar. */
	banner?: { text: string; href: string };
	/** Makes large pictures smaller; by default with OffscreenCanvas where there is one. false keeps them. */
	resizeImage?: ResizeImage | false;
	/**
	 * Keeps the reading position under this id (a saved book's), so the
	 * library's list() can say where the reader is, and the book opens
	 * there again whatever page shows it.
	 */
	bookId?: string;
	/**
	 * A "←" button at the start of the reader's toolbar that calls
	 * parent.postMessage("close", "*"), for a page showing the reader in a
	 * frame. (Escape is left alone.)
	 */
	back?: boolean;
	/**
	 * A "Download ▾" menu in the reader's toolbar (after the back button)
	 * for a reader shown in a frame: choosing an item calls
	 * parent.postMessage({ type: "download", format, paragraphBreaks,
	 * chapters? }, "*") and the page makes the file. true lists every format
	 * and "Only some chapters…"; { formats, chapters?, anki? } only those
	 * (anki: an "Anki deck" button by the looked-up words, posting
	 * { type: "export-words", format: "apkg" }). A book without
	 * translations lists "plain" as "EPUB" and never "footnote", "inline" or
	 * "translation". A reader opened on its own (not in a frame) always has
	 * the menu and makes the EPUBs itself.
	 */
	download?:
		| boolean
		| {
				formats: readonly ReaderDownloadFormat[];
				chapters?: boolean;
				anki?: boolean;
		  };
	/** The toolbar hides while reading, back on scrolling up or a tap in the middle (default true). */
	autoHide?: boolean;
	/** A full-screen button (⛶, F) where the browser allows it (default true; a frame needs allow="fullscreen"). */
	fullscreen?: boolean;
};

type ConvertOptions = ReaderOptions & {
	/**
	 * footnote, inline: the bilingual EPUB; plain: the original alone;
	 * translation: the translation alone, as a book in its language;
	 * reader-html: the web reader.
	 */
	to: "footnote" | "inline" | "plain" | "translation" | "reader-html";
	/** How a translation's paragraphs are separated (default "lines"). */
	paragraphBreaks?: ParagraphBreaks;
	/**
	 * Only these chapters (1-based): the numbers describeEpub gives for this
	 * book (for a web reader, its sections, as its contents lists them).
	 */
	chapters?: readonly number[];
	/** to: "translation": keep paragraphs without a translation, in the original language (default false: left out). */
	keepUntranslated?: boolean;
	/** to: "translation": the book's title (default: the published translation's own, else "<title> (<language>)"). */
	translationTitle?: string;
};

type TakeApartOptions = Pick<
	ConvertOptions,
	"chapters" | "keepUntranslated" | "translationTitle" | "paragraphBreaks"
>;

// ------------------------------------------------------------ describing

/** What a book is: its title, chapters, and whether it is bilingual. */
async function describeEpub(input: Bytes | string): Promise<BookDescription> {
	return guard(async () => {
		const bytes = toBytes(input);
		if (!isZip(bytes)) {
			const html = new TextDecoder().decode(bytes);
			const opened = await openFile(bytes, "book.html");
			const info = opened[0]?.info ?? readerInfo(html);
			return {
				title: info.title,
				author: info.author,
				language: info.sourceLang,
				chapters: readerChapterList(html),
				kind: "reader-html",
				...(info.targetLang ? { translationLanguage: info.targetLang } : {}),
				machine: info.machine,
			};
		}
		const [described, inspected] = await Promise.all([
			refuseDrm(bytes).then(() => describeBilingual(bytes)),
			inspectBook(bytes),
		]);
		return {
			title: described.title || inspected.title,
			author: described.author,
			language: described.sourceLang,
			chapters: inspected.chapters.map(({ number, title, paragraphs }) => ({
				number,
				title,
				paragraphs,
			})),
			kind: kindOf(described.layout ?? "plain"),
			...(described.targetLang
				? { translationLanguage: described.targetLang }
				: {}),
			machine: described.machine,
		};
	});
}

// --------------------------------------------------------------- pairing

/**
 * An original and its published translation, aligned paragraph by
 * paragraph (hunalign, in WebAssembly), as a footnote EPUB: each
 * paragraph's translation one tap away.
 */
async function pair(
	original: Bytes,
	translation: Bytes,
	options: PairOptions = {},
): Promise<Uint8Array> {
	return guard(async () => {
		const which = options.fillGaps ?? "none";
		let fill: Fill | undefined;
		if (which !== "none") {
			if (!options.translator) {
				throw new BitextualError(
					"Filling gaps needs a translator: choose a provider.",
					"key",
				);
			}
			const made = await translatorFor(options.translator, "", options.signal);
			fill = { which, ...made };
		}
		const assets = options.assetsUrl ?? new URL("./", import.meta.url);
		const made = await pairBooks(toBytes(original), toBytes(translation), {
			loadDictionary: async (target, source) => {
				const response = await fetch(
					new URL(`dictionaries/${target}-${source}.dic`, assets),
					options.signal ? { signal: options.signal } : {},
				);
				return response.ok
					? new Uint8Array(await response.arrayBuffer())
					: undefined;
			},
			...(options.repair == null ? {} : { repair: options.repair }),
			...(options.paragraphBreaks
				? { paragraphBreaks: options.paragraphBreaks }
				: {}),
			keepUnmatched: options.keepUnmatched ?? false,
			...(fill ? { fill } : {}),
			...progressFor(options),
		});
		options.onReport?.(made.summary);
		return made.epub;
	});
}

// ----------------------------------------------------------- translating

/** A book machine-translated, as a footnote EPUB marked as machine translation. */
async function translate(
	original: Bytes,
	options: TranslateOptions,
): Promise<Uint8Array> {
	return guard(async () => {
		const { name, code } = language(options.targetLanguage);
		const made = await translatorFor(options, name, options.signal);
		const glossary =
			typeof options.glossary === "string"
				? parseGlossary(options.glossary)
				: options.glossary;
		const book = await translateBook(toBytes(original), {
			targetLanguage: name,
			languageCode: code,
			...made,
			...(options.chapters ? { chapters: options.chapters } : {}),
			...(options.limit ? { limit: options.limit } : {}),
			...(glossary?.length ? { glossary } : {}),
			...progressFor(options),
		});
		options.onReport?.(book.summary);
		return book.epub;
	});
}

/** What translating would take: paragraphs, requests, minutes, and dollars at given prices. */
async function estimate(
	original: Bytes,
	options: EstimateOptions = {},
): Promise<Estimate> {
	return guard(async () => {
		const { book } = await inspectBook(toBytes(original));
		let only: Set<number> | undefined;
		if (options.chapters) {
			only = new Set();
			for (const number of options.chapters) {
				const chapter = book.chapters[number - 1];
				for (let i = chapter?.start ?? 0; i < (chapter?.end ?? 0); i += 1) {
					only.add(i);
				}
			}
		}
		if (options.limit) {
			const all = [...(only ?? book.units.map((_, index) => index))].sort(
				(a, b) => a - b,
			);
			only = new Set(all.slice(0, options.limit));
		}
		const result = estimateTranslation(
			book.units.map((unit) => unit.text),
			{ batchBreaks: book.chapterStarts, ...(only ? { only } : {}) },
			options.prices,
		);
		return {
			paragraphs: result.paragraphs,
			characters: result.characters,
			requests: result.requests,
			inputTokens: result.inputTokens,
			outputTokens: result.outputTokens,
			minutes: Math.max(1, Math.ceil(result.seconds / 60)),
			...(options.provider === "google"
				? { dollars: 0 }
				: result.cost == null
					? {}
					: { dollars: result.cost }),
		};
	});
}

/** The provider's translator, the model's identity (for the cache) and the cache. */
async function translatorFor(
	options: TranslatorOptions,
	targetLanguage: string,
	signal?: AbortSignal,
): Promise<{
	translator: Translator;
	modelId: string;
	cache: Map<string, BatchResult>;
	onResult?: (key: string, result: BatchResult) => Promise<void>;
}> {
	// the global fetch looked up at each request, so a page can replace it
	const fetchImpl: typeof fetch =
		options.fetch ?? ((input, init) => fetch(input, init));
	const needsKey = (provider: string) => {
		if (!options.key) {
			throw new BitextualError(
				`${provider} needs an API key: add one in the settings.`,
				"key",
			);
		}
		return options.key;
	};
	const fromSignal = signal ? { signal } : {};
	let translator: Translator;
	let model = options.model ?? "";
	if (options.provider === "google") {
		translator = perLanguage(targetLanguage, (targetLang) =>
			createGoogleTranslator({ targetLang, fetchImpl, ...fromSignal }),
		);
		model = "free";
	} else if (options.provider === "deepl") {
		const apiKey = needsKey("DeepL");
		translator = perLanguage(targetLanguage, (language) =>
			createDeeplTranslator({
				apiKey,
				targetLang: deeplTargetLanguage(language),
				fetchImpl,
				...fromSignal,
			}),
		);
	} else if (options.provider === "openrouter") {
		model ||= "openai/gpt-6-luna";
		translator = createLlmTranslator({
			url: "https://openrouter.ai/api/v1/chat/completions",
			apiKey: needsKey("OpenRouter"),
			model,
			reportCost: true,
			headers: {
				...(options.appUrl || globalThis.location
					? {
							"HTTP-Referer":
								options.appUrl ??
								`${globalThis.location.origin}${globalThis.location.pathname}`,
						}
					: {}),
				"X-Title": options.appName ?? "bitextual-epub",
			},
			fetchImpl,
			...fromSignal,
		});
	} else if (options.provider === "openai") {
		model ||= "gpt-6-luna";
		translator = createLlmTranslator({
			url: "https://api.openai.com/v1/chat/completions",
			apiKey: needsKey("OpenAI"),
			model,
			headers: {},
			fetchImpl,
			...fromSignal,
		});
	} else if (options.provider === "compatible") {
		if (!options.baseUrl) {
			throw new BitextualError(
				"An OpenAI-compatible server needs its address (baseUrl).",
			);
		}
		translator = createLlmTranslator({
			url: `${options.baseUrl.trim().replace(/\/$/, "")}/chat/completions`,
			apiKey: options.key || "none",
			model,
			headers: {},
			fetchImpl,
			...fromSignal,
		});
	} else {
		throw new BitextualError(
			`Unknown translation provider "${String(options.provider)}".`,
		);
	}
	const modelId = `${options.provider}:${model}:${options.provider === "compatible" ? (options.baseUrl ?? "") : ""}`;
	if (options.cache instanceof Map) {
		return { translator, modelId, cache: options.cache };
	}
	if (options.cache === false || typeof indexedDB === "undefined") {
		return { translator, modelId, cache: new Map() };
	}
	const store = defaultStore();
	return {
		translator,
		modelId,
		cache: new Map(await store.cacheGetAll()),
		onResult: store.cachePut,
	};
}

/**
 * A translator fixed to one language (Google, DeepL), made for the
 * language each request asks for when it isn't known beforehand (filling
 * gaps: the language of the book's translations).
 */
function perLanguage(
	known: string,
	make: (language: string) => Translator,
): Translator {
	const made = new Map<string, Translator>();
	return (request) => {
		const language = known || request.targetLanguage;
		let translator = made.get(language);
		if (translator == null) {
			translator = make(language);
			made.set(language, translator);
		}
		return translator(request);
	};
}

/** A language name for the model and a code for the book, from either. */
function language(given: string): { name: string; code: string } {
	const trimmed = given.trim();
	const code = languageCode(trimmed);
	const isCode = /^[a-z]{2,3}(-[a-z0-9]+)*$/i.test(trimmed);
	return { name: isCode ? languageName(trimmed) : trimmed, code };
}

// ------------------------------------------------------------ converting

/** A bilingual book in another layout, or as the web reader's HTML. */
async function convert(
	book: Bytes | string,
	options: ConvertOptions,
): Promise<Uint8Array | string> {
	return guard(async () => {
		const bytes = toBytes(book);
		let layout: BookInfo["layout"] = "reader";
		if (isZip(bytes)) {
			await refuseDrm(bytes);
			layout = (await describeBilingual(bytes)).layout ?? "plain";
		} else {
			await openFile(bytes, "book.html"); // says what's wrong if it isn't a reader
		}
		const to = options.to;
		const made = await convertBook(
			bytes,
			layout,
			to === "footnote" ? "footnotes" : to === "reader-html" ? "reader" : to,
			{
				...(options.paragraphBreaks
					? { paragraphBreaks: options.paragraphBreaks }
					: {}),
				...(options.chapters?.length ? { chapters: options.chapters } : {}),
				...(options.keepUntranslated ? { keepUntranslated: true } : {}),
				...(options.translationTitle
					? { translationTitle: options.translationTitle }
					: {}),
				resizeImage:
					options.resizeImage === false
						? undefined
						: (options.resizeImage ?? resizeImage),
				...(options.banner ? { banner: options.banner } : {}),
			},
		);
		return typeof made === "string" &&
			(options.bookId != null ||
				options.back ||
				options.download ||
				options.autoHide != null ||
				options.fullscreen != null)
			? withReaderOptions(made, {
					...(options.bookId != null ? { bookId: options.bookId } : {}),
					...(options.back ? { back: true } : {}),
					...(options.download ? { download: options.download } : {}),
					...(options.autoHide != null ? { autoHide: options.autoHide } : {}),
					...(options.fullscreen != null
						? { fullscreen: options.fullscreen }
						: {}),
				})
			: made;
	});
}

/**
 * A bilingual book (footnote or inline EPUB, or a web reader) taken apart:
 * the original alone and the translation alone, each an EPUB of its own.
 */
async function takeApart(
	book: Bytes | string,
	options: TakeApartOptions = {},
): Promise<{ original: Uint8Array; translation: Uint8Array }> {
	return guard(async () => {
		const bytes = toBytes(book);
		if (isZip(bytes)) {
			const layout = (await describeBilingual(bytes)).layout;
			if (layout == null) {
				throw new BitextualError(
					"This book has no translations to take apart.",
				);
			}
		}
		const [original, translation] = await Promise.all([
			convert(bytes, { ...options, to: "plain" }),
			convert(bytes, { ...options, to: "translation" }),
		]);
		return {
			original: original as Uint8Array,
			translation: translation as Uint8Array,
		};
	});
}

/** The web reader: one HTML file, the book with its translations a tap away. */
async function readerHtml(
	epub: Bytes | string,
	options: ReaderOptions = {},
): Promise<string> {
	return (await convert(epub, { ...options, to: "reader-html" })) as string;
}

// ------------------------------------------------- highlights and words

/** A passage highlighted in the reader, with the reader's note on it. */
type Highlight = {
	id: string;
	/** The paragraph's id in the reader ("p12"), and which side. */
	at: string;
	side: "src" | "tgt" | "solo";
	/** Where in the paragraph's text, in characters. */
	start: number;
	end: number;
	text: string;
	note: string;
	chapter: string;
	/** When, in ms since 1970. */
	t: number;
};

/** A word or passage looked up in the reader (a definition, or a selection's translation). */
type LookedUpWord = {
	word: string;
	/** The language it was read in (the paragraph's lang). */
	lang: string;
	/** Wiktionary's definition, shortened. */
	def: string;
	/** A selection's translation (the model's or Google's). */
	tr: string;
	/** The model's meaning in this sentence, or its notes on a selection. */
	ctx: string;
	sentence: string;
	/** The paragraph's published translation (or its original, for a word in the translation). */
	pub: string;
	book: string;
	chapter: string;
	/** The paragraph's id in the reader. */
	at: string;
	t: number;
};

/**
 * The highlights and looked-up words kept for a book read with
 * readerHtml(…, { bookId: id }), from localStorage (the page's origin):
 * empty lists in a Worker or before any.
 */
function readerNotes(id: string): {
	highlights: Highlight[];
	words: LookedUpWord[];
} {
	const read = <T>(what: string): T[] => {
		try {
			const value = JSON.parse(
				globalThis.localStorage?.getItem(`bt:lib:${id}:${what}`) ?? "[]",
			) as unknown;
			return Array.isArray(value) ? (value as T[]) : [];
		} catch {
			return [];
		}
	};
	return {
		highlights: read<Highlight>("hl"),
		words: read<LookedUpWord & { k?: string }>("words").map(
			({ k: _k, ...word }) => word,
		),
	};
}

function csv(rows: unknown[][]): string {
	const cell = (value: unknown) => {
		const text = String(value ?? "");
		return /[",\n\r]/u.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
	};
	return `\ufeff${rows.map((row) => row.map(cell).join(",")).join("\r\n")}\r\n`;
}

/**
 * Looked-up words as a spreadsheet (CSV, UTF-8) or an Anki deck (.apkg):
 * one Basic card each, the word and its sentence (the word in bold) on the
 * front, the definition and translations on the back.
 */
async function exportWords(
	words: readonly LookedUpWord[],
	options: { format: "csv" } & { deck?: string },
): Promise<string>;
async function exportWords(
	words: readonly LookedUpWord[],
	options: { format: "apkg"; deck?: string },
): Promise<Uint8Array>;
async function exportWords(
	words: readonly LookedUpWord[],
	options: { format: "csv" | "apkg"; deck?: string },
): Promise<string | Uint8Array> {
	return guard(async () => {
		if (options.format === "csv") {
			return csv([
				[
					"word",
					"language",
					"definition",
					"translation",
					"in_context",
					"sentence",
					"published_translation",
					"book",
					"chapter",
					"anchor",
					"date",
				],
				...words.map((w) => [
					w.word,
					w.lang,
					w.def,
					w.tr,
					w.ctx,
					w.sentence,
					w.pub,
					w.book,
					w.chapter,
					w.at,
					w.t ? new Date(w.t).toISOString().slice(0, 10) : "",
				]),
			]);
		}
		const cards = wordCards(words);
		return ankiPackage(cards, options.deck ? { deck: options.deck } : {});
	});
}

/** Highlights as Markdown (by chapter, notes under their passage) or CSV. */
function exportHighlights(
	highlights: readonly Highlight[],
	options: { format: "markdown" | "csv"; title?: string },
): string {
	if (options.format === "csv") {
		return csv([
			["text", "note", "chapter", "side", "anchor", "date", "book"],
			...highlights.map((h) => [
				h.text,
				h.note,
				h.chapter,
				h.side,
				h.at,
				h.t ? new Date(h.t).toISOString().slice(0, 10) : "",
				options.title ?? "",
			]),
		]);
	}
	let out = `# ${options.title ?? "Highlights"}\n\nHighlights and notes\n`;
	let last: string | undefined;
	for (const h of highlights) {
		if (h.chapter !== last) {
			out += `\n## ${h.chapter || "—"}\n\n`;
			last = h.chapter;
		}
		out += `> ${h.text.replace(/\s+/gu, " ").trim()}\n${h.note ? `\n${h.note}\n` : ""}\n`;
	}
	return out;
}

// --------------------------------------------------------------- library

type LibraryEntry = {
	id: string;
	title: string;
	kind: BookKind;
	/** When it was saved and last opened (ms since 1970). */
	added: number;
	opened: number;
	/** The book's size in bytes. */
	size: number;
	/** An original EPUB is kept with it. */
	hasOriginal: boolean;
	/** Whatever was given to put(). */
	meta: Record<string, unknown>;
	/**
	 * Where the reader is in this book, when it was read with
	 * readerHtml(…, { bookId: id }); from localStorage, so undefined where
	 * there is none (in a Worker: use readingPosition(id) on the page).
	 */
	position?: ReadingPosition;
	/** A small picture of the cover (a data: URL, ≤ ~20 KB), when the EPUB has one. */
	cover?: string;
};

/** How far into a book the reader is: percent (0–100) and the chapter's title. */
type ReadingPosition = { percent: number; chapter: string };

/** A book outside the library: for exportAll(books), and what importAll(zip, { store: false }) returns. */
type LooseBook = {
	id: string;
	title: string;
	master: Uint8Array;
	original?: Uint8Array;
	meta: Record<string, unknown>;
};

type LibraryBookData = LibraryEntry & {
	master: Uint8Array;
	original?: Uint8Array;
};

type Library = {
	/** Saved books, the most recently opened first. */
	list(): Promise<LibraryEntry[]>;
	get(id: string): Promise<LibraryBookData | undefined>;
	/** Saves a book (replacing the one with this id); returns its id. */
	put(book: {
		id?: string;
		title: string;
		/** The footnote EPUB (or any EPUB, or a web reader's HTML). */
		master: Bytes | string;
		/** The EPUB it was made from, kept beside it. */
		original?: Bytes;
		meta?: Record<string, unknown>;
	}): Promise<string>;
	remove(id: string): Promise<void>;
	/** Marks a book opened now (it moves to the top of list()). */
	touch(id: string): Promise<void>;
	/**
	 * Every book in one zip, the website's "save all books" format: the
	 * saved books, or the books given (then nothing is read from storage).
	 */
	exportAll(
		books?: (Omit<LooseBook, "master" | "original" | "meta"> & {
			master: Bytes | string;
			original?: Bytes;
			meta?: Record<string, unknown>;
		})[],
	): Promise<Uint8Array>;
	/**
	 * Books from exportAll's zip (or the website's), or one EPUB, saved;
	 * returns their ids. With { store: false }, nothing is saved: returns
	 * the books themselves.
	 */
	importAll(zip: Bytes, options?: { store?: true }): Promise<string[]>;
	importAll(zip: Bytes, options: { store: false }): Promise<LooseBook[]>;
};

type StoredBook = LibraryBook & {
	meta?: Record<string, unknown>;
	cover?: string;
};

/**
 * Where the reader is in a saved book (see ReaderOptions.bookId), from
 * localStorage: undefined where there is none (a Worker) or before the
 * book was read.
 */
function readingPosition(id: string): ReadingPosition | undefined {
	try {
		const where = JSON.parse(
			globalThis.localStorage?.getItem(`bt:lib:${id}:where`) ?? "null",
		) as { percent?: unknown; chapter?: unknown } | null;
		if (where == null || typeof where.percent !== "number") {
			return undefined;
		}
		return {
			percent: where.percent,
			chapter: typeof where.chapter === "string" ? where.chapter : "",
		};
	} catch {
		return undefined;
	}
}

function newId(): string {
	return typeof crypto.randomUUID === "function"
		? crypto.randomUUID()
		: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

/** The details kept with a book (and written to a backup's list). */
async function recordFor(
	book: {
		id?: string;
		title: string;
		meta?: Record<string, unknown>;
	},
	master: Uint8Array,
	original: Uint8Array | undefined,
	withCover: boolean,
): Promise<StoredBook> {
	const zipped = isZip(master);
	const info: BookInfo = zipped
		? ((await openFile(master, book.title))[0]?.info ?? {
				...readerInfo(""),
				layout: "plain",
			})
		: readerInfo(new TextDecoder().decode(master), book.title);
	const cover =
		withCover && zipped
			? ((await coverThumbnail(master)) ??
				(original ? await coverThumbnail(original) : undefined))
			: undefined;
	const now = Date.now();
	return {
		...info,
		title: book.title || info.title,
		id: book.id ?? newId(),
		added: now,
		opened: now,
		size: master.byteLength,
		...(original
			? {
					original:
						(await describeBilingual(original)).layout == null
							? "plain"
							: "bilingual",
				}
			: {}),
		meta: book.meta ?? {},
		...(cover ? { cover } : {}),
	};
}

let store: Store | undefined;

function defaultStore(): Store {
	store ??= createStore("bitextual-lib");
	return store;
}

/**
 * The saved books, in IndexedDB. The default `library` uses its own
 * database ("bitextual-lib"); name another to keep books elsewhere (the
 * bitextual-epub website's is "bitextual-epub", on its own origin).
 */
function openLibrary(database = "bitextual-lib"): Library {
	const books = (): Store =>
		database === "bitextual-lib" ? defaultStore() : createStore(database);
	let opened: Store | undefined;
	const db = () => {
		opened ??= books();
		return opened;
	};
	const entry = (book: StoredBook, hasOriginal: boolean): LibraryEntry => {
		const position = readingPosition(book.id);
		return {
			id: book.id,
			title: book.title,
			kind: kindOf(book.layout),
			added: book.added,
			opened: book.opened,
			size: book.size,
			hasOriginal,
			meta: book.meta ?? {},
			...(position ? { position } : {}),
			...(book.cover ? { cover: book.cover } : {}),
		};
	};
	const put: Library["put"] = (book) =>
		guard(async () => {
			const master = toBytes(book.master);
			const original = book.original ? toBytes(book.original) : undefined;
			const kept = await recordFor(book, master, original, true);
			await db().libraryDelete(kept.id);
			await db().libraryPut(kept, master, original);
			return kept.id;
		});
	/** The books in a backup, without saving them. */
	const unpack = async (zip: Bytes): Promise<LooseBook[]> => {
		const books: LooseBook[] = [];
		for (const opened of await openFile(toBytes(zip), "library.zip")) {
			const info = opened.info as Partial<StoredBook>;
			books.push({
				id: typeof info.id === "string" && info.id ? info.id : newId(),
				title: opened.info.title,
				master: opened.book,
				...(opened.originalBook ? { original: opened.originalBook } : {}),
				meta: info.meta ?? {},
			});
		}
		return books;
	};
	return {
		list: async () => {
			const all = (await db().libraryList()) as StoredBook[];
			return all.map((book) => entry(book, book.original != null));
		},
		get: async (id) => {
			const book = (await db().libraryList()).find((b) => b.id === id) as
				| StoredBook
				| undefined;
			const master = book && (await db().libraryGet(id));
			if (!book || !master) {
				return undefined;
			}
			const original = await db().libraryStoredOriginal(id);
			return {
				...entry(book, original != null),
				master,
				...(original ? { original } : {}),
			};
		},
		put,
		remove: (id) => db().libraryDelete(id),
		touch: (id) => db().libraryTouch(id),
		exportAll: (given) =>
			guard(async () => {
				const books = [];
				if (given) {
					for (const book of given) {
						const master = toBytes(book.master);
						const original = book.original ? toBytes(book.original) : undefined;
						books.push({
							info: await recordFor(book, master, original, false),
							book: master,
							...(original ? { original } : {}),
						});
					}
					return exportLibrary(books);
				}
				for (const book of await db().libraryList()) {
					const data = await db().libraryGet(book.id);
					if (!data) {
						continue;
					}
					const original = await db().libraryStoredOriginal(book.id);
					const { cover: _cover, ...info } = book as StoredBook;
					books.push({
						info,
						book: data,
						...(original ? { original } : {}),
					});
				}
				return exportLibrary(books);
			}),
		importAll: ((zip: Bytes, options?: { store?: boolean }) =>
			guard(async () => {
				const books = await unpack(zip);
				if (options?.store === false) {
					return books;
				}
				const ids: string[] = [];
				for (const book of books) {
					ids.push(
						await put({
							title: book.title,
							master: book.master,
							...(book.original ? { original: book.original } : {}),
							meta: book.meta,
						}),
					);
				}
				return ids;
			})) as Library["importAll"],
	};
}

const library: Library = openLibrary();

// ------------------------------------------------------------- describing the API

/** The functions and their options, for an About page. */
function describe() {
	return {
		name: "bitextual",
		version,
		homepage: "https://github.com/anaxonda/bitextual-epub",
		docs: "https://github.com/anaxonda/bitextual-epub/blob/main/docs/bundle-api.md",
		functions: [
			{
				name: "describeEpub",
				summary:
					"What a book is: title, author, language, chapters, and kind (plain, footnote, inline or reader-html).",
				options: {},
			},
			{
				name: "pair",
				summary:
					"An original and its published translation aligned into a footnote EPUB.",
				options: {
					repair: "restore chapter headings from the translation (true)",
					fillGaps:
						"machine-translate what the translation lacks: none, notes, passages, all",
					keepUnmatched:
						"keep parts only the translation has, as ✻ footnotes (false)",
					translator: "the provider for fillGaps",
					paragraphBreaks: "lines, slash or none",
				},
			},
			{
				name: "translate",
				summary: "A book machine-translated into a footnote EPUB.",
				options: {
					provider: "google, openrouter, openai, compatible, deepl",
					key: "the provider's API key (sent only to the provider)",
					model: "the model",
					baseUrl: "compatible: the server's address",
					targetLanguage: "a language name or code",
					chapters: "1-based chapter numbers (all)",
					limit: "only the first N paragraphs",
					glossary: "terms to use, 'source = target' lines",
					cache: "reuse finished batches (true)",
				},
			},
			{
				name: "estimate",
				summary:
					"Paragraphs, requests, minutes and dollars a translation takes.",
				options: { chapters: "", limit: "", prices: "dollars per token" },
			},
			{
				name: "convert",
				summary:
					"A book (EPUB or web reader) as footnote, inline, plain (the original alone), translation (the translation alone) or reader-html.",
				options: {
					to: "footnote, inline, plain, translation, reader-html",
					paragraphBreaks: "lines, slash or none",
					chapters: "1-based chapter numbers from describeEpub (all)",
					keepUntranslated:
						"translation: keep paragraphs without one, in the original language",
					translationTitle: "translation: the book's title",
				},
			},
			{
				name: "takeApart",
				summary: "A bilingual book as two EPUBs: { original, translation }.",
				options: { chapters: "", keepUntranslated: "", translationTitle: "" },
			},
			{
				name: "readerNotes",
				summary:
					"The highlights and looked-up words kept for a book read with bookId.",
				options: {},
			},
			{
				name: "exportWords",
				summary: "Looked-up words as CSV or an Anki deck (.apkg).",
				options: { format: "csv or apkg", deck: "the deck's name" },
			},
			{
				name: "exportHighlights",
				summary: "Highlights and notes as Markdown or CSV.",
				options: { format: "markdown or csv", title: "" },
			},
			{
				name: "readerHtml",
				summary:
					"The web reader: one HTML file with the book and its translations.",
				options: {
					banner: "{ text, href }",
					resizeImage: "false keeps pictures",
					bookId: "keep the reading position under a saved book's id",
					back: "a back button that posts 'close' to the parent",
					download:
						"true or { formats, chapters, anki }: a Download menu posting { type: 'download', format, paragraphBreaks, chapters } to the parent",
					autoHide: "false keeps the toolbar in view",
					fullscreen: "false leaves out the full-screen button",
				},
			},
			{
				name: "library",
				summary:
					"Saved books in IndexedDB: list, get, put, remove, touch, exportAll, importAll.",
				options: {},
			},
		],
	};
}

// --------------------------------------------------------------- helpers

function kindOf(layout: BookInfo["layout"]): BookKind {
	return layout === "footnotes"
		? "footnote"
		: layout === "reader"
			? "reader-html"
			: layout;
}

function toBytes(input: Bytes | string): Uint8Array {
	if (typeof input === "string") {
		return new TextEncoder().encode(input);
	}
	return input instanceof Uint8Array ? input : new Uint8Array(input);
}

function progressFor(options: RunOptions) {
	const { onProgress, signal } = options;
	return {
		...(signal ? { signal } : {}),
		...(onProgress
			? {
					onProgress: (phase: string, done = 0, total = 0, cost = 0) =>
						onProgress(done, total, phase, cost),
				}
			: {}),
	};
}

/** Every failure as a BitextualError with a plain message and, where it matters, a code. */
async function guard<T>(run: () => Promise<T>): Promise<T> {
	try {
		return await run();
	} catch (error) {
		throw friendlyError(error);
	}
}

/** Android's compact drop-down lists, for a page of its own (CSS and script text). */
export { PICKER_CSS, PICKER_SCRIPT } from "@bitextual/core/reader-picker.ts";
