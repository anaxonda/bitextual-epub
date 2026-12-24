// Changing a finished bilingual EPUB from one layout to another, so one saved
// copy (the footnote EPUB) can be turned into whatever is wanted later:
// - another paragraph-break style, by rewriting the marked break spans;
// - the inline layout, by moving each translation from its note to just
//   after its paragraph.
// Also: telling what a file is, and bringing a web reader made by an older
// version up to date.

import {
	DOMParser,
	MIME_TYPE,
	XMLSerializer,
	type Document as XmlDocument,
	type Element as XmlElement,
	type Node as XmlNode,
} from "@xmldom/xmldom";
import JSZip from "jszip";
import {
	type ParagraphBreaks,
	placeInlineTranslation,
	TRANSLATION_ONLY_FILE,
	TRANSLATION_ONLY_REF,
} from "./bilingual-epub.ts";
import { upgradeToEpub3 } from "./epub3.ts";
import { READER_CSS, READER_SCRIPT } from "./reader-assets.ts";

export {
	DRM_MESSAGE,
	describeEpub,
	elementById,
	FOOTNOTE_CSS,
	generate as generateEpub,
	hasClass,
	removeNoteFiles,
	removeReference,
	resolve as resolvePath,
	rootPath,
	serialize as serializeXml,
	shortCode,
	drmProtection,
	footnotesToInline,
	footnotesToPlain,
	inlineToFootnotes,
	isReaderHtml,
	upgradeReaderHtml,
	withParagraphBreaks,
};
export type { EpubDescription };

const XHTML_NS = "http://www.w3.org/1999/xhtml";
const NOTE_FILE = /\.bitextual-notes\.[^./]+$/u;
const BREAK_SPAN =
	/<span class="bitextual-paragraph-break"(?:\s[^>]*)?>[\s\S]*?<\/span>|<span class="bitextual-paragraph-break"(?:\s[^>]*)?\/>/gu;

const DRM_MESSAGE = "This book is DRM-protected and can't be opened.";

/** Font obfuscation, which DRM-free books use too: not protection. */
const FONT_OBFUSCATION = new Set([
	"http://www.idpf.org/2008/embedding",
	"http://ns.adobe.com/pdf/enc#RC",
]);

/**
 * Whether the EPUB's text is locked by DRM (Adobe ADEPT, Apple FairPlay,
 * Readium LCP, Kobo): its content files encrypted, as META-INF/encryption.xml
 * lists, or a licence file beside them, or the first page not readable as
 * HTML. Obfuscated fonts alone are fine.
 */
async function drmProtection(zip: JSZip): Promise<boolean> {
	if (zip.file("META-INF/sinf.xml") || zip.file("META-INF/license.lcpl")) {
		return true;
	}
	const encryption = await zip.file("META-INF/encryption.xml")?.async("text");
	if (encryption != null) {
		const algorithms = [
			...encryption.matchAll(
				/<(?:[\w-]+:)?EncryptionMethod\b[^>]*\bAlgorithm\s*=\s*["']([^"']+)["']/gu,
			),
		].map((match) => (match[1] ?? "").trim());
		if (algorithms.some((algorithm) => !FONT_OBFUSCATION.has(algorithm))) {
			return true;
		}
	}
	// Kobo's own: no encryption.xml, but the pages are ciphertext.
	try {
		const opfPath = await rootPath(zip);
		const opf = (await zip.file(opfPath)?.async("text")) ?? "";
		const first = opf.match(
			/<itemref\b[^>]*\bidref\s*=\s*["']([^"']+)["']/u,
		)?.[1];
		const item = [...opf.matchAll(/<item\b[^>]*>/gu)]
			.map((match) => match[0])
			.find((tag) =>
				new RegExp(
					`\\bid\\s*=\\s*["']${escapeRegExp(first ?? "")}["']`,
					"u",
				).test(tag),
			);
		const href = first && item?.match(/\bhref\s*=\s*["']([^"']+)["']/u)?.[1];
		const page = href ? zip.file(resolve(opfPath, href)) : null;
		if (page) {
			const head = (await page.async("uint8array")).slice(0, 2048);
			// any encoding (UTF-16 too): only the tag letters matter
			const text = new TextDecoder("latin1").decode(head).replaceAll("\0", "");
			return !/<(?:\?xml|!DOCTYPE|html|body|head)\b/iu.test(text);
		}
	} catch {
		// an odd package: let the book's own reading say what's wrong
	}
	return false;
}

