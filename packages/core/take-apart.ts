// Taking a bilingual book apart, and keeping only some of its chapters.
// - footnotesToTranslation: the translation as a book of its own, with the
//   original's chapters, headings and pictures, in the translation's
//   language (the original alone is footnotesToPlain, in convert.ts);
// - selectChapters: any EPUB with only the chosen chapters (numbered as
//   readBookForTranslation, and so describeEpub, numbers them);
// - translation titles: the published translation's own title, kept in the
//   bilingual book when it is made, for the translation's book.

import {
	DOMParser,
	MIME_TYPE,
	type Document as XmlDocument,
	type Element as XmlElement,
	type Node as XmlNode,
} from "@xmldom/xmldom";
import JSZip from "jszip";
import {
	collectCandidateBlocks,
	TRANSLATION_ONLY_FILE,
	TRANSLATION_ONLY_REF,
	translationUnits,
} from "./bilingual-epub.ts";
import { gutenbergRange, readBookForTranslation } from "./book.ts";
import {
	elementById,
	generateEpub,
	hasClass,
	removeNoteFiles,
	removeReference,
	resolvePath,
	rootPath,
	serializeXml,
	shortCode,
} from "./convert.ts";
import { upgradeToEpub3 } from "./epub3.ts";
import { languageName } from "./reader.ts";

export {
	footnotesToTranslation,
	readTranslationTitle,
	selectChapters,
	withTranslationTitle,
};
export type { TranslationOptions };

const NOTE_FILE = /\.bitextual-notes\.[^./]+$/u;
const CONTENT_FILE = /\.(x?html?)$/iu;
const TRANSLATION_TITLE = "bitextual:translation-title";
const MEDIA = new Set(["img", "svg", "image", "svg:svg", "math", "video"]);

type TranslationOptions = {
	/**
	 * Paragraphs without a translation stay, in the original language
	 * (marked with its lang); by default they are left out.
	 */
	keepUntranslated?: boolean;
	/** The book's title; by default the translation's own, if known, else "<title> (<language>)". */
	title?: string;
	/**
	 * A translation that is several paragraphs of the translated book
	 * becomes those paragraphs again (true); false keeps it one paragraph
	 * with its breaks.
	 */
	splitParagraphs?: boolean;
};

/**
 * The translation of a footnote EPUB (convert an inline one with
 * inlineToFootnotes first) as a book of its own: each translated paragraph
 * in place of its original, in the same element, so chapters, headings,
 * pictures and the book's own formatting stay; the language, title, table
 * of contents and identifier are the translation's.
 */
