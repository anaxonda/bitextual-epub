// The work behind both the website's worker (worker.ts) and the browser
// bundle (lib.ts): reading, aligning, translating, converting and packing
// books, written once. Nothing here touches the page or posts messages;
// progress goes to a callback and failures are BitextualErrors whose
// message can be shown as it is.

import type { AlignmentReport } from "@bitextual/core/align.ts";
import {
	createTranslatedEpub,
	type ParagraphBreaks,
} from "@bitextual/core/bilingual-epub.ts";
import {
	type BookForTranslation,
	findGaps,
	type GapKind,
	readBookForTranslation,
} from "@bitextual/core/book.ts";
import {
	DRM_MESSAGE,
	describeEpub,
	drmProtection,
	type EpubDescription,
	footnotesToInline,
	footnotesToPlain,
	inlineToFootnotes,
	isReaderHtml,
	shortCode,
	upgradeReaderHtml,
	withParagraphBreaks,
} from "@bitextual/core/convert.ts";
import {
	alignBooks,
	bilingualEpubFromAlignment,
	type DictionaryLoader,
} from "@bitextual/core/pipeline.ts";
import { createReaderHtml, type ResizeImage } from "@bitextual/core/reader.ts";
import {
	readerChapters,
	readerToEpub,
	readerWithChapters,
} from "@bitextual/core/reader-epub.ts";
import {
	footnotesToTranslation,
	selectChapters,
	withTranslationTitle,
} from "@bitextual/core/take-apart.ts";
import {
	type BatchResult,
	estimateTranslation,
	FatalLlmError,
	type GlossaryTerm,
	languageCode,
	type Translator,
	translatePassages,
} from "@bitextual/core/translate.ts";
import JSZip from "jszip";

export {
	BitextualError,
	bookInfo,
	cancellable,
	convertBook,
	coverThumbnail,
	exportLibrary,
	fileName,
	fileNameFor,
	friendlyError,
	inspectBook,
	isZip,
	openFile,
	pairBooks,
	readBook,
	readerChapterList,
	readerInfo,
	refuseDrm,
	resizeImage,
	translateBook,
	translateFill,
};
export type {
	BookInfo,
	ChapterInfo,
	ConvertBookOptions,
	ErrorCode,
	Fill,
	Made,
	OpenedBook,
	Output,
	Progress,
};

/** What the library keeps about a book besides the book itself. */
type BookInfo = Omit<EpubDescription, "layout"> & {
	/** "plain": any EPUB, without translations. */
	layout: "plain" | "footnotes" | "inline" | "reader";
};

/** A book brought in, and the EPUB it came from when that differs. */
type OpenedBook = {
	book: Uint8Array;
	info: BookInfo;
	original?: "plain" | "bilingual";
	originalBook?: Uint8Array;
};

/**
 * What a book can be made into: the footnote or inline EPUB, the web
 * reader, the original alone ("plain") or the translation alone.
 */
type Output = "footnotes" | "inline" | "reader" | "plain" | "translation";

type ChapterInfo = {
	number: number;
	title: string;
	paragraphs: number;
	/** Estimated tokens, priced on the page for whichever model is chosen. */
	inputTokens: number;
	outputTokens: number;
	seconds: number;
};

/** Where a long job is: its phase, and for translating, how far and the cost so far. */
type Progress = (
	phase: string,
	done?: number,
	total?: number,
	cost?: number,
) => void;

/** Machine-translating what a published translation lacks. */
type Fill = {
	which: GapKind;
	translator: Translator;
	/** Identifies the model, so a cache from another model is not reused. */
	modelId: string;
	/** Finished batches, reused; new ones are added. */
	cache: Map<string, BatchResult>;
	onResult?: (key: string, result: BatchResult) => Promise<void>;
};

/** A book made: the footnote EPUB and what was done, in plain words. */
type Made = { epub: Uint8Array; title: string; summary: string[] };

type ErrorCode =
	| "drm"
	| "rate-limit"
	| "key"
	| "credit"
	| "cancelled"
	| "network"
	| "format";

/** An error whose message can be shown to people as it is. */
class BitextualError extends Error {
	readonly code: ErrorCode | undefined;

	constructor(message: string, code?: ErrorCode) {
		super(message);
		this.name = "BitextualError";
		this.code = code;
	}
}