function escapeRegExp(text: string): string {
	return text.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

type EpubDescription = {
	/** "footnotes" or "inline" for a bilingual EPUB; undefined otherwise. */
	layout: "footnotes" | "inline" | undefined;
	title: string;
	author: string;
	/** Some or all translations are machine-made. */
	machine: boolean;
	/** Language codes of the book and of its translations, when known. */
	sourceLang: string;
	targetLang: string;
};

async function describeEpub(bytes: Uint8Array): Promise<EpubDescription> {
	const zip = await JSZip.loadAsync(bytes);
	let footnotes = false;
	let inline = false;
	let machine = false;
	let targetLang = "";
	for (const name of Object.keys(zip.files)) {
		if (!/\.(x?html?)$/iu.test(name)) {
			continue;
		}
		const text = await zip.file(name)?.async("text");
		if (text == null) {
			continue;
		}
		footnotes ||= text.includes("bitextual-note-ref");
		inline ||= text.includes("bitextual-inline-translation");
		machine ||= text.includes("bitextual-machine-translation");
		targetLang ||=
			text.match(
				/(?:bitextual-translation-note|bitextual-inline-translation)[\s\S]{0,240}?\slang="([^"]+)"/u,
			)?.[1] ?? "";
	}
	const opfPath = await rootPath(zip);
	const opf = (await zip.file(opfPath)?.async("text")) ?? "";
	const meta = (tag: string) =>
		decodeEntities(
			opf
				.match(new RegExp(`<dc:${tag}[^>]*>([\\s\\S]*?)</dc:${tag}>`, "u"))?.[1]
				?.replace(/<[^>]+>/gu, "")
				.trim() ?? "",
		);
	return {
		layout: footnotes ? "footnotes" : inline ? "inline" : undefined,
		title: meta("title"),
		author: meta("creator"),
		machine,
		sourceLang: shortCode(meta("language")),
		targetLang: shortCode(targetLang),
	};
}

/** The same EPUB with its translations' paragraph breaks shown another way. */
async function withParagraphBreaks(
	bytes: Uint8Array,
	breaks: ParagraphBreaks,
): Promise<Uint8Array> {
	const zip = await JSZip.loadAsync(bytes);
	const replacement =
		breaks === "lines"
			? '<span class="bitextual-paragraph-break"><br/></span>'
			: `<span class="bitextual-paragraph-break">${breaks === "slash" ? " / " : " "}</span>`;
	for (const name of Object.keys(zip.files)) {
		if (!/\.(x?html?)$/iu.test(name)) {
			continue;
		}
		const text = await zip.file(name)?.async("text");
		if (text?.includes("bitextual-paragraph-break")) {
			zip.file(name, text.replace(BREAK_SPAN, replacement));
		}
	}
	// a book made before books were EPUB 3
	await upgradeToEpub3(zip, await rootPath(zip));
	return generate(zip);
}

/**
 * A footnote EPUB turned into the inline layout: each translation placed
 * just after its paragraph, the ↔ links and the note files removed.
 */
async function footnotesToInline(bytes: Uint8Array): Promise<Uint8Array> {
	const zip = await JSZip.loadAsync(bytes);
	const parser = new DOMParser();
	const notes = new Map<string, XmlDocument>();
	const noteDocument = async (path: string) => {
		let document = notes.get(path);
		if (document == null) {
			const text = await zip.file(path)?.async("text");
			if (text == null) {
				return undefined;
			}
			document = parser.parseFromString(text, MIME_TYPE.XML_APPLICATION);
			notes.set(path, document);
		}
		return document;
	};

	for (const name of Object.keys(zip.files)) {
		if (!/\.(x?html?)$/iu.test(name) || NOTE_FILE.test(name)) {
			continue;
		}
		const html = await zip.file(name)?.async("text");
		if (html == null || !html.includes("bitextual-note-ref")) {
			continue;
		}
		const document = parser.parseFromString(html, MIME_TYPE.XML_APPLICATION);
		const references = Array.from(document.getElementsByTagName("a")).filter(
			(a) => hasClass(a, "bitextual-note-ref"),
		);
		for (const reference of references) {
			const href = reference.getAttribute("href") ?? "";
			const hash = href.indexOf("#");
			const file = hash <= 0 ? name : resolve(name, href.slice(0, hash));
			const id = decodeURIComponent(href.slice(hash + 1));
			const notesDocument = file === name ? document : await noteDocument(file);
			const aside = notesDocument && elementById(notesDocument, id);
			const paragraph = reference.parentNode as XmlElement | null;
			removeReference(reference);
			if (aside == null || paragraph == null) {
				continue;
			}
			const translation = Array.from(aside.getElementsByTagName("p"))[0];
			if (translation == null) {
				continue;
			}
			placeInlineTranslation(paragraph, (tag) =>
				inlineElement(document, tag, translation, aside),
			);
			if (file === name) {
				aside.parentNode?.removeChild(aside);
			}
		}
		swapStyle(document);
		zip.file(name, serialize(document, html));
	}

	await removeNoteFiles(zip, parser);
	// a book made before books were EPUB 3
	await upgradeToEpub3(zip, await rootPath(zip));
	return generate(zip);
}

