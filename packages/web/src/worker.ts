// The website's background worker: aligning, translating and writing books
// happen here, so the page stays responsive. Everything runs in the
// browser; text leaves it only for the translation provider the user chose.

import type { AlignmentReport } from "@bitextual/core/align.ts";
import {
	type BilingualEpubMode,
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
	inlineToFootnotes,
	isReaderHtml,
	upgradeReaderHtml,
	withParagraphBreaks,
} from "@bitextual/core/convert.ts";
import {
	alignBooks,
	bilingualEpubFromAlignment,
} from "@bitextual/core/pipeline.ts";
import { createReaderHtml, type ResizeImage } from "@bitextual/core/reader.ts";
import {
	type BatchResult,
	createLlmTranslator,
	estimateTranslation,
	FatalLlmError,
	type LlmConfig,
	languageCode,
	translatePassages,
} from "@bitextual/core/translate.ts";
import JSZip from "jszip";
import { cacheGetAll, cachePut } from "./store.ts";

export type { BookInfo, ChapterInfo, FromWorker, OpenedBook, Output, ToWorker };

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

type Output = "footnotes" | "inline" | "reader";

type ChapterInfo = {
	number: number;
	title: string;
	paragraphs: number;
	/** Estimated tokens, priced on the page for whichever model is chosen. */
	inputTokens: number;
	outputTokens: number;
	seconds: number;
};

type ToWorker =
	| { type: "inspect"; id: number; book: ArrayBuffer }
	| {
			type: "align";
			id: number;
			original: ArrayBuffer;
			translation: ArrayBuffer;
			repair: boolean;
			paragraphBreaks?: ParagraphBreaks;
			/** Machine-translate what the published translation lacks. */
			fill?: { which: GapKind; llm: LlmConfig; modelId: string };
			/** Keep nothing in the browser's storage. */
			noStorage?: boolean;
	  }
	| {
			type: "translate";
			id: number;
			book: ArrayBuffer;
			chapters: number[];
			limit?: number;
			targetLanguage: string;
			llm: LlmConfig;
			modelId: string;
			noStorage?: boolean;
	  }
	/** A bilingual book's gaps machine-translated. */
	| {
			type: "fill";
			id: number;
			book: ArrayBuffer;
			layout: "footnotes" | "inline";
			title: string;
			fill: { which: GapKind; llm: LlmConfig; modelId: string };
			noStorage?: boolean;
	  }
	/** A file chosen from the device: any EPUB, a web reader or a library. */
	| { type: "open"; id: number; bytes: ArrayBuffer; name: string }
	/** A saved book in another format, or the web reader of it. */
	| {
			type: "convert";
			id: number;
			book: ArrayBuffer;
			layout: BookInfo["layout"];
			output: Output;
			paragraphBreaks: ParagraphBreaks;
			title: string;
	  }
	/** All saved books as one file, to keep or to move to another device. */
	| {
			type: "export";
			id: number;
			books: { info: BookInfo; book: Uint8Array; original?: Uint8Array }[];
	  };

type FromWorker =
	| { type: "inspected"; id: number; title: string; chapters: ChapterInfo[] }
	| {
			type: "progress";
			id: number;
			done: number;
			total: number;
			cost: number;
			phase: string;
	  }
	| {
			type: "done";
			id: number;
			file: Uint8Array;
			name: string;
			mime: string;
			summary: string[];
			reader?: string;
			/** The footnote EPUB, kept in the library and converted from. */
			master?: Uint8Array;
			info?: BookInfo;
	  }
	| {
			type: "opened";
			id: number;
			/** Each EPUB's bytes, or a web reader's HTML brought up to date. */
			books: OpenedBook[];
	  }
	| { type: "error"; id: number; message: string };

const post = (message: FromWorker, transfer: Transferable[] = []) =>
	(self as unknown as Worker).postMessage(message, transfer);

