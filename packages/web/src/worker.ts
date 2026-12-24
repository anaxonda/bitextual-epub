// The website's background worker: aligning, translating and writing books
// happen here, so the page stays responsive. Everything runs in the
// browser; text leaves it only for the translation provider the user chose.
// The work itself is in engine.ts, shared with the browser bundle (lib.ts);
// this file passes messages.

import type { ParagraphBreaks } from "@bitextual/core/bilingual-epub.ts";
import type { GapKind } from "@bitextual/core/book.ts";
import { createReaderHtml } from "@bitextual/core/reader.ts";
import {
	type BatchResult,
	createLlmTranslator,
	type LlmConfig,
	languageCode,
} from "@bitextual/core/translate.ts";
import {
	type BookInfo,
	bookInfo,
	type ChapterInfo,
	convertBook,
	exportLibrary,
	type Fill,
	fileNameFor,
	friendlyError,
	inspectBook,
	type OpenedBook,
	type Output,
	openFile,
	pairBooks,
	resizeImage,
	translateBook,
	translateFill,
} from "./engine.ts";
import { cacheGetAll, cachePut } from "./store.ts";

export type { BookInfo, ChapterInfo, FromWorker, OpenedBook, Output, ToWorker };

type ToWorker =
	| { type: "inspect"; id: number; book: ArrayBuffer }
	| {
			type: "align";
			id: number;
			original: ArrayBuffer;
			translation: ArrayBuffer;
			repair: boolean;
			keepUnmatched?: boolean;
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
			/** Only these chapters (describeEpub's numbers; a reader's sections). */
			chapters?: number[];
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
			const { title, chapters } = await inspectBook(message.book);
			post({ type: "inspected", id: message.id, title, chapters });
		} else if (message.type === "align") {
			await align(message);
		} else if (message.type === "translate") {
			await translate(message);
		} else if (message.type === "fill") {
			await fill(message);
		} else if (message.type === "open") {
			await open(message);
		} else if (message.type === "export") {
			await exportBooks(message);
		} else {
			await convert(message);
		}
	} catch (error) {
		post({
			type: "error",
			id: message.id,
			message: friendlyError(error).message,
		});
	}
});

/** The translation cache, unless the user keeps nothing in the browser. */
async function cache(noStorage?: boolean) {
	return {
		cache: new Map<string, BatchResult>(noStorage ? [] : await cacheGetAll()),
		onResult: noStorage ? async () => {} : cachePut,
	};
}

async function fillFor(
	fill: { which: GapKind; llm: LlmConfig; modelId: string },
	noStorage?: boolean,
): Promise<Fill> {
	return {
		which: fill.which,
		translator: createLlmTranslator(fill.llm),
		modelId: fill.modelId,
		...(await cache(noStorage)),
	};
}

async function align(message: Extract<ToWorker, { type: "align" }>) {
	const made = await pairBooks(
		new Uint8Array(message.original),
		new Uint8Array(message.translation),
		{
			loadDictionary,
			repair: message.repair,
			keepUnmatched: message.keepUnmatched ?? false,
			paragraphBreaks: message.paragraphBreaks ?? "lines",
			...(message.fill
				? { fill: await fillFor(message.fill, message.noStorage) }
				: {}),
			onProgress: (phase, done, total, cost) =>
				progress(message.id, phase, done, total, cost),
		},
	);
	await finish(message.id, made.epub, made.title, made.summary);
}

async function fill(message: Extract<ToWorker, { type: "fill" }>) {
	const { epub, summary } = await translateFill(
		new Uint8Array(message.book),
		message.layout,
		await fillFor(message.fill, message.noStorage),
		{
			onProgress: (phase, done, total, cost) =>
				progress(message.id, phase, done, total, cost),
		},
	);
	await finish(message.id, epub, message.title, summary);
}

async function translate(message: Extract<ToWorker, { type: "translate" }>) {
	const made = await translateBook(message.book, {
		targetLanguage: message.targetLanguage,
		languageCode: languageCode(message.targetLanguage),
		translator: createLlmTranslator(message.llm),
		modelId: message.modelId,
		chapters: message.chapters,
		...(message.limit ? { limit: message.limit } : {}),
		...(await cache(message.noStorage)),
		onProgress: (phase, done, total, cost) =>
			progress(message.id, phase, done, total, cost),
	});
	await finish(message.id, made.epub, made.title, made.summary);
}

/** A book made: its footnote EPUB, the master copy every format is made from. */
async function finish(
	id: number,
	epub: Uint8Array,
	title: string,
	summary: string[],
) {
	const reader = await createReaderHtml(epub, { resizeImage });
	const info: BookInfo = {
		...(await bookInfo(epub, title)),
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

async function open(message: Extract<ToWorker, { type: "open" }>) {
	const books = await openFile(new Uint8Array(message.bytes), message.name);
	post(
		{ type: "opened", id: message.id, books },
		books.flatMap((entry) =>
			[entry.book, entry.originalBook]
				.filter((bytes) => bytes != null)
				.map((bytes) => bytes.buffer as ArrayBuffer),
		),
	);
}

async function exportBooks(message: Extract<ToWorker, { type: "export" }>) {
	const file = await exportLibrary(message.books);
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
	const result = await convertBook(
		new Uint8Array(message.book),
		message.layout,
		message.output,
		{
			paragraphBreaks: message.paragraphBreaks,
			resizeImage,
			...(message.chapters?.length ? { chapters: message.chapters } : {}),
		},
	);
	if (typeof result === "string") {
		const file = new TextEncoder().encode(result);
		post(
			{
				type: "done",
				id: message.id,
				file,
				name: fileNameFor(message.title, "reader"),
				mime: "text/html",
				summary: [],
				reader: result,
			},
			[file.buffer],
		);
		return;
	}
	post(
		{
			type: "done",
			id: message.id,
			file: result,
			name: fileNameFor(message.title, message.output),
			mime: "application/epub+zip",
			summary: [],
		},
		[result.buffer],
	);
}

/** The aligner's word lists, published with the browser bundle in lib/. */
async function loadDictionary(
	targetLang: string,
	sourceLang: string,
): Promise<Uint8Array | undefined> {
	const response = await fetch(
		new URL(
			`lib/dictionaries/${targetLang}-${sourceLang}.dic`,
			self.location.href,
		),
	);
	return response.ok ? new Uint8Array(await response.arrayBuffer()) : undefined;
}

function progress(id: number, phase: string, done = 0, total = 0, cost = 0) {
	post({ type: "progress", id, phase, done, total, cost });
}