/** The note files go, from the archive and from the package. */
/** The pages of notes out of the book; `all` for the ✻ notes' page too. */
async function removeNoteFiles(
	zip: JSZip,
	parser: DOMParser,
	all = false,
): Promise<void> {
	const isNotes = (path: string) =>
		NOTE_FILE.test(path) || (all && TRANSLATION_ONLY_FILE.test(path));
	const opfPath = await rootPath(zip);
	const opfText = await zip.file(opfPath)?.async("text");
	if (opfText != null) {
		const opf = parser.parseFromString(opfText, MIME_TYPE.XML_APPLICATION);
		const removed = new Set<string>();
		for (const item of Array.from(opf.getElementsByTagName("item"))) {
			const href = item.getAttribute("href") ?? "";
			if (isNotes(decodeURIComponent(href))) {
				removed.add(item.getAttribute("id") ?? "");
				item.parentNode?.removeChild(item);
			}
		}
		for (const itemref of Array.from(opf.getElementsByTagName("itemref"))) {
			if (removed.has(itemref.getAttribute("idref") ?? "")) {
				itemref.parentNode?.removeChild(itemref);
			}
		}
		zip.file(opfPath, serialize(opf, opfText));
	}
	for (const name of Object.keys(zip.files)) {
		if (isNotes(name)) {
			zip.remove(name);
		}
	}
}

/**
 * A footnote EPUB without its translations: the ↔ links and the note
 * files removed, the book as it was before translations were added.
 */
async function footnotesToPlain(bytes: Uint8Array): Promise<Uint8Array> {
	const zip = await JSZip.loadAsync(bytes);
	const parser = new DOMParser();
	for (const name of Object.keys(zip.files)) {
		if (!/\.(x?html?)$/iu.test(name) || NOTE_FILE.test(name)) {
			continue;
		}
		const html = await zip.file(name)?.async("text");
		if (
			html == null ||
			!(html.includes("bitextual-") || html.includes(TRANSLATION_ONLY_REF))
		) {
			continue;
		}
		const document = parser.parseFromString(html, MIME_TYPE.XML_APPLICATION);
		for (const reference of Array.from(
			document.getElementsByTagName("a"),
		).filter(
			(a) =>
				hasClass(a, "bitextual-note-ref") || hasClass(a, TRANSLATION_ONLY_REF),
		)) {
			removeReference(reference);
		}
		// notes kept in the chapter itself, and their section
		for (const aside of Array.from(
			document.getElementsByTagName("aside"),
		).filter((a) => hasClass(a, "bitextual-translation-note"))) {
			aside.parentNode?.removeChild(aside);
		}
		for (const section of Array.from(
			document.getElementsByTagName("section"),
		).filter(
			(a) =>
				hasClass(a, "bitextual-footnotes") &&
				a.getElementsByTagName("aside").length === 0,
		)) {
			section.parentNode?.removeChild(section);
		}
		for (const style of Array.from(document.getElementsByTagName("style"))) {
			if (
				/\.(bitextual-note-ref|only-in-translation-ref)/u.test(
					style.textContent ?? "",
				)
			) {
				style.parentNode?.removeChild(style);
			}
		}
		zip.file(name, serialize(document, html));
	}
	await removeNoteFiles(zip, parser, true);
	await upgradeToEpub3(zip, await rootPath(zip));
	return generate(zip);
}