function isZip(bytes: Uint8Array): boolean {
	return bytes[0] === 0x50 && bytes[1] === 0x4b;
}

async function readBook(
	bytes: ArrayBuffer | Uint8Array,
): Promise<BookForTranslation> {
	await refuseDrm(bytes);
	return readBookForTranslation(bytes);
}

/** A DRM-protected EPUB can't be read: say so plainly. */
async function refuseDrm(bytes: ArrayBuffer | Uint8Array): Promise<void> {
	let zip: JSZip;
	try {
		zip = await JSZip.loadAsync(bytes);
	} catch {
		return; // not a zip: reading it says what's wrong
	}
	if (await drmProtection(zip)) {
		throw new BitextualError(DRM_MESSAGE, "drm");
	}
}

/** A book's title and chapters, each with what translating it would take. */
async function inspectBook(bytes: ArrayBuffer | Uint8Array): Promise<{
	title: string;
	chapters: ChapterInfo[];
	book: BookForTranslation;
}> {
	const book = await readBook(bytes);
	return {
		title: book.title,
		book,
		chapters: book.chapters.map((chapter) => {
			const estimate = estimateTranslation(
				book.units.map((unit) => unit.text),
				{
					only: range(chapter.start, chapter.end),
					batchBreaks: book.chapterStarts,
				},
			);
			return {
				number: chapter.number,
				title: chapter.title,
				paragraphs: chapter.paragraphs,
				inputTokens: estimate.inputTokens,
				outputTokens: estimate.outputTokens,
				seconds: estimate.seconds,
			};
		}),
	};
}

/** Stops a translation between batches once the signal is aborted. */
function cancellable(translator: Translator, signal?: AbortSignal): Translator {
	if (signal == null) {
		return translator;
	}
	return async (request) => {
		signal.throwIfAborted();
		return translator(request);
	};
}

/** An original and its published translation made into a footnote EPUB. */
async function pairBooks(
	original: Uint8Array,
	translation: Uint8Array,
	options: {
		loadDictionary: DictionaryLoader;
		repair?: boolean;
		paragraphBreaks?: ParagraphBreaks;
		keepUnmatched?: boolean;
		fill?: Fill;
		onProgress?: Progress;
		signal?: AbortSignal;
	},
): Promise<Made> {
	const progress: Progress = options.onProgress ?? (() => {});
	options.signal?.throwIfAborted();
	progress("Reading both books");
	await refuseDrm(original);
	await refuseDrm(translation);
	const books = await alignBooks(original, translation, options.loadDictionary);
	options.signal?.throwIfAborted();
	progress("Writing the book");
	// The footnote EPUB is the master copy; other formats are made from it.
	const { epub, repaired } = await bilingualEpubFromAlignment(
		books,
		"footnotes",
		{
			repair: options.repair ?? true,
			paragraphBreaks: options.paragraphBreaks ?? "lines",
			keepUnmatched: options.keepUnmatched ?? false,
		},
	);
	const summary = describeAlignment(
		books.report,
		books.dictionaryFound,
		repaired.length,
		options.keepUnmatched ?? false,
	);
	const filled = options.fill
		? await fillGaps(epub, options.fill, summary, progress, options.signal)
		: epub;
	// the translation's own title, for taking the book apart later
	const translationTitle = await describeEpub(translation)
		.then((described) => described.title)
		.catch(() => "");
	return {
		epub: await withTranslationTitle(filled, translationTitle),
		title: books.title,
		summary,
	};
}

/** A bilingual book's gaps machine-translated. */
async function translateFill(
	book: Uint8Array,
	layout: "footnotes" | "inline",
	fill: Fill,
	options: { onProgress?: Progress; signal?: AbortSignal } = {},
): Promise<{ epub: Uint8Array; summary: string[] }> {
	const progress: Progress = options.onProgress ?? (() => {});
	progress("Reading the book");
	const epub = layout === "inline" ? await inlineToFootnotes(book) : book;
	const summary: string[] = [];
	const filled = await fillGaps(epub, fill, summary, progress, options.signal);
	return { epub: filled, summary };
}

/**
 * Machine-translates what a footnote EPUB's translation lacks; says what
 * was done in the summary.
 */
