// "My books": books kept in this browser (IndexedDB), read in the web
// reader on the page, downloaded in any format, given a translation, or
// brought in from a file: any EPUB, bilingual or not. Keeping books can be
// turned off; nothing is then stored, and opening a file just reads it.
//
// A book is kept as its footnote EPUB where there is one; the inline EPUB
// and the web reader are made from it when asked for. A plain EPUB is kept
// as it is until a translation is added. The EPUB a book came from is kept
// too, as uploaded. A web reader file brought in is kept as it is, with
// today's script.

import { ankiPackage, wordCards } from "@bitextual/core/anki.ts";
import type { ParagraphBreaks } from "@bitextual/core/bilingual-epub.ts";
import {
	type ReaderDownloadFormat,
	withReaderOptions,
} from "@bitextual/core/reader-options.ts";
import { type Prepared, wireShare } from "./share.ts";
import {
	cacheClear,
	type LibraryBook,
	libraryDelete,
	libraryGet,
	libraryGetOriginal,
	libraryList,
	libraryPut,
	libraryReplace,
	libraryStoredOriginal,
	libraryTouch,
} from "./store.ts";
import type { BookInfo, FromWorker, Output, ToWorker } from "./worker.ts";

export {
	fileName,
	initLibrary,
	keepBooks,
	onAddTranslation,
	readInOverlay,
	replaceBook,
	saveBook,
	saveFile,
	withBookId,
};

/** A download: a format made from the book, or the EPUB it came from. */
type Format = Output | "original";

const KEEP = "bitextual-epub:keep";
const $ = <T extends HTMLElement = HTMLElement>(id: string) =>
	document.getElementById(id) as T;

const els = {
	section: $("library"),
	list: $<HTMLUListElement>("lib-list"),
	empty: $("lib-empty"),
	message: $("lib-message"),
	open: $<HTMLInputElement>("lib-open"),
	keep: $<HTMLInputElement>("lib-keep"),
	exportAll: $<HTMLButtonElement>("lib-export"),
	warning: $("lib-warning"),
	overlay: $("reader-overlay"),
	readerFrame: $<HTMLIFrameElement>("reader-frame"),
	readerTab: $<HTMLAnchorElement>("reader-tab"),
};

const LANGUAGES = new Intl.DisplayNames(["en"], { type: "language" });
const readers = new Map<string, string>();
let overlayUrl: string | undefined;
let onClose: (() => void) | undefined;
let addTranslation: ((book: LibraryBook) => void) | undefined;

/** What "Add a translation" on a book does: the page's form, set up for it. */
function onAddTranslation(handler: (book: LibraryBook) => void) {
	addTranslation = handler;
}

// ------------------------------------------------------------------ worker

// Its own worker, so the library works while a book is being made.
let worker: Worker | undefined;
let nextId = 1;
const waiting = new Map<number, (message: FromWorker) => void>();

type Request = ToWorker extends infer T
	? T extends { id: number }
		? Omit<T, "id">
		: never
	: never;

function ask(request: Request, transfer: Transferable[] = []) {
	if (!worker) {
		worker = new Worker(new URL("worker.js", import.meta.url), {
			type: "module",
		});
		worker.addEventListener("message", (event: MessageEvent<FromWorker>) => {
			if (event.data.type !== "progress") {
				waiting.get(event.data.id)?.(event.data);
				waiting.delete(event.data.id);
			}
		});
	}
	const id = nextId++;
	return new Promise<FromWorker>((resolve) => {
		waiting.set(id, resolve);
		worker?.postMessage({ ...request, id } as ToWorker, transfer);
	});
}

// ------------------------------------------------------------------ keeping

function keepBooks(): boolean {
	try {
		return localStorage.getItem(KEEP) !== "off";
	} catch {
		return false;
	}
}

let askedToPersist = false;

/**
 * Keeps a book, with the EPUB it came from (given when it differs from the
 * book's own copy); returns its id, or undefined if not kept.
 */
async function saveBook(
	info: BookInfo,
	data: Uint8Array,
	original?: { kind: "plain" | "bilingual"; bytes?: Uint8Array },
): Promise<string | undefined> {
	if (!keepBooks()) {
		return undefined;
	}
	const id = crypto.randomUUID();
	const now = Date.now();
	try {
		await libraryPut(
			{
				...info,
				id,
				added: now,
				opened: now,
				size: data.byteLength,
				...(original ? { original: original.kind } : {}),
			},
			data,
			original?.bytes,
		);
	} catch {
		say(
			"This browser wouldn't keep the book (storage full or not allowed). Download it instead.",
		);
		return undefined;
	}
	await render();
	return id;
}