/**
 * An inline EPUB turned into the footnote layout: each translation moved
 * into a note, reached by a ↔ link after its paragraph, as if the book had
 * been made with footnotes.
 */
async function inlineToFootnotes(bytes: Uint8Array): Promise<Uint8Array> {
	const zip = await JSZip.loadAsync(bytes);
	const parser = new DOMParser();
	const added: string[] = [];
	let n = 0;
	for (const name of Object.keys(zip.files).sort()) {
		if (!/\.(x?html?)$/iu.test(name)) {
			continue;
		}
		const html = await zip.file(name)?.async("text");
		if (html == null || !html.includes("bitextual-inline-translation")) {
			continue;
		}
		const document = parser.parseFromString(html, MIME_TYPE.XML_APPLICATION);
		const notePath = name.replace(/(\.[^./]+)$/u, ".bitextual-notes$1");
		const noteFile = notePath.split("/").pop() ?? notePath;
		const sourceFile = name.split("/").pop() ?? name;
		const asides: string[] = [];
		const inlines = ["p", "li", "dd", "span"].flatMap((tag) =>
			Array.from(document.getElementsByTagName(tag)).filter((element) =>
				hasClass(element, "bitextual-inline-translation"),
			),
		);
		for (const inline of inlines) {
			// after its paragraph, or inside it at the end (a table cell)
			let source: XmlNode | null = hasClass(inline, "bitextual-inline-in")
				? inline.parentNode
				: inline.previousSibling;
			while (source != null && source.nodeType !== 1) {
				source = source.previousSibling;
			}
			const content =
				Array.from(inline.getElementsByTagName("span")).find((span) =>
					hasClass(span, "bitextual-inline-content"),
				) ?? inline;
			inline.parentNode?.removeChild(inline);
			if (source == null) {
				continue;
			}
			n += 1;
			const noteId = `bitextual-note-${n}`;
			const refId = `bitextual-ref-${n}`;
			const reference = document.createElementNS(XHTML_NS, "a");
			reference.setAttribute("href", `${encodeURI(noteFile)}#${noteId}`);
			reference.setAttribute("id", refId);
			reference.setAttribute("epub:type", "noteref");
			reference.setAttribute("role", "doc-noteref");
			reference.setAttribute("class", "bitextual-note-ref");
			reference.appendChild(document.createTextNode("↔"));
			source.appendChild(document.createTextNode(" "));
			source.appendChild(reference);
			const lang = inline.getAttribute("lang") ?? "";
			const inner = new XMLSerializer()
				.serializeToString(content)
				.replace(/^<[^>]+>|<\/[^>]+>$/gu, "");
			asides.push(
				`<aside id="${noteId}" epub:type="footnote" role="doc-footnote" class="bitextual-translation-note${hasClass(inline, "bitextual-machine-translation") ? " bitextual-machine-translation" : ""}"><p${lang ? ` lang="${lang}" xml:lang="${lang}"` : ""}>${inner}</p><a href="${encodeURI(sourceFile)}#${refId}" class="bitextual-backlink">Back</a></aside>`,
			);
		}
		for (const style of Array.from(document.getElementsByTagName("style"))) {
			if ((style.textContent ?? "").includes(".bitextual-inline-translation")) {
				while (style.firstChild) {
					style.removeChild(style.firstChild);
				}
				style.appendChild(document.createTextNode(FOOTNOTE_CSS));
			}
		}
		zip.file(name, serialize(document, html));
		zip.file(
			notePath,
			`<?xml version="1.0" encoding="UTF-8"?>\n<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>Translations</title><style>${FOOTNOTE_CSS}</style></head><body><section class="bitextual-footnotes" epub:type="footnotes">${asides.join("")}</section></body></html>`,
		);
		added.push(notePath);
	}

	const opfPath = await rootPath(zip);
	const opfText = await zip.file(opfPath)?.async("text");
	if (opfText != null && added.length > 0) {
		const opf = parser.parseFromString(opfText, MIME_TYPE.XML_APPLICATION);
		const manifest = opf.getElementsByTagName("manifest")[0];
		const spine = opf.getElementsByTagName("spine")[0];
		const base = opfPath.split("/").slice(0, -1);
		for (const [index, path] of added.entries()) {
			const parts = path.split("/");
			let common = 0;
			while (common < base.length && base[common] === parts[common]) {
				common += 1;
			}
			const href = [
				...base.slice(common).map(() => ".."),
				...parts.slice(common),
			].join("/");
			const item = opf.createElement("item");
			item.setAttribute("id", `bitextual-notes-${index + 1}`);
			item.setAttribute("href", encodeURI(href));
			item.setAttribute("media-type", "application/xhtml+xml");
			manifest?.appendChild(item);
			const itemref = opf.createElement("itemref");
			itemref.setAttribute("idref", `bitextual-notes-${index + 1}`);
			itemref.setAttribute("linear", "no");
			spine?.appendChild(itemref);
		}
		zip.file(opfPath, serialize(opf, opfText));
	}
	// a book made before books were EPUB 3
	await upgradeToEpub3(zip, await rootPath(zip));
	return generate(zip);
}