async function footnotesToTranslation(
	bytes: Uint8Array,
	options: TranslationOptions = {},
): Promise<Uint8Array> {
	const zip = await JSZip.loadAsync(bytes);
	const parser = new DOMParser({ onError: () => {} });
	const opfPath = await rootPath(zip);
	const opfText = (await zip.file(opfPath)?.async("text")) ?? "";
	const sourceLang = shortCode(
		opfText.match(/<dc:language[^>]*>([^<]*)</u)?.[1]?.trim() ?? "",
	);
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
	let targetLang = "";
	// one translation shared by several originals in a row (the aligner
	// matched one paragraph of the translation to them) is written once
	let previous = "";
	// headings' text in the original → in the translation, for the contents
	const headings = new Map<string, string>();
	for (const name of Object.keys(zip.files).sort()) {
		if (
			!CONTENT_FILE.test(name) ||
			NOTE_FILE.test(name) ||
			TRANSLATION_ONLY_FILE.test(name)
		) {
			continue;
		}
		const html = await zip.file(name)?.async("text");
		if (html == null || !/<body[\s>]/u.test(html)) {
			continue;
		}
		const document = parser.parseFromString(html, MIME_TYPE.XML_APPLICATION);
		const body = document.getElementsByTagName("body")[0];
		if (body == null) {
			continue;
		}
		const translated = new Set<XmlElement>();
		// what only the translation has: back in its place, as text
		const extras: XmlElement[] = [];
		for (const reference of Array.from(
			document.getElementsByTagName("a"),
		).filter((a) => hasClass(a, TRANSLATION_ONLY_REF))) {
			const [file = "", id = ""] = (reference.getAttribute("href") ?? "").split(
				"#",
			);
			const notesDocument = await noteDocument(resolvePath(name, file));
			const said = notesDocument
				? elementById(notesDocument, id)?.getElementsByTagName("p")[0]
				: undefined;
			let place = reference.parentNode as XmlElement | null;
			removeReference(reference);
			while (
				place?.parentNode?.nodeType === 1 &&
				!/^(body|div|section|article|main|blockquote)$/iu.test(
					(place.parentNode as XmlElement).tagName,
				)
			) {
				place = place.parentNode as XmlElement;
			}
			if (said == null || place?.parentNode == null) {
				continue;
			}
			const paragraph = document.importNode(said, true) as XmlElement;
			// without its label and the line break after it
			paragraph.removeChild(paragraph.firstChild as XmlNode);
			paragraph.removeChild(paragraph.firstChild as XmlNode);
			// several after one paragraph stay in their order
			while (extras.includes(place.nextSibling as XmlElement)) {
				place = place.nextSibling as XmlElement;
			}
			place.parentNode?.insertBefore(paragraph, place.nextSibling);
			extras.push(paragraph);
		}
		const references = Array.from(document.getElementsByTagName("a")).filter(
			(a) => hasClass(a, "bitextual-note-ref"),
		);
		for (const reference of references) {
			const href = reference.getAttribute("href") ?? "";
			const hash = href.indexOf("#");
			const file = hash <= 0 ? name : resolvePath(name, href.slice(0, hash));
			const id = decodeURIComponent(href.slice(hash + 1));
			const notesDocument = file === name ? document : await noteDocument(file);
			const aside = notesDocument && elementById(notesDocument, id);
			const paragraph = reference.parentNode as XmlElement | null;
			removeReference(reference);
			const translation = aside
				? Array.from(aside.getElementsByTagName("p"))[0]
				: undefined;
			if (paragraph == null || translation == null) {
				continue;
			}
			const said = (translation.textContent ?? "").replace(/\s+/gu, " ").trim();
			if (said === previous) {
				continue;
			}
			previous = said;
			const lang = shortCode(translation.getAttribute("lang") ?? "");
			targetLang ||= lang;
			if (/^h[1-6]$/iu.test(paragraph.tagName)) {
				headings.set(
					normalize(paragraph.textContent ?? ""),
					(translation.textContent ?? "").replace(/\s+/gu, " ").trim(),
				);
			}
			// the paragraph's pictures (a drop cap, a symbol) aren't translated
			const media = mediaOf(paragraph).filter((m) => m !== paragraph);
			while (paragraph.firstChild) {
				paragraph.removeChild(paragraph.firstChild);
			}
			for (const picture of media.filter(isLargePicture)) {
				paragraph.appendChild(picture);
			}
			for (
				let child = translation.firstChild;
				child != null;
				child = child.nextSibling
			) {
				paragraph.appendChild(document.importNode(child as XmlNode, true));
			}
			if (lang) {
				paragraph.setAttribute("lang", lang);
				paragraph.setAttribute("xml:lang", lang);
			}
			translated.add(paragraph);
		}
		for (const extra of extras) {
			translated.add(extra);
		}
		// the notes kept in the chapter itself, and their section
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
				/\.(bitextual-(note-ref|inline-translation)|only-in-translation-ref)/u.test(
					style.textContent ?? "",
				)
			) {
				style.parentNode?.removeChild(style);
			}
		}
		// what has no translation: left out, or kept in the original's language
		for (const { element } of collectCandidateBlocks(body)) {
			if (translated.has(element) || insideAny(element, translated)) {
				continue;
			}
			// a saved article's source, author and date are nobody's to translate
			if (isArticleDetails(element)) {
				continue;
			}
			if (options.keepUntranslated) {
				if (!element.getAttribute("lang") && sourceLang) {
					element.setAttribute("lang", sourceLang);
					element.setAttribute("xml:lang", sourceLang);
				}
				continue;
			}
			const media = mediaOf(element);
			const tag = element.tagName.toLowerCase();
			if (media.length > 0) {
				while (element.firstChild) {
					element.removeChild(element.firstChild);
				}
				for (const picture of media) {
					element.appendChild(picture);
				}
			} else if (tag === "td" || tag === "th") {
				while (element.firstChild) {
					element.removeChild(element.firstChild);
				}
			} else {
				element.parentNode?.removeChild(element);
			}
		}
		if (options.splitParagraphs !== false) {
			for (const element of translated) {
				splitAtBreaks(document, element);
			}
		}
		if (targetLang && document.documentElement) {
			document.documentElement.setAttribute("lang", targetLang);
			document.documentElement.setAttribute("xml:lang", targetLang);
		}
		zip.file(name, serializeXml(document, html));
	}
	await removeNoteFiles(zip, parser, true);
	await upgradeToEpub3(zip, opfPath);

	// the package: the translation's language, title and an identifier of its own
	const packageText = (await zip.file(opfPath)?.async("text")) ?? "";
	const opf = parser.parseFromString(packageText, MIME_TYPE.XML_APPLICATION);
	const first = (tag: string) => opf.getElementsByTagName(tag)[0];
	const title = (first("dc:title")?.textContent ?? "").trim();
	const language = shortCode(targetLang) || targetLang || "und";
	const newTitle =
		options.title ||
		readTitleMeta(opf) ||
		`${title || "Book"} (${languageName(language)})`;
	setText(opf, first("dc:title"), newTitle);
	setText(opf, first("dc:language"), language);
	const identifier = first("dc:identifier");
	if (identifier) {
		setText(opf, identifier, `urn:uuid:${uuid()}`);
	}
	for (const meta of Array.from(opf.getElementsByTagName("meta"))) {
		if (meta.getAttribute("name") === TRANSLATION_TITLE) {
			meta.parentNode?.removeChild(meta);
		}
	}
	zip.file(opfPath, serializeXml(opf, packageText));

	// the contents in the translation's words, where a heading says them
	for (const name of Object.keys(zip.files)) {
		if (!/\.(x?html?|ncx)$/iu.test(name)) {
			continue;
		}
		const text = (await zip.file(name)?.async("text")) ?? "";
		const isNcx = /\.ncx$/iu.test(name);
		if (!(isNcx || /epub:type\s*=\s*["'][^"']*\btoc\b/u.test(text))) {
			continue;
		}
		const document = parser.parseFromString(text, MIME_TYPE.XML_APPLICATION);
		const labels = isNcx
			? Array.from(document.getElementsByTagName("text"))
			: Array.from(document.getElementsByTagName("a"));
		for (const label of labels) {
			const translatedLabel = headings.get(normalize(label.textContent ?? ""));
			if (translatedLabel) {
				setText(document, label, translatedLabel);
			}
		}
		if (isNcx) {
			const docTitle = document.getElementsByTagName("docTitle")[0];
			const docText = docTitle?.getElementsByTagName("text")[0];
			if (docText) {
				setText(document, docText, newTitle);
			}
		}
		if (!isNcx && targetLang && document.documentElement) {
			document.documentElement.setAttribute("lang", targetLang);
			document.documentElement.setAttribute("xml:lang", targetLang);
		}
		zip.file(name, serializeXml(document, text));
	}
	return generateEpub(zip);
}

/** The pictures in an element (itself, if it is one). */
function mediaOf(element: XmlElement): XmlElement[] {
	if (MEDIA.has(element.tagName.toLowerCase())) {
		return [element];
	}
	const found: XmlElement[] = [];
	const walk = (node: XmlNode) => {
		for (let child = node.firstChild; child; child = child.nextSibling) {
			if (child.nodeType !== 1) {
				continue;
			}
			const tag = (child as XmlElement).tagName.toLowerCase();
			if (MEDIA.has(tag) && tag !== "math") {
				found.push(child as XmlElement);
			} else {
				walk(child);
			}
		}
	};
	walk(element);
	return found;
}

/** A picture of its own, not a drop cap or symbol in a line of text. */
function isLargePicture(picture: XmlElement): boolean {
	const height = Number(picture.getAttribute("height") ?? "");
	return !(height > 0 && height < 80);
}

function isArticleDetails(element: XmlElement): boolean {
	for (
		let node: XmlNode | null = element;
		node != null && node.nodeType === 1;
		node = node.parentNode
	) {
		if (
			/(^|\s)post-meta(\s|$)/.test(
				(node as XmlElement).getAttribute("class") ?? "",
			)
		) {
			return true;
		}
	}
	return false;
}

function insideAny(element: XmlElement, set: Set<XmlElement>): boolean {
	for (
		let node = element.parentNode;
		node != null && node.nodeType === 1;
		node = node.parentNode
	) {
		if (set.has(node as XmlElement)) {
			return true;
		}
	}
	return false;
}

/** A <p> whose text is several paragraphs (marked breaks) made into several. */
function splitAtBreaks(document: XmlDocument, element: XmlElement): void {
	if (element.tagName.toLowerCase() !== "p" || element.parentNode == null) {
		return;
	}
	const breaks = Array.from(element.getElementsByTagName("span")).filter(
		(span) =>
			hasClass(span, "bitextual-paragraph-break") &&
			span.parentNode === element,
	);
	if (breaks.length === 0) {
		return;
	}
	const parent = element.parentNode;
	let current = element;
	const next = element.nextSibling;
	const pieces: XmlElement[] = [];
	let child = element.firstChild;
	const fresh = () => {
		const made = element.cloneNode(false) as XmlElement;
		made.removeAttribute("id");
		pieces.push(made);
		return made;
	};
	// move everything after the first break into new paragraphs
	while (child != null && !breaks.includes(child as XmlElement)) {
		child = child.nextSibling;
	}
	while (child != null) {
		const after: XmlNode | null = child.nextSibling;
		if (breaks.includes(child as XmlElement)) {
			element.removeChild(child);
			current = fresh();
		} else {
			current.appendChild(child);
		}
		child = after;
	}
	for (const piece of pieces) {
		if (next) {
			parent.insertBefore(piece, next);
		} else {
			parent.appendChild(piece);
		}
	}
	void document;
}

function setText(
	document: XmlDocument,
	element: XmlElement | undefined,
	text: string,
): void {
	if (!element) {
		return;
	}
	while (element.firstChild) {
		element.removeChild(element.firstChild);
	}
	element.appendChild(document.createTextNode(text));
}

function normalize(text: string): string {
	return text
		.replace(/↔/gu, "")
		.normalize("NFKC")
		.toLowerCase()
		.replace(/[\s\p{P}]+/gu, " ")
		.trim();
}

function uuid(): string {
	return typeof crypto !== "undefined" && "randomUUID" in crypto
		? crypto.randomUUID()
		: "xxxxxxxx-xxxx-4xxx-8xxx-xxxxxxxxxxxx".replace(/x/gu, () =>
				Math.floor(Math.random() * 16).toString(16),
			);
}

function readTitleMeta(opf: XmlDocument): string {
	for (const meta of Array.from(opf.getElementsByTagName("meta"))) {
		if (meta.getAttribute("name") === TRANSLATION_TITLE) {
			return (meta.getAttribute("content") ?? "").trim();
		}
	}
	return "";
}

/** The published translation's own title, as kept in a bilingual EPUB ("" if none). */
async function readTranslationTitle(bytes: Uint8Array): Promise<string> {
	const zip = await JSZip.loadAsync(bytes);
	const opfText = (await zip.file(await rootPath(zip))?.async("text")) ?? "";
	return readTitleMeta(
		new DOMParser({ onError: () => {} }).parseFromString(
			opfText,
			MIME_TYPE.XML_APPLICATION,
		),
	);
}

/** A bilingual EPUB that remembers its translation's own title (for taking it apart). */
async function withTranslationTitle(
	bytes: Uint8Array,
	title: string,
): Promise<Uint8Array> {
	if (!title.trim()) {
		return bytes;
	}
	const zip = await JSZip.loadAsync(bytes);
	const opfPath = await rootPath(zip);
	const opfText = await zip.file(opfPath)?.async("text");
	if (opfText == null) {
		return bytes;
	}
	const parser = new DOMParser({ onError: () => {} });
	const opf = parser.parseFromString(opfText, MIME_TYPE.XML_APPLICATION);
	const metadata = opf.getElementsByTagName("metadata")[0];
	if (!metadata) {
		return bytes;
	}
	for (const meta of Array.from(opf.getElementsByTagName("meta"))) {
		if (meta.getAttribute("name") === TRANSLATION_TITLE) {
			meta.parentNode?.removeChild(meta);
		}
	}
	const meta = opf.createElementNS("http://www.idpf.org/2007/opf", "meta");
	meta.setAttribute("name", TRANSLATION_TITLE);
	meta.setAttribute("content", title.trim());
	metadata.appendChild(meta);
	zip.file(opfPath, serializeXml(opf, opfText));
	return generateEpub(zip);
}

/**
 * The EPUB with only the chosen chapters (1-based, as describeEpub numbers
 * them): the other chapters' paragraphs removed, files left with none of
 * the book's text dropped from the package and the contents, and notes no
 * longer referred to removed. Pages before the book's text (a cover) stay.
 * Works on plain and footnote EPUBs; turn an inline one into footnotes
 * first.
 */
async function selectChapters(
	bytes: Uint8Array,
	numbers: readonly number[],
): Promise<Uint8Array> {
	const book = await readBookForTranslation(bytes);
	const chosen = new Set(numbers);
	const all = translationUnits(book.spine);
	const [from] = gutenbergRange(all);
	const keep = new Set<number>();
	for (const chapter of book.chapters) {
		if (chosen.has(chapter.number)) {
			for (let i = chapter.start; i < chapter.end; i += 1) {
				keep.add(from + i);
			}
		}
	}
	if (keep.size === 0) {
		throw new Error("None of the chosen chapters is in this book.");
	}
	const zip = await JSZip.loadAsync(bytes);
	const parser = new DOMParser({ onError: () => {} });
	// spine documents: whether they had the book's text, and kept any
	const status: Array<{ path: string; had: boolean; kept: boolean }> = [];
	let index = 0;
	for (const spineDocument of book.spine) {
		if (
			spineDocument.path.includes(".bitextual-notes.") ||
			TRANSLATION_ONLY_FILE.test(spineDocument.path)
		) {
			continue;
		}
		const document = parser.parseFromString(
			spineDocument.html,
			MIME_TYPE.XML_APPLICATION,
		);
		const body = document.getElementsByTagName("body")[0];
		const blocks = body ? collectCandidateBlocks(body) : [];
		let kept = 0;
		const removed: XmlElement[] = [];
		for (const { element } of blocks) {
			if (keep.has(index)) {
				kept += 1;
			} else {
				removed.push(element);
			}
			index += 1;
		}
		status.push({
			path: spineDocument.path,
			had: blocks.length > 0,
			kept: kept > 0,
		});
		if (removed.length > 0 && kept > 0) {
			for (const element of removed) {
				element.parentNode?.removeChild(element);
			}
			zip.file(spineDocument.path, serializeXml(document, spineDocument.html));
		}
	}
	// a page without text (a picture) goes with the next page that has text
	const dropped = new Set<string>();
	const firstText = status.findIndex((s) => s.had);
	for (let i = status.length - 1, nextKept = true; i >= 0; i -= 1) {
		const s = status[i];
		if (!s) {
			continue;
		}
		if (s.had) {
			nextKept = s.kept;
			if (!s.kept) {
				dropped.add(s.path);
			}
		} else if (i > firstText && !nextKept) {
			dropped.add(s.path);
		}
	}
	for (const path of dropped) {
		zip.remove(path);
		const notes = path.replace(/(\.[^./]+)$/u, ".bitextual-notes$1");
		if (zip.file(notes)) {
			zip.remove(notes);
			dropped.add(notes);
		}
	}
	await dropFromPackage(zip, parser, dropped);
	await dropUnusedNotes(zip, parser);
	return generateEpub(zip);
}

/** Removed files out of the package, and contents entries that led to them. */
async function dropFromPackage(
	zip: JSZip,
	parser: DOMParser,
	dropped: Set<string>,
): Promise<void> {
	const opfPath = await rootPath(zip);
	const opfText = await zip.file(opfPath)?.async("text");
	if (opfText == null) {
		return;
	}
	const opf = parser.parseFromString(opfText, MIME_TYPE.XML_APPLICATION);
	const removedIds = new Set<string>();
	for (const item of Array.from(opf.getElementsByTagName("item"))) {
		const path = resolvePath(opfPath, item.getAttribute("href") ?? "");
		if (dropped.has(path)) {
			removedIds.add(item.getAttribute("id") ?? "");
			item.parentNode?.removeChild(item);
		}
	}
	for (const itemref of Array.from(opf.getElementsByTagName("itemref"))) {
		if (removedIds.has(itemref.getAttribute("idref") ?? "")) {
			itemref.parentNode?.removeChild(itemref);
		}
	}
	for (const reference of Array.from(opf.getElementsByTagName("reference"))) {
		const path = resolvePath(
			opfPath,
			(reference.getAttribute("href") ?? "").split("#")[0] ?? "",
		);
		if (dropped.has(path)) {
			reference.parentNode?.removeChild(reference);
		}
	}
	zip.file(opfPath, serializeXml(opf, opfText));
	// ids still in the book, to check contents entries against
	const ids = new Map<string, Set<string>>();
	const idsOf = async (path: string) => {
		let found = ids.get(path);
		if (found == null) {
			const text = (await zip.file(path)?.async("text")) ?? "";
			found = new Set(
				[...text.matchAll(/\sid\s*=\s*["']([^"']+)["']/gu)].map(
					(m) => m[1] ?? "",
				),
			);
			ids.set(path, found);
		}
		return found;
	};
	const gone = async (base: string, href: string) => {
		const [file = "", fragment = ""] = href.split("#");
		const path = file ? resolvePath(base, file) : base;
		if (dropped.has(path) || zip.file(path) == null) {
			return true;
		}
		return (
			fragment !== "" && !(await idsOf(path)).has(decodeURIComponent(fragment))
		);
	};
	for (const name of Object.keys(zip.files)) {
		const isNcx = /\.ncx$/iu.test(name);
		if (!isNcx && !/\.x?html?$/iu.test(name)) {
			continue;
		}
		const text = (await zip.file(name)?.async("text")) ?? "";
		if (!isNcx && !/epub:type\s*=\s*["'][^"']*\btoc\b/u.test(text)) {
			continue;
		}
		const document = parser.parseFromString(text, MIME_TYPE.XML_APPLICATION);
		if (isNcx) {
			for (const point of Array.from(
				document.getElementsByTagName("navPoint"),
			).reverse()) {
				const content = Array.from(point.childNodes).find(
					(c) => c.nodeType === 1 && (c as XmlElement).tagName === "content",
				) as XmlElement | undefined;
				const hasChildPoints = Array.from(point.childNodes).some(
					(c) => c.nodeType === 1 && (c as XmlElement).tagName === "navPoint",
				);
				if (
					content &&
					!hasChildPoints &&
					(await gone(name, content.getAttribute("src") ?? ""))
				) {
					point.parentNode?.removeChild(point);
				}
			}
		} else {
			for (const item of Array.from(
				document.getElementsByTagName("li"),
			).reverse()) {
				const link = Array.from(item.childNodes).find(
					(c) => c.nodeType === 1 && (c as XmlElement).tagName === "a",
				) as XmlElement | undefined;
				const nested = item.getElementsByTagName("li").length > 0;
				if (
					link &&
					!nested &&
					(await gone(name, link.getAttribute("href") ?? ""))
				) {
					const list = item.parentNode as XmlElement | null;
					list?.removeChild(item);
					// an emptied list goes too (navigation lists can't be empty)
					if (
						list &&
						list.getElementsByTagName("li").length === 0 &&
						list.parentNode?.nodeType === 1 &&
						(list.parentNode as XmlElement).tagName === "li"
					) {
						list.parentNode.removeChild(list);
					}
				}
			}
		}
		zip.file(name, serializeXml(document, text));
	}
}

/** Notes no paragraph refers to any more. */
async function dropUnusedNotes(zip: JSZip, parser: DOMParser): Promise<void> {
	const used = new Set<string>();
	const noteFiles: string[] = [];
	for (const name of Object.keys(zip.files)) {
		if (!CONTENT_FILE.test(name)) {
			continue;
		}
		if (NOTE_FILE.test(name) || TRANSLATION_ONLY_FILE.test(name)) {
			noteFiles.push(name);
			continue;
		}
		const text = (await zip.file(name)?.async("text")) ?? "";
		for (const match of text.matchAll(
			/<a\b[^>]*class="(?:bitextual-note-ref|only-in-translation-ref)"[^>]*>/gu,
		)) {
			const href = match[0].match(/href="([^"]*)"/u)?.[1] ?? "";
			const hash = href.indexOf("#");
			const file = hash <= 0 ? name : resolvePath(name, href.slice(0, hash));
			used.add(`${file}#${decodeURIComponent(href.slice(hash + 1))}`);
		}
	}
	for (const name of noteFiles) {
		const text = (await zip.file(name)?.async("text")) ?? "";
		const document = parser.parseFromString(text, MIME_TYPE.XML_APPLICATION);
		let changed = false;
		for (const aside of Array.from(document.getElementsByTagName("aside"))) {
			if (!used.has(`${name}#${aside.getAttribute("id") ?? ""}`)) {
				aside.parentNode?.removeChild(aside);
				changed = true;
			}
		}
		if (changed) {
			zip.file(name, serializeXml(document, text));
		}
	}
}
