// What a page showing the web reader adds to it: the book's id, a back
// button, a download menu. Markup only: the reader's inline script handles
// the buttons when they are there, so its CSP hashes stay the same. Kept
// apart from reader.ts so a page can use it without the EPUB code.

export {
	READER_DOWNLOAD_FORMATS,
	READER_DOWNLOAD_LABELS,
	type ReaderDownloadFormat,
	type ReaderDownloadMenu,
	type ReaderOptionsMarkup,
	withReaderOptions,
};

type ReaderOptionsMarkup = {
	bookId?: string;
	back?: boolean;
	download?: boolean | ReaderDownloadMenu;
	/** The toolbar hides while reading and comes back on scrolling up or a tap (default true). */
	autoHide?: boolean;
	/** A full-screen button (⛶, F) where the browser allows one (default true). */
	fullscreen?: boolean;
};

/** Which downloads the page showing the reader can make. */
type ReaderDownloadMenu = {
	formats: readonly ReaderDownloadFormat[];
	/** An "Only some chapters…" item; the message then has the chosen chapters. */
	chapters?: boolean;
	/** An "Anki deck (.apkg)" button by the looked-up words, asking the page for one. */
	anki?: boolean;
};

/**
 * A reader's HTML for a page that shows it (in a frame): bookId keeps the
 * reading position, highlights and looked-up words under that id
 * (localStorage "bt:lib:<id>:…"), and back adds a "←" button at the start
 * of the toolbar that posts "close" to the parent; download adds a
 * "Download ▾" menu after it whose items post { type: "download", format,
 * paragraphBreaks, chapters? } to the parent (the page makes the file).
 * autoHide: false keeps the toolbar in view; fullscreen: false leaves out
 * the full-screen button. None of them changes the reader's inline script
 * or style.
 */
function withReaderOptions(html: string, options: ReaderOptionsMarkup): string {
	let out = html;
	const setHtmlAttribute = (name: string, value: string | undefined) => {
		out = out.replace(
			new RegExp(`(<html\\b[^>]*?)\\s${name}="[^"]*"`, "u"),
			"$1",
		);
		if (value != null) {
			out = out.replace(
				/<html(\s|>)/u,
				(_found, after: string) =>
					`<html ${name}="${escapeAttr(value)}"${after}`,
			);
		}
	};
	if (options.bookId != null) {
		setHtmlAttribute("data-book-id", options.bookId);
	}
	if (options.autoHide != null) {
		setHtmlAttribute("data-autohide", options.autoHide ? undefined : "0");
	}
	if (options.fullscreen != null) {
		setHtmlAttribute("data-fullscreen", options.fullscreen ? undefined : "0");
	}
	if (options.back && !out.includes('<button id="bt-back"')) {
		out = out.replace(
			/<header class="bar"[^>]*>/u,
			(found) =>
				`${found}\n<button id="bt-back" title="Back" aria-label="Back">←</button>`,
		);
	}
	if (options.download && !out.includes('<div id="bt-download"')) {
		const plainBook = /<html\b[^>]*\sdata-plain[\s>=]/u.test(out);
		const menu: ReaderDownloadMenu =
			options.download === true
				? {
						formats: READER_DOWNLOAD_FORMATS.filter(
							(format) => !PAGE_ONLY.has(format),
						),
						chapters: true,
						anki: false,
					}
				: options.download;
		const wanted = READER_DOWNLOAD_FORMATS.filter((format) =>
			menu.formats.includes(format),
		);
		const items = wanted
			.filter((format) => !(plainBook && BILINGUAL_ONLY.has(format)))
			.map(
				(format) =>
					`<button role="menuitem" data-format="${format}">${downloadLabel(format, wanted, plainBook)}</button>`,
			)
			.join("");
		if (items) {
			const flags = `${menu.chapters ? " data-chapters" : ""}${menu.anki ? " data-anki" : ""}`;
			const control = `<div id="bt-download"${flags}><button id="bt-dl-toggle" title="Download" aria-label="Download" aria-haspopup="menu" aria-expanded="false"><span class="dl-icon" aria-hidden="true">⤓</span><span class="dl-label">Download</span> ▾</button><div id="bt-dl-menu" role="menu" hidden>${items}</div></div>`;
			// At the right-hand end of the bar: the top-left corner is Contents.
			out = out.replace(
				/(<header class="bar"[^>]*>[\s\S]*?)<\/header>/u,
				(_, bar) => `${bar}${control}\n</header>`,
			);
		}
	}
	return out;
}

/**
 * What the reader's "Download ▾" menu can ask the page for, in its order:
 * the bilingual EPUB either way, the original alone, the translation
 * alone, the reader itself, a PDF, the file the book came from.
 */
const READER_DOWNLOAD_FORMATS = [
	"footnote",
	"inline",
	"plain",
	"translation",
	"pdf",
	"pdf-side",
	"pdf-translation",
	"reader-html",
	"original",
] as const;
type ReaderDownloadFormat = (typeof READER_DOWNLOAD_FORMATS)[number];
const READER_DOWNLOAD_LABELS: Record<ReaderDownloadFormat, string> = {
	footnote: "EPUB, translations as popup notes",
	inline: "EPUB, translation under each paragraph",
	plain: "EPUB, original only",
	translation: "EPUB, translation only",
	"reader-html": "Web page (.html)",
	pdf: "PDF",
	"pdf-side": "PDF, side by side",
	"pdf-translation": "PDF, translation only",
	original: "Original file",
};
/** Formats a book without translations can't be made into ("plain" is then just "EPUB"). */
const BILINGUAL_ONLY = new Set<ReaderDownloadFormat>([
	"footnote",
	"inline",
	"translation",
	"pdf-side",
	"pdf-translation",
]);
/** Made by the page that shows the reader; a reader on its own can't. */
const PAGE_ONLY = new Set<ReaderDownloadFormat>([
	"pdf-side",
	"pdf-translation",
]);

function downloadLabel(
	format: ReaderDownloadFormat,
	offered: readonly ReaderDownloadFormat[],
	plainBook: boolean,
): string {
	if (plainBook && format === "plain") {
		return "EPUB";
	}
	if (format === "pdf" && !plainBook && offered.includes("pdf-side")) {
		return "PDF, translation under each paragraph";
	}
	return READER_DOWNLOAD_LABELS[format];
}

function escapeAttr(text: string): string {
	return text
		.replaceAll("&", "&amp;")
		.replaceAll("<", "&lt;")
		.replaceAll(">", "&gt;")
		.replaceAll('"', "&quot;");
}