async function fillGaps(
	epub: Uint8Array,
	fill: Fill,
	summary: string[],
	progress: Progress,
	signal?: AbortSignal,
): Promise<Uint8Array> {
	const { book, only, language, languageName } = await findGaps(
		epub,
		fill.which,
	);
	if (only.size === 0) {
		summary.push(
			fill.which === "notes"
				? "The book has no footnotes of its own to translate."
				: "Nothing the translation lacks needed translating.",
		);
		return epub;
	}
	progress("Translating the gaps", 0, only.size, 0);
	let spent = 0;
	const pairs = await translatePassages(
		book.units.map((unit) => unit.text),
		{
			targetLanguage: languageName,
			translator: cancellable(fill.translator, signal),
			only,
			batchBreaks: book.chapterStarts,
			cache: fill.cache,
			onResult: fill.onResult ?? (async () => {}),
			modelId: fill.modelId,
			onProgress: (done, all, cost) => {
				spent = cost;
				progress("Translating the gaps", done, all, cost);
			},
		},
	);
	progress("Writing the book");
	const translations = pairs.map(([, translation]) => translation[0] ?? "");
	const filled = await createTranslatedEpub(
		book.bytes.slice(0),
		book.spine,
		book.units,
		translations,
		language,
		"footnotes",
		{ machineTranslation: true },
	);
	const count = translations.filter(Boolean).length;
	const what =
		fill.which === "notes"
			? `of the book's own footnote${count === 1 ? "" : "s"}`
			: `paragraph${count === 1 ? "" : "s"} the translation lacked`;
	summary.push(
		`${count} ${what} machine-translated${spent > 0 ? ` (${spent < 0.01 ? "under a cent" : `$${spent.toFixed(2)}`})` : ""}, marked as such.`,
	);
	return filled;
}

/** A book machine-translated, all of it or the chosen chapters. */
async function translateBook(
	bytes: Uint8Array | ArrayBuffer,
	options: {
		/** The language's name, for the model ("English"). */
		targetLanguage: string;
		/** Its code, for the book; from the name when unset. */
		languageCode?: string;
		translator: Translator;
		modelId: string;
		/** 1-based chapter numbers; every chapter when unset. */
		chapters?: number[];
		limit?: number;
		glossary?: GlossaryTerm[];
		cache: Map<string, BatchResult>;
		onResult?: (key: string, result: BatchResult) => Promise<void>;
		onProgress?: Progress;
		signal?: AbortSignal;
	},
): Promise<Made> {
	const progress: Progress = options.onProgress ?? (() => {});
	const book = await readBook(bytes);
	const passages = book.units.map((unit) => unit.text);
	const only = new Set<number>();
	const chosen = options.chapters ?? book.chapters.map((c) => c.number);
	for (const number of chosen) {
		const chapter = book.chapters[number - 1];
		if (chapter) {
			for (let i = chapter.start; i < chapter.end; i += 1) {
				only.add(i);
			}
		}
	}
	if (book.chapters.length === 0 && options.chapters == null) {
		for (let i = 0; i < passages.length; i += 1) {
			only.add(i);
		}
	}
	const total = options.limit ? Math.min(options.limit, only.size) : only.size;
	progress("Translating", 0, total, 0);
	const pairs = await translatePassages(passages, {
		targetLanguage: options.targetLanguage,
		translator: cancellable(options.translator, options.signal),
		only,
		batchBreaks: book.chapterStarts,
		...(options.limit ? { limit: options.limit } : {}),
		...(options.glossary ? { glossary: options.glossary } : {}),
		cache: options.cache,
		onResult: options.onResult ?? (async () => {}),
		modelId: options.modelId,
		onProgress: (done, all, cost) => progress("Translating", done, all, cost),
	});
	progress("Writing the book");
	const translations = pairs.map(([, translation]) => translation[0] ?? "");
	const epub = await createTranslatedEpub(
		book.bytes.slice(0),
		book.spine,
		book.units,
		translations,
		options.languageCode ?? languageCode(options.targetLanguage),
		"footnotes",
		{ machineTranslation: true },
	);
	const translated = translations.filter(Boolean).length;
	return {
		epub,
		title: book.title,
		summary: [
			`${translated} paragraph${translated === 1 ? "" : "s"} translated into ${options.targetLanguage}, labelled as machine translation.`,
		],
	};
}

/** What the library keeps about a footnote EPUB just made. */
async function bookInfo(epub: Uint8Array, title: string): Promise<BookInfo> {
	const described = await describeEpub(epub);
	return {
		...described,
		title: described.title || title,
		layout: described.layout ?? "plain",
	};
}