self.addEventListener("message", async (event: MessageEvent<ToWorker>) => {
	const message = event.data;
	try {
		if (message.type === "inspect") {
			const book = await readBook(message.book);
			post({
				type: "inspected",
				id: message.id,
				title: book.title,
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
			});
		} else if (message.type === "align") {
			await align(message);
		} else if (message.type === "translate") {
			await translate(message);
		} else if (message.type === "fill") {
			await fill(message);
		} else if (message.type === "open") {
			await openFile(message);
		} else if (message.type === "export") {
			await exportBooks(message);
		} else {
			await convert(message);
		}
	} catch (error) {
		post({
			type: "error",
			id: message.id,
			message: friendlyError(error),
		});
	}
});

async function readBook(bytes: ArrayBuffer): Promise<BookForTranslation> {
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
		throw new Error(DRM_MESSAGE);
	}
}

async function align(message: Extract<ToWorker, { type: "align" }>) {
	progress(message.id, "Reading both books");
	await refuseDrm(message.original);
	await refuseDrm(message.translation);
	const books = await alignBooks(
		new Uint8Array(message.original),
		new Uint8Array(message.translation),
		loadDictionary,
	);
	progress(message.id, "Writing the book");
	// The footnote EPUB is the master copy; other formats are made from it.
	const mode: BilingualEpubMode = "footnotes";
	const { epub, repaired } = await bilingualEpubFromAlignment(books, mode, {
		repair: message.repair,
		paragraphBreaks: message.paragraphBreaks ?? "lines",
	});
	const summary = describeAlignment(
		books.report,
		books.dictionaryFound,
		repaired.length,
	);
	const filled = message.fill
		? await fillGaps(message.id, epub, message.fill, summary, message.noStorage)
		: epub;
	await finish(message.id, filled, books.title, summary);
}

async function fill(message: Extract<ToWorker, { type: "fill" }>) {
	progress(message.id, "Reading the book");
	let epub: Uint8Array = new Uint8Array(message.book);
	if (message.layout === "inline") {
		epub = await inlineToFootnotes(epub);
	}
	const summary: string[] = [];
	const filled = await fillGaps(
		message.id,
		epub,
		message.fill,
		summary,
		message.noStorage,
	);
	await finish(message.id, filled, message.title, summary);
}

/**
 * Machine-translates what a footnote EPUB's translation lacks; says what
 * was done in the summary.
 */