// ------------------------------------------------------------------ list

async function render() {
	const keep = keepBooks();
	els.keep.checked = keep;
	const books = keep ? await libraryList() : [];
	els.list.replaceChildren(...books.map(card));
	els.empty.hidden = !keep || books.length > 0;
	els.exportAll.hidden = books.length === 0;
	els.warning.hidden = !(keep && iosSafariTab());
	if (books.length > 0) {
		askToPersist();
	}
}

// Asks the browser not to clear the library to free space, each time the
// page opens with books in it (Safari wants it asked each time). Chrome,
// Edge and Firefox may grant it; Safari decides by itself.
function askToPersist() {
	if (askedToPersist) {
		return;
	}
	askedToPersist = true;
	void navigator.storage
		?.persisted?.()
		.then((already) => already || navigator.storage.persist())
		.catch(() => false);
}

function card(book: LibraryBook): HTMLLIElement {
	const item = document.createElement("li");
	item.className = "book";
	item.dataset["id"] = book.id;

	const main = el("div", "book-main");
	main.append(el("strong", "book-title", book.title || "Untitled"));
	const languages = [book.sourceLang, book.targetLang]
		.filter(Boolean)
		.map(languageName)
		.join(" → ");
	const meta = [
		book.author,
		languages,
		book.layout === "plain" ? "no translation" : "",
		book.machine ? "machine translation" : "",
		book.layout === "reader" ? "web reader file" : "",
		size(book.size),
	].filter(Boolean);
	main.append(el("span", "book-meta", meta.join(" · ")));
	const where = position(book.id);
	if (where) {
		main.append(el("span", "book-where", where));
	}

	const actions = el("div", "book-actions");
	const read = button("Read", "primary small", () => void read_(book));
	const download = button("Download / Send", "secondary small", () => {
		panel.hidden = !panel.hidden;
	});
	download.setAttribute("aria-expanded", "false");
	download.addEventListener("click", () =>
		download.setAttribute("aria-expanded", String(!panel.hidden)),
	);
	const remove = button("Remove", "link", () => void removeBook(book, item));
	remove.setAttribute("aria-label", `Remove ${book.title}`);
	actions.append(read);
	if (book.layout !== "reader") {
		const add = button("Add translation", "secondary small", () =>
			addTranslation?.(book),
		);
		add.setAttribute("aria-label", `Add a translation to ${book.title}`);
		actions.append(add);
	}
	actions.append(download, remove);

	const panel = el("div", "book-download");
	panel.hidden = true;
	const format = document.createElement("select");
	format.setAttribute("aria-label", "Format");
	const original: [Format, string][] = book.original
		? [["original", "Original EPUB (as uploaded)"]]
		: [];
	const bilingualFormats: [Format, string][] = [
		["footnotes", "Footnote EPUB (Kobo, KOReader)"],
		["inline", "Inline EPUB"],
		["plain", "Original only (EPUB)"],
		["translation", "Translation only (EPUB)"],
	];
	const formats: [Format, string][] =
		book.layout === "reader"
			? ([
					...(book.targetLang ? bilingualFormats : [["plain", "EPUB"]]),
					["reader", "Web reader (.html)"],
				] as [Format, string][])
			: book.layout === "plain"
				? [...original, ["reader", "Web reader (.html)"]]
				: [...bilingualFormats, ["reader", "Web reader (.html)"], ...original];
	for (const [value, label] of formats) {
		format.append(new Option(label, value));
	}
	const breaks = document.createElement("select");
	breaks.setAttribute("aria-label", "Paragraph breaks in translations");
	for (const [value, label] of [
		["lines", "Breaks: new lines"],
		["slash", "Breaks: shown as /"],
		["none", "Breaks: run together"],
	]) {
		breaks.append(new Option(label, value));
	}
	const showBreaks = () => {
		breaks.hidden = !["footnotes", "inline", "translation"].includes(
			format.value,
		);
	};
	format.addEventListener("change", showBreaks);
	showBreaks();
	const get = button(
		"Download",
		"primary small",
		() =>
			void downloadBook(
				book,
				format.value as Format,
				breaks.value as ParagraphBreaks,
				get,
			),
	);
	const share = button("Send / Share…", "secondary small", () => {});
	share.setAttribute("aria-label", `Send or share ${book.title}`);
	wireShare(
		share,
		() => `${format.value} ${breaks.value}`,
		() =>
			makeBookFile(
				book,
				format.value as Format,
				breaks.value as ParagraphBreaks,
			),
	);
	panel.append(format, breaks, get, share);

	item.append(main, actions, panel);
	return item;
}

