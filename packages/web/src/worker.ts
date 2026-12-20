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
	describeEpub,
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
import { createReaderHtml } from "@bitextual/core/reader.ts";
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

export type { BookInfo, ChapterInfo, FromWorker, Output, ToWorker };

/** What the library keeps about a book besides the book itself. */
type BookInfo = Omit<EpubDescription, "layout"> & {
	layout: "footnotes" | "inline" | "reader";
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
			output: Output;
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
			output: Output;
			targetLanguage: string;
			llm: LlmConfig;
			modelId: string;
			noStorage?: boolean;
	  }
	/** A file chosen from the device: a bilingual EPUB or a web reader. */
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
			books: { info: BookInfo; book: Uint8Array }[];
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
			books: { book: Uint8Array; info: BookInfo }[];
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

function readBook(bytes: ArrayBuffer): Promise<BookForTranslation> {
	return readBookForTranslation(bytes);
}

async function align(message: Extract<ToWorker, { type: "align" }>) {
	progress(message.id, "Reading both books");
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
	if (!message.fill) {
		await finish(message.id, message.output, epub, books.title, summary);
		return;
	}
	const { book, only, language, languageName } = await findGaps(
		epub,
		message.fill.which,
	);
	if (only.size === 0) {
		summary.push(
			message.fill.which === "notes"
				? "The book has no footnotes of its own to translate."
				: "Nothing the translation lacks needed translating.",
		);
		await finish(message.id, message.output, epub, books.title, summary);
		return;
	}
	const cache = new Map<string, BatchResult>(
		message.noStorage ? [] : await cacheGetAll(),
	);
	progress(message.id, "Translating the gaps", 0, only.size, 0);
	let spent = 0;
	const pairs = await translatePassages(
		book.units.map((unit) => unit.text),
		{
			targetLanguage: languageName,
			translator: createLlmTranslator(message.fill.llm),
			only,
			batchBreaks: book.chapterStarts,
			cache,
			onResult: message.noStorage ? async () => {} : cachePut,
			modelId: message.fill.modelId,
			onProgress: (done, all, cost) => {
				spent = cost;
				progress(message.id, "Translating the gaps", done, all, cost);
			},
		},
	);
	progress(message.id, "Writing the book");
	const translations = pairs.map(([, translation]) => translation[0] ?? "");
	const filled = await createTranslatedEpub(
		book.bytes.slice(0),
		book.spine,
		book.units,
		translations,
		language,
		mode,
		{ machineTranslation: true },
	);
	const count = translations.filter(Boolean).length;
	const what =
		message.fill.which === "notes"
			? `of the book's own footnote${count === 1 ? "" : "s"}`
			: `paragraph${count === 1 ? "" : "s"} the translation lacked`;
	summary.push(
		`${count} ${what} machine-translated${spent > 0 ? ` (${spent < 0.01 ? "under a cent" : `$${spent.toFixed(2)}`})` : ""}, marked as such.`,
	);
	await finish(message.id, message.output, filled, books.title, summary);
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
	await finish(message.id, message.output, epub, book.title, [
		`${translated} paragraph${translated === 1 ? "" : "s"} translated into ${message.targetLanguage}, labelled as machine translation.`,
	]);
}

async function finish(
	id: number,
	output: Output,
	epub: Uint8Array,
	title: string,
	summary: string[],
) {
	const reader = await createReaderHtml(epub);
	const described = await describeEpub(epub);
	const info: BookInfo = {
		...described,
		title: described.title || title,
		layout: "footnotes",
	};
	const file =
		output === "reader"
			? new TextEncoder().encode(reader)
			: output === "inline"
				? await footnotesToInline(epub)
				: epub.slice();
	post(
		{
			type: "done",
			id,
			file,
			name: fileNameFor(title, output),
			mime: output === "reader" ? "text/html" : "application/epub+zip",
			summary,
			reader,
			master: epub,
			info,
		},
		[file.buffer, epub.buffer],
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
				`${message.name} isn't a web reader made by bitextual-epub. Open a bilingual EPUB or a reader's .html file.`,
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
		const entries = JSON.parse(list) as { file: string; info: BookInfo }[];
		const books: { book: Uint8Array; info: BookInfo }[] = [];
		for (const entry of entries) {
			const book = await zipFile.file(entry.file)?.async("uint8array");
			if (book) {
				books.push({
					book:
						entry.info.layout === "reader"
							? new TextEncoder().encode(
									upgradeReaderHtml(new TextDecoder().decode(book)),
								)
							: book,
					info: entry.info,
				});
			}
		}
		post(
			{ type: "opened", id: message.id, books },
			books.map((entry) => entry.book.buffer as ArrayBuffer),
		);
		return;
	}
	if (zipFile.file("META-INF/container.xml") == null) {
		throw new Error(
			`${message.name} isn't an EPUB, a web reader or a saved library.`,
		);
	}
	const described = await describeEpub(bytes);
	if (described.layout == null) {
		throw new Error(
			`${message.name} has no translations in it. Make a bilingual edition of it above first.`,
		);
	}
	const info: BookInfo = {
		...described,
		title: described.title || message.name.replace(/\.epub$/iu, ""),
		layout: described.layout,
	};
	post({ type: "opened", id: message.id, books: [{ book: bytes, info }] }, [
		bytes.buffer,
	]);
}

async function exportBooks(message: Extract<ToWorker, { type: "export" }>) {
	const zip = new JSZip();
	const used = new Set<string>();
	const entries = message.books.map(({ info, book }) => {
		const base = fileName(info.title || "book");
		let name = base;
		for (let n = 2; used.has(name); n += 1) {
			name = `${base}-${n}`;
		}
		used.add(name);
		const file = `books/${name}${info.layout === "reader" ? ".html" : ".epub"}`;
		zip.file(file, book);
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
	// An inline book is turned into footnotes first; every format is made
	// from those.
	if (message.layout === "inline") {
		book = await inlineToFootnotes(book);
	}
	const styled =
		message.output === "reader"
			? book
			: await withParagraphBreaks(book, message.paragraphBreaks);
	if (message.output === "reader") {
		const reader = await createReaderHtml(styled);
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