async function fillGaps(
	id: number,
	epub: Uint8Array,
	fill: { which: GapKind; llm: LlmConfig; modelId: string },
	summary: string[],
	noStorage?: boolean,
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
	const cache = new Map<string, BatchResult>(
		noStorage ? [] : await cacheGetAll(),
	);
	progress(id, "Translating the gaps", 0, only.size, 0);
	let spent = 0;
	const pairs = await translatePassages(
		book.units.map((unit) => unit.text),
		{
			targetLanguage: languageName,
			translator: createLlmTranslator(fill.llm),
			only,
			batchBreaks: book.chapterStarts,
			cache,
			onResult: noStorage ? async () => {} : cachePut,
			modelId: fill.modelId,
			onProgress: (done, all, cost) => {
				spent = cost;
				progress(id, "Translating the gaps", done, all, cost);
			},
		},
	);
	progress(id, "Writing the book");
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

async function translate(message: Extract<ToWorker, { type: "translate" }>) {
	const book = await readBook(message.book);
	const passages = book.units.map((unit) => unit.text);
	const only = new Set<number>();
	for (const number of message.chapters) {
		const chapter = book.chapters[number - 1];
		if (chapter) {
			for (let i = chapter.start; i < chapter.end; i += 1) {
				only.add(i);
			}
		}
	}
	const cache = new Map<string, BatchResult>(
		message.noStorage ? [] : await cacheGetAll(),
	);
	const total = message.limit ? Math.min(message.limit, only.size) : only.size;
	progress(message.id, "Translating", 0, total, 0);
	const pairs = await translatePassages(passages, {
		targetLanguage: message.targetLanguage,
		translator: createLlmTranslator(message.llm),
		only,
		batchBreaks: book.chapterStarts,
		...(message.limit ? { limit: message.limit } : {}),
		cache,
		onResult: message.noStorage ? async () => {} : cachePut,
		modelId: message.modelId,
		onProgress: (done, all, cost) =>
			progress(message.id, "Translating", done, all, cost),
	});
	progress(message.id, "Writing the book");
	const translations = pairs.map(([, translation]) => translation[0] ?? "");
	const epub = await createTranslatedEpub(
		book.bytes.slice(0),
		book.spine,
		book.units,
		translations,
		languageCode(message.targetLanguage),
		"footnotes",
		{ machineTranslation: true },
	);
	const translated = translations.filter(Boolean).length;
	await finish(message.id, epub, book.title, [
		`${translated} paragraph${translated === 1 ? "" : "s"} translated into ${message.targetLanguage}, labelled as machine translation.`,
	]);
}

/** A book made: its footnote EPUB, the master copy every format is made from. */
async function finish(
	id: number,
	epub: Uint8Array,
	title: string,
	summary: string[],
) {
	const reader = await createReaderHtml(epub, { resizeImage });
	const described = await describeEpub(epub);
	const info: BookInfo = {
		...described,
		title: described.title || title,
		layout: "footnotes",
	};
	post(
		{
			type: "done",
			id,
			file: epub,
			name: fileNameFor(title, "footnotes"),
			mime: "application/epub+zip",
			summary,
			reader,
			master: epub,
			info,
		},
		[epub.buffer],
	);
}

function fileNameFor(title: string, output: Output): string {
	const base = fileName(title || "book");
	return output === "reader"
		? `${base}.html`
		: `${base}${output === "inline" ? ".inline" : ""}.epub`;
}

async function openFile(message: Extract<ToWorker, { type: "open" }>) {
	const bytes = new Uint8Array(message.bytes);
	const zip = bytes[0] === 0x50 && bytes[1] === 0x4b;
	if (!zip) {
		const html = new TextDecoder().decode(bytes);
		if (!isReaderHtml(html)) {
			throw new Error(
				`${message.name} isn't a web reader made by bitextual-epub. Open an EPUB, or a reader's .html file.`,
			);
		}
		const upgraded = new TextEncoder().encode(upgradeReaderHtml(html));
		const attr = (name: string) =>
			html.match(new RegExp(`<html[^>]*\\s${name}="([^"]*)"`, "u"))?.[1] ?? "";
		const info: BookInfo = {
			layout: "reader",
			title:
				html.match(/<title>([\s\S]*?)<\/title>/u)?.[1]?.trim() ||
				message.name.replace(/\.html?$/iu, ""),
			author: "",
			machine:
				html.includes("bitextual-machine-translation") ||
				/class="tgt[^"]*\bmt\b/u.test(html),
			sourceLang: attr("data-source-code") || attr("lang"),
			targetLang: "",
		};
		post(
			{ type: "opened", id: message.id, books: [{ book: upgraded, info }] },
			[upgraded.buffer],
		);
		return;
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
		post(
			{ type: "opened", id: message.id, books },
			books.flatMap((entry) =>
				[entry.book, entry.originalBook]
					.filter((bytes) => bytes != null)
					.map((bytes) => bytes.buffer as ArrayBuffer),
			),
		);
		return;
	}
	if (zipFile.file("META-INF/container.xml") == null) {
		throw new Error(
			`${message.name} isn't an EPUB, a web reader or a saved library.`,
		);
	}
	if (await drmProtection(zipFile)) {
		throw new Error(DRM_MESSAGE);
	}
	// Any EPUB: a plain one is read as it is; a translation can be added
	// to it later. It is kept as uploaded, the original of the book.
	const described = await describeEpub(bytes);
	const info: BookInfo = {
		...described,
		title: described.title || message.name.replace(/\.k?epub$/iu, ""),
		layout: described.layout ?? "plain",
	};
	const original = described.layout == null ? "plain" : "bilingual";
	post(
		{
			type: "opened",
			id: message.id,
			books: [{ book: bytes, info, original }],
		},
		[bytes.buffer],
	);
}