/** What can be told about a web reader's HTML. */
function readerInfo(html: string, name = ""): BookInfo {
	const attr = (attribute: string) =>
		html.match(new RegExp(`<html[^>]*\\s${attribute}="([^"]*)"`, "u"))?.[1] ??
		"";
	return {
		layout: "reader",
		title:
			unescapeHtml(
				html.match(/<title>([\s\S]*?)<\/title>/u)?.[1]?.trim() ?? "",
			) || name.replace(/\.html?$/iu, ""),
		author: unescapeHtml(
			html.match(/<p class="author">([\s\S]*?)<\/p>/u)?.[1]?.trim() ?? "",
		),
		machine:
			html.includes("bitextual-machine-translation") ||
			/class="tgt[^"]*\bmt\b/u.test(html) ||
			/class="mt-note">The translation is machine-made/u.test(html),
		sourceLang: attr("data-source-code") || attr("lang"),
		targetLang: /<html\b[^>]*\sdata-plain[\s>=]/u.test(html)
			? ""
			: shortCode(attr("data-target-code")),
	};
}

type ConvertBookOptions = {
	paragraphBreaks?: ParagraphBreaks;
	resizeImage?: ResizeImage | undefined;
	banner?: { text: string; href: string };
	/**
	 * Only these chapters (1-based): describeEpub's numbers for an EPUB, the
	 * reader's sections for a web reader.
	 */
	chapters?: readonly number[] | undefined;
	/** The translation alone: paragraphs without one kept in the original's language. */
	keepUntranslated?: boolean | undefined;
	/** The translation alone: its book's title. */
	translationTitle?: string | undefined;
};

/**
 * A saved book in another format: an EPUB (footnotes, inline, the original
 * alone or the translation alone) or the web reader's HTML. A web reader
 * can be made into any of them too: its own content is the book.
 */
async function convertBook(
	input: Uint8Array,
	layout: BookInfo["layout"],
	output: Output,
	options: ConvertBookOptions = {},
): Promise<Uint8Array | string> {
	const chapters = options.chapters?.length ? options.chapters : undefined;
	if (layout === "reader") {
		const html = upgradeReaderHtml(new TextDecoder().decode(input));
		if (output === "reader") {
			return chapters ? readerWithChapters(html, chapters) : html;
		}
		const epub = await readerToEpub(html, chapters ? { chapters } : {});
		const plainReader = /<html\b[^>]*\sdata-plain[\s>=]/u.test(html);
		return convertBook(epub, plainReader ? "plain" : "footnotes", output, {
			...options,
			chapters: undefined,
		});
	}
	// An inline book is turned into footnotes first; every format is made
	// from those. (A plain book is read as it is.)
	let book = layout === "inline" ? await inlineToFootnotes(input) : input;
	if (chapters) {
		book = await selectChapters(book, chapters);
	}
	if (output === "plain") {
		return layout === "plain" ? book : footnotesToPlain(book);
	}
	if (layout === "plain" && output !== "reader") {
		throw new BitextualError(
			"This book has no translations yet: download the original EPUB, or add a translation first.",
		);
	}
	if (output === "reader") {
		return createReaderHtml(book, {
			...(options.resizeImage ? { resizeImage: options.resizeImage } : {}),
			...(options.banner ? { banner: options.banner } : {}),
		});
	}
	const styled = await withParagraphBreaks(
		book,
		options.paragraphBreaks ?? "lines",
	);
	if (output === "translation") {
		return footnotesToTranslation(styled, {
			...(options.keepUntranslated ? { keepUntranslated: true } : {}),
			...(options.translationTitle ? { title: options.translationTitle } : {}),
			splitParagraphs: (options.paragraphBreaks ?? "lines") === "lines",
		});
	}
	return output === "inline" ? footnotesToInline(styled) : styled;
}

/** A web reader's chapters (its sections), numbered as its contents lists them. */
function readerChapterList(html: string) {
	return readerChapters(html);
}