function position(id: string): string {
	try {
		const where = JSON.parse(
			localStorage.getItem(`bt:lib:${id}:where`) ?? "null",
		) as { chapter?: string; percent?: number } | null;
		if (!where) {
			return "";
		}
		const chapter = (where.chapter ?? "").replace(/\s+/gu, " ").trim();
		return [
			chapter.length > 50 ? `${chapter.slice(0, 48)}…` : chapter,
			`${where.percent ?? 0}%`,
		]
			.filter(Boolean)
			.join(" · ");
	} catch {
		return "";
	}
}

// ------------------------------------------------------------------ actions

async function readerHtml(book: LibraryBook): Promise<string | undefined> {
	const ready = readers.get(book.id);
	if (ready) {
		return ready;
	}
	const data = await libraryGet(book.id);
	if (!data) {
		say("That book's file is missing from this browser's storage.");
		return undefined;
	}
	let html: string;
	if (book.layout === "reader") {
		html = new TextDecoder().decode(data);
	} else {
		say(`Opening ${book.title}…`);
		const reply = await ask(
			{
				type: "convert",
				book: data.buffer as ArrayBuffer,
				layout: book.layout,
				output: "reader",
				paragraphBreaks: "lines",
				title: book.title,
			},
			[data.buffer as ArrayBuffer],
		);
		say("");
		if (reply.type !== "done" || !reply.reader) {
			say(reply.type === "error" ? reply.message : "Couldn't open it.");
			return undefined;
		}
		html = reply.reader;
	}
	html = withBookId(html, book.id);
	readers.set(book.id, html);
	return html;
}

async function read_(book: LibraryBook) {
	const html = await readerHtml(book);
	if (html) {
		void libraryTouch(book.id);
		// the reader's Download menu: the formats this book's row offers
		const bilingual =
			book.layout === "footnotes" ||
			book.layout === "inline" ||
			(book.layout === "reader" && Boolean(book.targetLang));
		const formats: ReaderDownloadFormat[] = bilingual
			? ["footnote", "inline", "plain", "translation", "reader-html"]
			: ["plain", "reader-html"];
		if (book.original) {
			formats.push("original");
		}
		readInOverlay(
			withReaderOptions(html, {
				download: { formats, chapters: true, anki: true },
			}),
			() => {
				overlayBook = undefined;
				void render();
			},
		);
		overlayBook = book;
	}
}

/** The kept book open in the overlay, for its reader's Download menu. */
let overlayBook: LibraryBook | undefined;
const DOWNLOADS: Partial<Record<ReaderDownloadFormat, Format>> = {
	footnote: "footnotes",
	inline: "inline",
	plain: "plain",
	translation: "translation",
	"reader-html": "reader",
	original: "original",
};
window.addEventListener("message", (event: MessageEvent) => {
	const book = overlayBook;
	const data = event.data as {
		type?: unknown;
		format?: unknown;
		paragraphBreaks?: unknown;
		chapters?: unknown;
	} | null;
	if (!book || event.source !== els.readerFrame.contentWindow) {
		return;
	}
	// the reader's looked-up words, as an Anki deck
	if (data?.type === "export-words") {
		void wordsDeck(book);
		return;
	}
	if (data?.type !== "download") {
		return;
	}
	const output = DOWNLOADS[data.format as ReaderDownloadFormat];
	const breaks = ["lines", "slash", "none"].includes(
		data.paragraphBreaks as string,
	)
		? (data.paragraphBreaks as ParagraphBreaks)
		: "lines";
	const chapters = Array.isArray(data.chapters)
		? data.chapters.filter((n): n is number => Number.isInteger(n) && n > 0)
		: undefined;
	if (output) {
		void makeBookFile(book, output, breaks, chapters).then((prepared) => {
			if (prepared) {
				saveFile(prepared.blob, prepared.name);
			}
		});
	}
});