const FOOTNOTE_CSS =
	".bitextual-note-ref { -cr-hint: noteref; font-size: 0.8em; vertical-align: super; text-decoration: none; }" +
	".bitextual-note-ref:hover { text-decoration: underline; }" +
	".bitextual-footnotes { margin: 0; padding: 0; }" +
	".bitextual-translation-note { -cr-hint: footnote; margin: 0 0 0.6em; font-size: 0.9em; line-height: 1.25; }" +
	".bitextual-translation-note p { margin: 0 0 0.3em; font-size: inherit; }" +
	".bitextual-backlink { text-decoration: none; font-size: 0.9em; }";

function inlineElement(
	document: XmlDocument,
	tag: string,
	translation: XmlElement,
	aside: XmlElement,
): XmlElement {
	const element = document.createElementNS(XHTML_NS, tag);
	element.setAttribute(
		"class",
		hasClass(aside, "bitextual-machine-translation")
			? "bitextual-inline-translation bitextual-machine-translation"
			: "bitextual-inline-translation",
	);
	const lang = translation.getAttribute("lang");
	if (lang) {
		element.setAttribute("lang", lang);
		element.setAttribute("xml:lang", lang);
	}
	const span = document.createElementNS(XHTML_NS, "span");
	span.setAttribute("class", "bitextual-inline-content");
	for (
		let child = translation.firstChild;
		child != null;
		child = child.nextSibling
	) {
		span.appendChild(document.importNode(child as XmlNode, true));
	}
	element.appendChild(span);
	return element;
}

// The link and the space written before it.
function removeReference(reference: XmlElement): void {
	const before = reference.previousSibling;
	if (before?.nodeType === 3 && before.nodeValue === " ") {
		before.parentNode?.removeChild(before);
	}
	reference.parentNode?.removeChild(reference);
}

const INLINE_CSS =
	".bitextual-inline-translation { margin: 0.15em 0 0.75em 1.1em; padding: 0; text-indent: 0 !important; font-size: 0.9em; line-height: 1.25; color: #444; }" +
	".bitextual-inline-content { display: inline; font-style: italic; }" +
	"span.bitextual-inline-translation { display: block; }" +
	".bitextual-inline-in { margin-left: 0; }";

function swapStyle(document: XmlDocument): void {
	for (const style of Array.from(document.getElementsByTagName("style"))) {
		if ((style.textContent ?? "").includes(".bitextual-note-ref")) {
			while (style.firstChild) {
				style.removeChild(style.firstChild);
			}
			style.appendChild(document.createTextNode(INLINE_CSS));
		}
	}
}

/** A web reader file made by this project, of any version. */
function isReaderHtml(html: string): boolean {
	return (
		/<meta name="generator" content="bitextual-epub/u.test(html) ||
		(html.includes('class="pair') && html.includes('id="toc"'))
	);
}

/**
 * A web reader made by an older version, with today's style and script, so
 * it gets the current features and runs under the website's policy (which
 * allows only the current script).
 */
