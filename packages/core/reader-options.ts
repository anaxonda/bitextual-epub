// What a page showing the web reader adds to it: the book's id, a back
// button, a download menu. Markup only: the reader's inline script handles
// the buttons when they are there, so its CSP hashes stay the same. Kept
// apart from reader.ts so a page can use it without the EPUB code.

export {
	READER_DOWNLOAD_FORMATS,
	READER_DOWNLOAD_LABELS,
	type ReaderDownloadFormat,
	type ReaderOptionsMarkup,
	withReaderOptions,
};

type ReaderOptionsMarkup = {
	bookId?: string;
	back?: boolean;
	download?: boolean | { formats: readonly ReaderDownloadFormat[] };
};

/**
 * A reader's HTML for a page that shows it (in a frame): bookId keeps the
 * reading position under that id (localStorage "bt:lib:<id>:…"), and back
 * adds a "←" button at the start of the toolbar that posts "close" to the
 * parent; download adds a "Download ▾" menu after it whose items post
 * { type: "download", format } to the parent (the page makes the file).
 * None of them changes the reader's inline script or style.
 */
function withReaderOptions(html: string, options: ReaderOptionsMarkup): string {
	let out = html;
	if (options.bookId != null) {
		out = out
			.replace(/(<html\b[^>]*?)\sdata-book-id="[^"]*"/u, "$1")
			.replace(
				/<html(\s|>)/u,
				(_found, after: string) =>
					`<html data-book-id="${escapeAttr(options.bookId ?? "")}"${after}`,
			);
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
		const wanted =
			options.download === true
				? READER_DOWNLOAD_FORMATS
				: READER_DOWNLOAD_FORMATS.filter((format) =>
						(
							options.download as { formats: readonly string[] }
						).formats.includes(format),
					);
		const items = wanted
			.filter(
				(format) => !(plainBook && (format === "inline" || format === "plain")),
			)
			.map(
				(format) =>
					`<button role="menuitem" data-format="${format}">${READER_DOWNLOAD_LABELS[format]}</button>`,
			)
			.join("");
		if (items) {
			const control = `<div id="bt-download"><button id="bt-dl-toggle" title="Download" aria-label="Download" aria-haspopup="menu" aria-expanded="false"><span class="dl-icon" aria-hidden="true">⤓</span><span class="dl-label">Download</span> ▾</button><div id="bt-dl-menu" role="menu" hidden>${items}</div></div>`;
			out = out.includes('<button id="bt-back"')
				? out.replace(
						/<button id="bt-back"[^>]*>←<\/button>/u,
						(found) => `${found}\n${control}`,
					)
				: out.replace(
						/<header class="bar"[^>]*>/u,
						(found) => `${found}\n${control}`,
					);
		}
	}
	return out;
}

/** What the reader's "Download ▾" menu can ask the page for, in its order. */
const READER_DOWNLOAD_FORMATS = [
	"footnote",
	"inline",
	"plain",
	"reader-html",
	"pdf",
	"original",
] as const;
type ReaderDownloadFormat = (typeof READER_DOWNLOAD_FORMATS)[number];
const READER_DOWNLOAD_LABELS: Record<ReaderDownloadFormat, string> = {
	footnote: "EPUB with popup notes",
	inline: "EPUB with translations inline",
	plain: "EPUB without translations",
	"reader-html": "Web page (.html)",
	pdf: "PDF",
	original: "Original file",
};

function escapeAttr(text: string): string {
	return text
		.replaceAll("&", "&amp;")
		.replaceAll("<", "&lt;")
		.replaceAll(">", "&gt;")
		.replaceAll('"', "&quot;");
}