async function wordsDeck(book: LibraryBook) {
	let words: Parameters<typeof wordCards>[0] = [];
	try {
		const kept = JSON.parse(
			localStorage.getItem(`bt:lib:${book.id}:words`) ?? "[]",
		) as unknown;
		words = Array.isArray(kept) ? kept : [];
	} catch {}
	if (words.length === 0) {
		return;
	}
	const apkg = await ankiPackage(wordCards(words), { deck: book.title });
	saveFile(
		new Blob([apkg as Uint8Array<ArrayBuffer>], {
			type: "application/octet-stream",
		}),
		`${fileName(book.title)}.words.apkg`,
	);
}

/** Shows a web reader full-screen on the page. */
function readInOverlay(html: string, closed?: () => void) {
	if (overlayUrl) {
		URL.revokeObjectURL(overlayUrl);
	}
	overlayUrl = URL.createObjectURL(new Blob([html], { type: "text/html" }));
	els.readerTab.href = overlayUrl;
	els.readerFrame.src = overlayUrl;
	els.overlay.hidden = false;
	document.body.style.overflow = "hidden";
	onClose = closed;
}

function overlayClosed() {
	const callback = onClose;
	onClose = undefined;
	callback?.();
}

/** A kept book in a format, or the EPUB it came from, ready to save or share. */
async function makeBookFile(
	book: LibraryBook,
	output: Format,
	breaks: ParagraphBreaks,
	chapters?: number[],
): Promise<Prepared | undefined> {
	const title = book.title || "book";
	if (output === "original") {
		const original = await libraryGetOriginal(book);
		if (!original) {
			say("That book's original is missing from this browser's storage.");
			return undefined;
		}
		return {
			blob: new Blob([original as Uint8Array<ArrayBuffer>], {
				type: "application/epub+zip",
			}),
			name: `${fileName(book.title)}${book.layout === "plain" ? "" : ".original"}.epub`,
			title,
		};
	}
	// some chapters: the reader's sections, so made from the reader itself
	const shown = chapters?.length ? readers.get(book.id) : undefined;
	const data = shown
		? new TextEncoder().encode(shown)
		: await libraryGet(book.id);
	if (!data) {
		say("That book's file is missing from this browser's storage.");
		return undefined;
	}
	const reply = await ask(
		{
			type: "convert",
			book: data.buffer as ArrayBuffer,
			layout: shown ? "reader" : book.layout,
			output,
			paragraphBreaks: breaks,
			title: book.title,
			...(shown && chapters ? { chapters } : {}),
		},
		[data.buffer as ArrayBuffer],
	);
	if (reply.type !== "done") {
		say(reply.type === "error" ? reply.message : "Couldn't make the file.");
		return undefined;
	}
	const file =
		output === "reader" && reply.reader
			? new TextEncoder().encode(withBookId(reply.reader, book.id))
			: reply.file;
	return {
		blob: new Blob([file as Uint8Array<ArrayBuffer>], { type: reply.mime }),
		name: reply.name,
		title,
	};
}

async function downloadBook(
	book: LibraryBook,
	output: Format,
	breaks: ParagraphBreaks,
	trigger: HTMLButtonElement,
) {
	trigger.disabled = true;
	trigger.textContent = "Preparing…";
	const prepared = await makeBookFile(book, output, breaks).finally(() => {
		trigger.disabled = false;
		trigger.textContent = "Download";
	});
	if (prepared) {
		saveFile(prepared.blob, prepared.name);
	}
}

/**
 * A kept book's copy replaced by a new one, a translation added: the title
 * and the reading place kept. Returns a function that undoes it.
 */