function upgradeReaderHtml(html: string): string {
	let out = html;
	// toolbar buttons today's script expects
	const missing = [
		[
			'id="breaks"',
			'<button id="breaks" title="Paragraph breaks in translations (P)" aria-label="Paragraph breaks in translations">¶</button>',
		],
		[
			'id="define"',
			'<button id="define" title="Definitions: off (D)" aria-label="Definitions" aria-pressed="false"></button><button id="lookup-settings" title="Definitions and translations: settings" aria-label="Definitions and translations: settings">⚙</button>',
		],
	]
		.filter(([id]) => !out.includes(id as string))
		.map(([, button]) => button)
		.join("");
	if (missing) {
		// before the text buttons: A− in older files, Aa in newer ones
		out = out.replace(
			/<button id="(font-down|text-settings)"/u,
			(found) => `${missing}${found}`,
		);
	}
	if (!out.includes("data-source-code=")) {
		out = out.replace(
			/<html([^>]*?)\slang="([^"]*)"/u,
			(_all, rest, lang) =>
				`<html${rest} lang="${lang}" data-source-code="${lang}"`,
		);
	}
	out = out.replace(
		/<meta name="viewport" content="width=device-width, initial-scale=1">/u,
		'<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">',
	);
	out = out.replace(
		/<style>[\s\S]*?<\/style>/u,
		() => `<style>${READER_CSS}</style>`,
	);
	const scripts = out.match(/<script>[\s\S]*?<\/script>/gu) ?? [];
	const last = scripts.at(-1);
	if (last != null) {
		out = out.replace(last, () => `<script>${READER_SCRIPT}</script>`);
	}
	return out;
}

function hasClass(element: XmlElement, name: string): boolean {
	return (element.getAttribute("class") ?? "").split(/\s+/u).includes(name);
}

function elementById(
	document: XmlDocument,
	id: string,
): XmlElement | undefined {
	for (const tag of ["aside", "div", "li", "p", "section"]) {
		for (const element of Array.from(document.getElementsByTagName(tag))) {
			if (element.getAttribute("id") === id) {
				return element;
			}
		}
	}
	return undefined;
}

function resolve(fromPath: string, href: string): string {
	const parts = [
		...fromPath.split("/").slice(0, -1),
		...decodeURIComponent(href).split("/"),
	];
	const out: string[] = [];
	for (const part of parts) {
		if (part === "..") {
			out.pop();
		} else if (part !== "." && part.length > 0) {
			out.push(part);
		}
	}
	return out.join("/");
}

async function rootPath(zip: JSZip): Promise<string> {
	const container =
		(await zip.file("META-INF/container.xml")?.async("text")) ?? "";
	return container.match(/full-path="([^"]+)"/u)?.[1] ?? "";
}

function serialize(document: XmlDocument, original: string): string {
	const content = new XMLSerializer().serializeToString(document);
	const declaration =
		original.startsWith("<?xml") && !content.startsWith("<?xml")
			? '<?xml version="1.0" encoding="UTF-8"?>\n'
			: "";
	const doctype = original.match(/<!DOCTYPE[^>]*>/iu);
	const doctypeText =
		doctype == null || /<!DOCTYPE\s/iu.test(content) ? "" : `${doctype[0]}\n`;
	return `${declaration}${doctypeText}${content}`;
}

// The mimetype entry first and stored, as EPUB readers expect.
async function generate(zip: JSZip): Promise<Uint8Array> {
	const out = new JSZip();
	const mimetype = await zip.file("mimetype")?.async("text");
	if (mimetype != null) {
		out.file("mimetype", mimetype, { compression: "STORE" });
	}
	for (const [name, entry] of Object.entries(zip.files)) {
		if (name === "mimetype" || entry.dir) {
			continue;
		}
		out.file(name, await entry.async("uint8array"));
	}
	return out.generateAsync({
		type: "uint8array",
		compression: "DEFLATE",
		mimeType: "application/epub+zip",
	});
}

function decodeEntities(text: string): string {
	return text
		.replace(/&lt;/gu, "<")
		.replace(/&gt;/gu, ">")
		.replace(/&quot;/gu, '"')
		.replace(/&#39;|&apos;/gu, "'")
		.replace(/&#(\d+);/gu, (_, n) => String.fromCodePoint(Number(n)))
		.replace(/&amp;/gu, "&");
}

const THREE_LETTER: Record<string, string> = {
	eng: "en",
	fra: "fr",
	fre: "fr",
	spa: "es",
	deu: "de",
	ger: "de",
	ita: "it",
	por: "pt",
	rus: "ru",
	nld: "nl",
	dut: "nl",
	jpn: "ja",
	zho: "zh",
	chi: "zh",
	tur: "tr",
	pol: "pl",
	swe: "sv",
	lat: "la",
	ell: "el",
	gre: "el",
};

function shortCode(code: string): string {
	const base = code.split(/[-_]/u)[0]?.toLowerCase() ?? "";
	return THREE_LETTER[base] ?? base;
}