async function exportBooks(message: Extract<ToWorker, { type: "export" }>) {
	const zip = new JSZip();
	const used = new Set<string>();
	const entries = message.books.map(({ info, book, original }) => {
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
	const file = await zip.generateAsync({ type: "uint8array" });
	post(
		{
			type: "done",
			id: message.id,
			file,
			name: `bitextual-library-${new Date().toISOString().slice(0, 10)}.zip`,
			mime: "application/zip",
			summary: [],
		},
		[file.buffer],
	);
}

async function convert(message: Extract<ToWorker, { type: "convert" }>) {
	let book: Uint8Array = new Uint8Array(message.book);
	if (message.layout === "reader") {
		if (message.output !== "reader") {
			throw new Error(
				"A book saved as a web reader can only be read or downloaded as one.",
			);
		}
		post(
			{
				type: "done",
				id: message.id,
				file: book,
				name: fileNameFor(message.title, "reader"),
				mime: "text/html",
				summary: [],
				reader: new TextDecoder().decode(book),
			},
			[book.buffer],
		);
		return;
	}
	if (message.layout === "plain" && message.output !== "reader") {
		throw new Error(
			"This book has no translations yet: download the original EPUB, or add a translation first.",
		);
	}
	// An inline book is turned into footnotes first; every format is made
	// from those.
	if (message.layout === "inline") {
		book = await inlineToFootnotes(book);
	}
	const styled =
		message.output === "reader"
			? book
			: await withParagraphBreaks(book, message.paragraphBreaks);
	// (a plain book is read as it is)
	if (message.output === "reader") {
		const reader = await createReaderHtml(styled, { resizeImage });
		const file = new TextEncoder().encode(reader);
		post(
			{
				type: "done",
				id: message.id,
				file,
				name: fileNameFor(message.title, "reader"),
				mime: "text/html",
				summary: [],
				reader,
			},
			[file.buffer],
		);
		return;
	}
	const file =
		message.output === "inline" ? await footnotesToInline(styled) : styled;
	post(
		{
			type: "done",
			id: message.id,
			file,
			name: fileNameFor(message.title, message.output),
			mime: "application/epub+zip",
			summary: [],
		},
		[file.buffer],
	);
}

function describeAlignment(
	report: AlignmentReport,
	dictionaryFound: boolean,
	repaired: number,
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
	if (!dictionaryFound) {
		lines.push(
			"No word list for this language pair, so matching relied on sentence lengths and shared names; check a few chapters.",
		);
	}
	return lines;
}

async function loadDictionary(
	targetLang: string,
	sourceLang: string,
): Promise<Uint8Array | undefined> {
	const response = await fetch(
		new URL(`dictionaries/${targetLang}-${sourceLang}.dic`, self.location.href),
	);
	return response.ok ? new Uint8Array(await response.arrayBuffer()) : undefined;
}

function progress(id: number, phase: string, done = 0, total = 0, cost = 0) {
	post({ type: "progress", id, phase, done, total, cost });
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

function friendlyError(error: unknown): string {
	const text = error instanceof Error ? error.message : String(error);
	if (error instanceof FatalLlmError || /\b(401|403)\b/.test(text)) {
		if (/401|invalid|unauthori[sz]ed|no auth/i.test(text)) {
			return "The provider didn't accept the key. Check it, or connect again.";
		}
		if (/402|credit|insufficient|limit/i.test(text)) {
			return "The provider says the key is out of credit or over its limit. Raise the limit, then try again: finished parts are kept.";
		}
	}
	if (/402|credit|insufficient/i.test(text)) {
		return "The provider says the key is out of credit. Add credit, then try again: finished parts are kept.";
	}
	if (/Failed to fetch|NetworkError|Load failed/i.test(text)) {
		return "Couldn't reach the provider. Check your connection (and, for a local server, that it allows this site), then try again.";
	}
	if (/zip|central directory|not an epub|container\.xml/i.test(text)) {
		return "That file doesn't look like an EPUB. Choose an .epub file.";
	}
	return text;
}

/**
 * Large pictures made smaller for the web reader, in the worker: drawn at
 * most maxSide pixels on the long side and saved as JPEG (or, for pictures
 * that may be transparent, WebP where the browser can write it, else PNG).
 * Undefined where the browser can't (no OffscreenCanvas): kept as they are.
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