async function replaceBook(
	book: LibraryBook,
	data: Uint8Array,
	info: BookInfo,
	reader?: string,
): Promise<(() => Promise<void>) | undefined> {
	const old = await libraryGet(book.id);
	const oldOriginal = await libraryStoredOriginal(book.id);
	const posKey = `bt:lib:${book.id}:pos`;
	let pos: string | null = null;
	try {
		pos = localStorage.getItem(posKey);
	} catch {}
	// the place: the paragraph read last, found again by its text
	let newPos: string | undefined;
	if (pos && reader) {
		const before = await readerHtml(book);
		newPos = before ? samePlace(before, reader, pos) : undefined;
	}
	const updated: LibraryBook = {
		...book,
		...info,
		title: book.title,
		author: book.author || info.author,
		sourceLang: book.sourceLang || info.sourceLang,
		size: data.byteLength,
		opened: Date.now(),
		// a book kept before originals were: its copy until now is its original
		original: book.original ?? "bilingual",
	};
	try {
		await libraryReplace(updated, data);
	} catch {
		say(
			"This browser wouldn't keep the book (storage full or not allowed). Download it instead.",
		);
		return undefined;
	}
	readers.delete(book.id);
	try {
		if (newPos) {
			localStorage.setItem(posKey, newPos);
		}
	} catch {}
	await render();
	return async () => {
		if (old) {
			await libraryPut(book, old, oldOriginal);
		}
		readers.delete(book.id);
		try {
			if (pos) {
				localStorage.setItem(posKey, pos);
			}
		} catch {}
		await render();
	};
}

/** The id, in a book's new reader, of the paragraph with the old one's text. */
function samePlace(
	before: string,
	after: string,
	id: string,
): string | undefined {
	const parser = new DOMParser();
	const normal = (text: string | null | undefined) =>
		(text ?? "").replace(/\s+/gu, " ").trim();
	const old = parser.parseFromString(before, "text/html").getElementById(id);
	const text = normal((old?.querySelector(".src") ?? old)?.textContent);
	if (!text) {
		return undefined;
	}
	const sources = Array.from(
		parser.parseFromString(after, "text/html").querySelectorAll(".pair > .src"),
	);
	for (const needle of [text.slice(0, 80), text.slice(0, 30)]) {
		if (needle.length < 12) {
			continue;
		}
		const found = sources.find((source) =>
			normal(source.textContent).includes(needle),
		);
		if (found?.parentElement?.id) {
			return found.parentElement.id;
		}
	}
	return undefined;
}

async function removeBook(book: LibraryBook, item: HTMLLIElement) {
	const data = await libraryGet(book.id);
	const original = await libraryStoredOriginal(book.id);
	await libraryDelete(book.id);
	readers.delete(book.id);
	const note = el("li", "book removed");
	note.append(
		el("span", "", `Removed ${book.title}. `),
		button("Undo", "link", async () => {
			if (data) {
				await libraryPut(book, data, original);
			}
			await render();
		}),
	);
	item.replaceWith(note);
	els.exportAll.hidden = els.list.querySelector(".book:not(.removed)") == null;
	removed.add(book.id);
}

// A removed book's reading place is kept until the page is left, so Undo
// brings it back.
const removed = new Set<string>();
window.addEventListener("pagehide", () => {
	void libraryList().then((books) => {
		const kept = new Set(books.map((book) => book.id));
		for (const id of removed) {
			if (!kept.has(id)) {
				for (const suffix of [
					"pos",
					"where",
					"layout",
					"fs",
					"theme",
					"breaks",
					"font",
					"lh",
					"width",
					"paged",
					"pgy",
				]) {
					localStorage.removeItem(`bt:lib:${id}:${suffix}`);
				}
			}
		}
	});
});

async function openFiles(files: FileList) {
	for (const file of Array.from(files)) {
		say(`Opening ${file.name}…`);
		const bytes = await file.arrayBuffer();
		const reply = await ask({ type: "open", bytes, name: file.name }, [bytes]);
		if (reply.type === "error") {
			say(reply.message);
			return;
		}
		if (reply.type !== "opened") {
			continue;
		}
		let last: LibraryBook | undefined;
		for (const opened of reply.books) {
			const id = await saveBook(
				opened.info,
				opened.book,
				opened.original
					? {
							kind: opened.original,
							...(opened.originalBook ? { bytes: opened.originalBook } : {}),
						}
					: undefined,
			);
			if (!id) {
				// not keeping books: just read it
				const html =
					opened.info.layout === "reader"
						? new TextDecoder().decode(opened.book)
						: await (async () => {
								const converted = await ask(
									{
										type: "convert",
										book: opened.book.buffer as ArrayBuffer,
										layout: opened.info.layout,
										output: "reader",
										paragraphBreaks: "lines",
										title: opened.info.title,
									},
									[opened.book.buffer as ArrayBuffer],
								);
								return converted.type === "done" ? converted.reader : undefined;
							})();
				say("");
				if (html) {
					readInOverlay(html);
				}
				return;
			}
			last = (await libraryList()).find((book) => book.id === id);
		}
		say(
			reply.books.length > 1
				? `Added ${reply.books.length} books.`
				: last
					? `Added ${last.title}.`
					: "",
		);
	}
}