/** A file chosen from the device: any EPUB, a web reader or a saved library. */
async function openFile(
	bytes: Uint8Array,
	name: string,
): Promise<OpenedBook[]> {
	if (!isZip(bytes)) {
		const html = new TextDecoder().decode(bytes);
		if (!isReaderHtml(html)) {
			throw new BitextualError(
				`${name} isn't a web reader made by bitextual-epub. Open an EPUB, or a reader's .html file.`,
				"format",
			);
		}
		const upgraded = new TextEncoder().encode(upgradeReaderHtml(html));
		return [{ book: upgraded, info: readerInfo(html, name) }];
	}
	const zipFile = await JSZip.loadAsync(bytes);
	const list = await zipFile.file("bitextual-library.json")?.async("text");
	if (list != null) {
		const entries = JSON.parse(list) as {
			file: string;
			info: BookInfo & { original?: "plain" | "bilingual" };
			original?: string;
		}[];
		const books: OpenedBook[] = [];
		for (const entry of entries) {
			const book = await zipFile.file(entry.file)?.async("uint8array");
			if (!book) {
				continue;
			}
			const { original, ...info } = entry.info;
			const originalBook = entry.original
				? await zipFile.file(entry.original)?.async("uint8array")
				: undefined;
			books.push({
				book:
					info.layout === "reader"
						? new TextEncoder().encode(
								upgradeReaderHtml(new TextDecoder().decode(book)),
							)
						: book,
				info,
				...(original ? { original } : {}),
				...(originalBook ? { originalBook } : {}),
			});
		}
		return books;
	}
	if (zipFile.file("META-INF/container.xml") == null) {
		throw new BitextualError(
			`${name} isn't an EPUB, a web reader or a saved library.`,
			"format",
		);
	}
	if (await drmProtection(zipFile)) {
		throw new BitextualError(DRM_MESSAGE, "drm");
	}
	// Any EPUB: a plain one is read as it is; a translation can be added
	// to it later. It is kept as uploaded, the original of the book.
	const described = await describeEpub(bytes);
	const info: BookInfo = {
		...described,
		title: described.title || name.replace(/\.k?epub$/iu, ""),
		layout: described.layout ?? "plain",
	};
	const original = described.layout == null ? "plain" : "bilingual";
	return [{ book: bytes, info, original }];
}

/** Saved books as one file, to keep or to move to another device. */
async function exportLibrary(
	books: { info: BookInfo; book: Uint8Array; original?: Uint8Array }[],
): Promise<Uint8Array> {
	const zip = new JSZip();
	const used = new Set<string>();
	const entries = books.map(({ info, book, original }) => {
		const base = fileName(info.title || "book");
		let name = base;
		for (let n = 2; used.has(name); n += 1) {
			name = `${base}-${n}`;
		}
		used.add(name);
		const file = `books/${name}${info.layout === "reader" ? ".html" : ".epub"}`;
		zip.file(file, book);
		if (original) {
			zip.file(`originals/${name}.epub`, original);
			return { file, info, original: `originals/${name}.epub` };
		}
		return { file, info };
	});
	zip.file("bitextual-library.json", JSON.stringify(entries, null, 1));
	return zip.generateAsync({ type: "uint8array" });
}

function describeAlignment(
	report: AlignmentReport,
	dictionaryFound: boolean,
	repaired: number,
	keepUnmatched: boolean,
): string[] {
	const lines: string[] = [];
	const pairs = report.aligned_pairs;
	const withTranslation = pairs - report.empty_target_pairs;
	lines.push(
		`${withTranslation} of ${pairs} passages matched with a translation (${pairs ? Math.round((100 * withTranslation) / pairs) : 0}%).`,
	);
	if (report.source_sections > 1) {
		lines.push(
			`${report.matched_sections} of ${report.source_sections} chapters paired with the translation's chapters.`,
		);
	}
	if (repaired > 0) {
		lines.push(
			`Restored ${repaired} chapter heading${repaired === 1 ? "" : "s"} the original was missing, from the translation.`,
		);
	}
	const count = (items: AlignmentReport["left_out"]) =>
		items.reduce((sum, item) => sum + item.paragraphs, 0);
	const kept = keepUnmatched
		? count(report.left_out.filter((item) => item.worthKeeping))
		: 0;
	if (kept > 0) {
		lines.push(
			`${kept} paragraph${kept === 1 ? "" : "s"} only the translation has ${kept === 1 ? "is" : "are"} in the book as ✻ footnotes.`,
		);
	}
	const out = report.left_out.filter(
		(item) => !(keepUnmatched && item.worthKeeping),
	);
	const left = count(out);
	if (left > 0) {
		const most = out.reduce((a, b) => (b.characters > a.characters ? b : a));
		lines.push(
			`${left} paragraph${left === 1 ? "" : "s"} of the translation match${left === 1 ? "es" : ""} nothing in the original and ${left === 1 ? "isn't" : "aren't"} in the book. The longest part starts “${most.starts}…”`,
		);
	}
	if (!dictionaryFound) {
		lines.push(
			"No word list for this language pair, so matching relied on sentence lengths and shared names; check a few chapters.",
		);
	}
	return lines;
}