async function exportAll() {
	const books = await libraryList();
	const items: { info: BookInfo; book: Uint8Array; original?: Uint8Array }[] =
		[];
	for (const book of books) {
		const data = await libraryGet(book.id);
		if (data) {
			const { id: _id, added: _a, opened: _o, size: _s, ...info } = book;
			const original = await libraryStoredOriginal(book.id);
			items.push({ info, book: data, ...(original ? { original } : {}) });
		}
	}
	els.exportAll.disabled = true;
	const reply = await ask(
		{ type: "export", books: items },
		items.flatMap((item) =>
			[item.book, item.original]
				.filter((bytes) => bytes != null)
				.map((bytes) => bytes.buffer as ArrayBuffer),
		),
	);
	els.exportAll.disabled = false;
	if (reply.type === "done") {
		saveFile(
			new Blob([reply.file as Uint8Array<ArrayBuffer>], { type: reply.mime }),
			reply.name,
		);
	} else if (reply.type === "error") {
		say(reply.message);
	}
}

async function setKeep(on: boolean) {
	if (on) {
		localStorage.setItem(KEEP, "on");
		await render();
		return;
	}
	const count = (await libraryList()).length;
	const ok = window.confirm(
		`Stop keeping books in this browser?${count ? ` The ${count} saved book${count === 1 ? " is" : "s are"} deleted from this browser.` : ""} Finished translation batches are deleted too, so an interrupted run can't resume for free. Files you've downloaded aren't affected.`,
	);
	if (!ok) {
		els.keep.checked = true;
		return;
	}
	localStorage.setItem(KEEP, "off");
	await libraryDelete();
	await cacheClear().catch(() => {});
	readers.clear();
	for (const key of Object.keys(localStorage)) {
		if (key.startsWith("bt:lib:")) {
			localStorage.removeItem(key);
		}
	}
	await render();
	say("Nothing is kept in this browser now. Opening a file just reads it.");
}

// ------------------------------------------------------------------ helpers

function withBookId(html: string, id: string): string {
	return html.replace(/<html(\s|>)/u, `<html data-book-id="${id}"$1`);
}

function saveFile(blob: Blob, name: string) {
	const url = URL.createObjectURL(blob);
	const link = document.createElement("a");
	link.href = url;
	link.download = name;
	document.body.append(link);
	link.click();
	link.remove();
	setTimeout(() => URL.revokeObjectURL(url), 60_000);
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

function say(text: string) {
	els.message.textContent = text;
}

function el(tag: string, className: string, text?: string): HTMLElement {
	const element = document.createElement(tag);
	if (className) {
		element.className = className;
	}
	if (text != null) {
		element.textContent = text;
	}
	return element;
}

function button(
	text: string,
	className: string,
	onClick: () => void,
): HTMLButtonElement {
	const element = document.createElement("button");
	element.type = "button";
	element.className = className;
	element.textContent = text;
	element.addEventListener("click", onClick);
	return element;
}

function languageName(code: string): string {
	try {
		return LANGUAGES.of(code) ?? code;
	} catch {
		return code;
	}
}

function size(bytes: number): string {
	return bytes > 1e6
		? `${(bytes / 1e6).toFixed(1)} MB`
		: `${Math.max(1, Math.round(bytes / 1e3))} KB`;
}

// Safari in a tab on iPhone or iPad, where stored data can be cleared after
// weeks without a visit; a Home Screen web app keeps it.
function iosSafariTab(): boolean {
	const ios =
		/iP(hone|ad|od)/u.test(navigator.userAgent) ||
		(navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
	const standalone =
		(navigator as Navigator & { standalone?: boolean }).standalone === true ||
		matchMedia("(display-mode: standalone)").matches;
	return ios && !standalone;
}

function initLibrary() {
	els.open.addEventListener("change", () => {
		if (els.open.files?.length) {
			void openFiles(els.open.files).finally(() => {
				els.open.value = "";
			});
		}
	});
	els.keep.addEventListener("change", () => void setKeep(els.keep.checked));
	els.exportAll.addEventListener("click", () => void exportAll());
	window.addEventListener("bitextual:overlay-closed", overlayClosed);
	window.addEventListener("pageshow", () => void render());
	void render();
}