function unescapeHtml(text: string): string {
	return text
		.replace(/&lt;/gu, "<")
		.replace(/&gt;/gu, ">")
		.replace(/&quot;/gu, '"')
		.replace(/&#39;/gu, "'")
		.replace(/&amp;/gu, "&");
}

function range(start: number, end: number): Set<number> {
	return new Set(Array.from({ length: end - start }, (_, i) => start + i));
}

function fileName(title: string): string {
	return (
		title
			.normalize("NFKD")
			.replace(/[\u0300-\u036f]/g, "")
			.replace(/[^\w\s-]/g, "")
			.trim()
			.replace(/\s+/g, "-")
			.slice(0, 80) || "book"
	);
}

function fileNameFor(title: string, output: Output): string {
	const base = fileName(title || "book");
	if (output === "reader") {
		return `${base}.html`;
	}
	const kind =
		output === "inline"
			? ".inline"
			: output === "plain"
				? ".original"
				: output === "translation"
					? ".translation"
					: "";
	return `${base}${kind}.epub`;
}

/** Any failure as a BitextualError, its message in plain words. */
function friendlyError(error: unknown): BitextualError {
	if (error instanceof BitextualError) {
		return error;
	}
	if (
		error != null &&
		typeof error === "object" &&
		"name" in error &&
		error.name === "AbortError"
	) {
		return new BitextualError("Cancelled.", "cancelled");
	}
	const text = error instanceof Error ? error.message : String(error);
	if (error instanceof FatalLlmError || /\b(401|403)\b/.test(text)) {
		if (/401|invalid|unauthori[sz]ed|no auth/i.test(text)) {
			return new BitextualError(
				"The provider didn't accept the key. Check it, or connect again.",
				"key",
			);
		}
		if (/402|credit|insufficient|limit/i.test(text)) {
			return new BitextualError(
				"The provider says the key is out of credit or over its limit. Raise the limit, then try again: finished parts are kept.",
				"credit",
			);
		}
	}
	if (/402|credit|insufficient/i.test(text)) {
		return new BitextualError(
			"The provider says the key is out of credit. Add credit, then try again: finished parts are kept.",
			"credit",
		);
	}
	if (/free limit|\b429\b|rate.?limit/i.test(text)) {
		return new BitextualError(text, "rate-limit");
	}
	if (/Failed to fetch|NetworkError|Load failed/i.test(text)) {
		return new BitextualError(
			"Couldn't reach the provider. Check your connection (and, for a local server, that it allows this site), then try again.",
			"network",
		);
	}
	if (/zip|central directory|not an epub|container\.xml/i.test(text)) {
		return new BitextualError(
			"That file doesn't look like an EPUB. Choose an .epub file.",
			"format",
		);
	}
	return new BitextualError(text);
}

/**
 * Large pictures made smaller for the web reader: drawn at most maxSide
 * pixels on the long side and saved as JPEG (or, for pictures that may be
 * transparent, WebP where the browser can write it, else PNG). Undefined
 * where the browser can't (no OffscreenCanvas): kept as they are.
 */
const resizeImage: ResizeImage = async (bytes, type, maxSide) => {
	if (
		typeof OffscreenCanvas === "undefined" ||
		typeof createImageBitmap === "undefined"
	) {
		return undefined;
	}
	const bitmap = await createImageBitmap(
		new Blob([bytes as Uint8Array<ArrayBuffer>], { type }),
	);
	try {
		const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
		const width = Math.max(1, Math.round(bitmap.width * scale));
		const height = Math.max(1, Math.round(bitmap.height * scale));
		const canvas = new OffscreenCanvas(width, height);
		const context = canvas.getContext("2d");
		if (!context) {
			return undefined;
		}
		context.imageSmoothingQuality = "high";
		context.drawImage(bitmap, 0, 0, width, height);
		const opaque = type === "image/jpeg";
		const blob = await canvas.convertToBlob(
			opaque
				? { type: "image/jpeg", quality: 0.85 }
				: { type: "image/webp", quality: 0.85 },
		);
		return { bytes: new Uint8Array(await blob.arrayBuffer()), type: blob.type };
	} finally {
		bitmap.close();
	}
};

/**
 * A small picture of an EPUB's cover (at most 160 pixels tall, as a JPEG
 * data: URL of about 20 KB at most), for a list of books. Undefined when
 * the book names no cover image, or where the browser can't draw one (no
 * OffscreenCanvas).
 */
async function coverThumbnail(epub: Uint8Array): Promise<string | undefined> {
	if (
		typeof OffscreenCanvas === "undefined" ||
		typeof createImageBitmap === "undefined"
	) {
		return undefined;
	}
	try {
		const zip = await JSZip.loadAsync(epub);
		const container = await zip.file("META-INF/container.xml")?.async("string");
		const opfPath = container?.match(/full-path="([^"]+)"/)?.[1] ?? "";
		const opf = (await zip.file(opfPath)?.async("string")) ?? "";
		const items = [...opf.matchAll(/<(?:\w+:)?item\b[^>]*>/gu)].map(([tag]) => {
			const attr = (name: string) =>
				tag.match(
					new RegExp(`\\s${name}\\s*=\\s*["']([^"']*)["']`, "u"),
				)?.[1] ?? "";
			return {
				id: attr("id"),
				href: attr("href"),
				type: attr("media-type"),
				properties: attr("properties"),
			};
		});
		const images = items.filter((item) => item.type.startsWith("image/"));
		const named =
			opf.match(
				/<meta\b[^>]*name=["']cover["'][^>]*content=["']([^"']+)["']/u,
			)?.[1] ??
			opf.match(
				/<meta\b[^>]*content=["']([^"']+)["'][^>]*name=["']cover["']/u,
			)?.[1];
		const cover =
			images.find((item) => /(^|\s)cover-image(\s|$)/u.test(item.properties)) ??
			images.find((item) => named != null && item.id === named) ??
			images.find((item) => /cover/iu.test(`${item.id} ${item.href}`));
		if (!cover || cover.type === "image/svg+xml") {
			return undefined;
		}
		const base = opfPath.includes("/")
			? opfPath.slice(0, opfPath.lastIndexOf("/") + 1)
			: "";
		const path = decodeURIComponent(`${base}${cover.href}`)
			.split("/")
			.reduce<string[]>((parts, part) => {
				if (part === "..") {
					parts.pop();
				} else if (part !== "." && part !== "") {
					parts.push(part);
				}
				return parts;
			}, [])
			.join("/");
		const bytes = await zip.file(path)?.async("uint8array");
		if (!bytes) {
			return undefined;
		}
		const bitmap = await createImageBitmap(
			new Blob([bytes as Uint8Array<ArrayBuffer>], { type: cover.type }),
		);
		try {
			for (const [tall, quality] of [
				[160, 0.75],
				[120, 0.6],
				[90, 0.5],
			] as const) {
				const scale = Math.min(1, tall / bitmap.height);
				const width = Math.max(1, Math.round(bitmap.width * scale));
				const height = Math.max(1, Math.round(bitmap.height * scale));
				const canvas = new OffscreenCanvas(width, height);
				const context = canvas.getContext("2d");
				if (!context) {
					return undefined;
				}
				// a white page under transparent covers, for JPEG
				context.fillStyle = "#fff";
				context.fillRect(0, 0, width, height);
				context.imageSmoothingQuality = "high";
				context.drawImage(bitmap, 0, 0, width, height);
				const blob = await canvas.convertToBlob({
					type: "image/jpeg",
					quality,
				});
				if (blob.size <= 15_000) {
					return `data:${blob.type};base64,${base64(new Uint8Array(await blob.arrayBuffer()))}`;
				}
			}
			return undefined;
		} finally {
			bitmap.close();
		}
	} catch {
		return undefined;
	}
}

function base64(bytes: Uint8Array): string {
	let text = "";
	for (let i = 0; i < bytes.length; i += 0x8000) {
		text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
	}
	return btoa(text);
}
