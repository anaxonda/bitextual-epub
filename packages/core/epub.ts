import type { Document, Element } from "@xmldom/xmldom";
import { DOMParser, MIME_TYPE } from "@xmldom/xmldom";
import { compile as compileHtmlConvert } from "html-to-text";
import JSZip, { type JSZipObject } from "jszip";
import { numericEntities } from "./epub3.ts";

export { epubToText, epubSections, epubSpineDocuments };

export type { EpubContent, EpubSectionContent, EpubSpineDocument };

type EpubContent = {
	title: string;
	text: string;
};

type EpubSectionContent = {
	id: string;
	title: string;
	text: string;
};

type EpubSpineDocument = EpubSectionContent & {
	path: string;
	html: string;
};

async function epubToText(epubBytes: ArrayBuffer): Promise<EpubContent> {
	const epub = await Epub.fromEpubBytes(epubBytes);
	const sections = await epub.sections();
	const epubText = sections.map((section) => section.text).join("\n");
	const title = epub.title();
	const normalizedText = epubText.replace(/\r\n/g, "\n");
	const trimmedText = normalizedText.replace(/\n+/g, "\n").trim();
	if (trimmedText.length === 0) {
		throw new Error("epub text is empty");
	}
	return {
		title,
		text: trimmedText,
	};
}

async function epubSections(
	epubBytes: ArrayBuffer,
): Promise<EpubSectionContent[]> {
	const epub = await Epub.fromEpubBytes(epubBytes);
	return epub.sections();
}

async function epubSpineDocuments(
	epubBytes: ArrayBuffer,
): Promise<EpubSpineDocument[]> {
	const epub = await Epub.fromEpubBytes(epubBytes);
	return epub.spineContents();
}

const HEADINGS = ["h1", "h2", "h3", "h4", "h5", "h6"];
const htmlToText = compileHtmlConvert({
	selectors: [
		// don't include links in text
		{ selector: "a", options: { ignoreHref: true } },
		// don't include images in text
		{ selector: "img", format: "skip" },
		// keep headings as written, not in capitals
		...HEADINGS.map((selector) => ({
			selector,
			options: { uppercase: false },
		})),
		{ selector: "table", options: { uppercaseHeaderCells: false } },
		// a rule is decoration, not a line of dashes
		{ selector: "hr", format: "skip" },
		// the book's own footnotes are not part of the running text
		...[
			".footnote",
			".footnotes",
			".endnote",
			".endnotes",
			"[epub\\:type~=footnote]",
			"[epub\\:type~=footnotes]",
			"[epub\\:type~=endnote]",
			"[epub\\:type~=endnotes]",
			"[epub\\:type~=rearnote]",
			"[role=doc-footnote]",
			"[role=doc-endnote]",
			"[role=doc-endnotes]",
		].map((selector) => ({ selector, format: "skip" })),
	],
	wordwrap: false,
});

/**
 * A link whose whole text is a footnote marker such as [1], (2), 3 or *,
 * pointing inside the book: the marker, not the word it follows, so it is
 * left out of the text. Also dropped when it carries a noteref role.
 */
const NOTE_MARKER_LINK = /<a\b([^>]*)>((?:(?!<\/a>)[\s\S]){0,200})<\/a>/gi;

function withoutNoteMarkers(html: string): string {
	return html.replace(
		NOTE_MARKER_LINK,
		(whole, attributes: string, inner: string) => {
			const text = inner.replace(/<[^>]*>/g, "").trim();
			const isNoteRef =
				/(epub:type|role)="[^"]*\b(noteref|doc-noteref)\b/i.test(attributes);
			const internal = /href="[^"]*#[^"]*"/i.test(attributes);
			const marker =
				/^(\[\s*\d{1,3}\s*\]|\(\d{1,3}\)|\d{1,3}|\*{1,3}|†|‡)$/.test(text);
			return isNoteRef || (internal && marker) ? "" : whole;
		},
	);
}

class Epub {
	#files: { [p: string]: JSZip.JSZipObject };
	#rootDir: string;
	#opfDom: Document;

	private constructor(
		files: { [p: string]: JSZip.JSZipObject },
		rootDir: string,
		opfDom: Document,
	) {
		this.#files = files;
		this.#rootDir = rootDir;
		this.#opfDom = opfDom;
	}

	static async fromEpubBytes(epubBytes: ArrayBuffer): Promise<Epub> {
		const domParser = new DOMParser();
		const zip = await JSZip.loadAsync(epubBytes);
		const files = zip.files;

		const rootPath = await getRootPath(domParser, files);
		const rootDir = rootPath.split("/").slice(0, -1).join("/");
		const opfDom = await epubZipDom(domParser, files, rootPath);
		return new Epub(files, rootDir, opfDom);
	}

	title(): string {
		const t = this.#opfDom.getElementsByTagName("dc:title")[0]?.textContent;
		return t ?? "epub";
	}

	async sections(): Promise<EpubSectionContent[]> {
		return (await this.spineContents()).map(({ id, title, text }) => ({
			id,
			title,
			text,
		}));
	}

	async spineContents(): Promise<EpubSpineDocument[]> {
		const sections: EpubSpineDocument[] = [];
		let sectionIndex = 1;
		for await (const [path, html] of this.spineDocuments()) {
			const text = normalizeSectionText(
				htmlToText(withoutNoteMarkers(expandSelfClosing(html))),
			);
			if (!isMeaningfulSectionText(text)) {
				continue;
			}
			sections.push({
				path,
				html,
				id: sectionIdFromPath(path, sectionIndex),
				title: titleFromHtml(path, html, text, sectionIndex),
				text,
			});
			sectionIndex += 1;
		}
		return sections;
	}

	async *htmls(): AsyncGenerator<string> {
		for await (const [, html] of this.spineDocuments()) {
			yield html;
		}
	}

	async *spineDocuments(): AsyncGenerator<[string, string]> {
		const manifest = this.#opfDom.getElementsByTagName("manifest")[0];
		if (manifest === undefined) {
			throw new Error(`manifest not found in DOM: ${this.#opfDom.toString()}`);
		}
		const manifestMap: Map<string, string> = mkManifestMap(manifest);

		const spineHtmls = getSpineHtmls(
			this.#files,
			this.#opfDom,
			manifestMap,
			this.#rootDir,
		);
		for await (const [path, html] of spineHtmls) {
			yield [path, html];
		}
	}
}

function pathJoin(base: string, relative: string): string {
	if (base.trim().length === 0) {
		return relative;
	}

	// Split both paths into components
	const baseComponents = base.split("/");
	const relativeComponents = relative.split("/");

	// Iterate over each component in the relative path
	for (const component of relativeComponents) {
		if (component === "..") {
			// Go up one level
			baseComponents.pop();
		} else if (component !== ".") {
			// Go into subdirectory
			baseComponents.push(component);
		}
	}

	// Join all components back into a single string
	return baseComponents.join("/");
}

async function epubZipDom(
	parser: DOMParser,
	files: Record<string, JSZipObject>,
	filePath: string,
): Promise<Document> {
	const file = files[filePath];
	if (file === undefined) {
		throw new Error(`file not found at ${filePath}`);
	}
	const fileText = await file.async("text");
	return parser.parseFromString(fileText, MIME_TYPE.XML_APPLICATION);
}

async function getRootPath(
	parser: DOMParser,
	files: Record<string, JSZipObject>,
): Promise<string> {
	const containerDom = await epubZipDom(
		parser,
		files,
		"META-INF/container.xml",
	);

	const rootPath = containerDom
		.getElementsByTagName("rootfile")[0]
		?.getAttribute("full-path");
	if (rootPath == null) {
		throw new Error(
			`rootPath not found in container DOM: ${containerDom.toString()}`,
		);
	}
	return rootPath;
}

async function* getSpineHtmls(
	files: Record<string, JSZipObject>,
	dom: Document,
	manifestMap: Map<string, string>,
	rootDir: string,
): AsyncGenerator<[string, string]> {
	const spine = dom.getElementsByTagName("spine")[0];
	if (spine === undefined) {
		throw new Error(`spine not found in DOM: ${dom.toString()}`);
	}
	const spineArr = Array.from(spine.getElementsByTagName("itemref"));
	for (const elem of spineArr) {
		const idref = elem.getAttribute("idref");
		if (idref === null) {
			console.error(`idref not found in spine element: ${elem.toString()}`);
			continue;
		}
		const filePath = manifestMap.get(idref);
		if (filePath === undefined) {
			console.error(`file with id ${idref} not found in manifest`);
			continue;
		}
		const literalPath = pathJoin(rootDir, filePath);
		const fullPath =
			files[literalPath] == null
				? pathJoin(
						rootDir,
						filePath
							.split("/")
							.map((segment) => {
								try {
									return decodeURIComponent(segment);
								} catch {
									return segment;
								}
							})
							.join("/"),
					)
				: literalPath;
		const file = files[fullPath];
		if (file === undefined) {
			console.error(`file with at ${fullPath} not found.`);
			continue;
		}
		// named entities an XHTML DTD defines, as characters the XML parser
		// knows without it
		const text = numericEntities(await file.async("text"));
		yield [fullPath, text] as const;
	}
}

function mkManifestMap(manifest: Element): Map<string, string> {
	const items = (() => {
		let is = manifest.getElementsByTagName("item");
		if (is.length === 0) {
			is = manifest.getElementsByTagName("opf:item");
		}
		return is;
	})();
	if (items.length === 0) {
		throw new Error(`no items found in manifest: ${manifest}`);
	}
	const itemPairs = Array.from(items)
		.map((item, n) => {
			const id = item.getAttribute("id");
			if (id === null) {
				console.error(`id not found in manifest item ${n}: ${item.toString()}`);
				return null;
			}
			const href = item.getAttribute("href");
			if (href === null) {
				console.error(
					`href not found in manifest item ${n}: ${item.toString()}`,
				);
				return null;
			}
			return [id, href] as const;
		})
		.filter((item): item is [string, string] => item !== null);
	const itemMap = new Map(itemPairs);
	return itemMap;
}

const VOID_ELEMENTS = new Set([
	"area",
	"base",
	"br",
	"col",
	"embed",
	"hr",
	"img",
	"input",
	"link",
	"meta",
	"param",
	"source",
	"track",
	"wbr",
]);

/**
 * EPUB pages are XHTML, where an empty element may be written `<pre/>`.
 * The HTML text converter reads that as an opening tag left open, so an
 * empty `<pre/>` would keep every line break after it (Gutenberg's
 * Candide has one). Written out as a pair, it means what XHTML means.
 */
function expandSelfClosing(html: string): string {
	return html.replace(
		/<([A-Za-z][\w:.-]*)(\s[^<>]*?)?\s*\/>/g,
		(whole, tag: string, attributes = "") =>
			VOID_ELEMENTS.has(tag.toLowerCase())
				? whole
				: `<${tag}${attributes}></${tag}>`,
	);
}

function normalizeSectionText(text: string): string {
	return text.replace(/\r\n/g, "\n").replace(/\n+/g, "\n").trim();
}

function isMeaningfulSectionText(text: string): boolean {
	return /[\p{L}\p{N}]/u.test(text);
}

function titleFromHtml(
	path: string,
	html: string,
	text: string,
	sectionIndex: number,
): string {
	const rawTitle =
		html
			.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1]
			?.replace(/^#ncx#/, "") ?? "";
	const title = rawTitle.trim();
	const fallbackBase =
		path
			.split("/")
			.at(-1)
			?.replace(/\.[^.]+$/, "") ?? "";
	if (/^chap\d+$/i.test(fallbackBase)) {
		const chapterNumber = Number.parseInt(fallbackBase.replace(/\D+/g, ""), 10);
		if (!Number.isNaN(chapterNumber)) {
			return `Chapter ${chapterNumber}`;
		}
	}
	if (/^tit\d+$/i.test(fallbackBase)) {
		return "Title Page";
	}
	if (/^bio\d+$/i.test(fallbackBase)) {
		return "About the Author";
	}
	if (/^epi\d+$/i.test(fallbackBase)) {
		return "Epigraph";
	}
	if (isSpecificSectionTitle(title)) {
		return title;
	}
	const firstLine = text
		.split("\n")
		.map((line) => line.trim())
		.find((line) => /[\p{L}\p{N}]/u.test(line));
	if (firstLine !== undefined && firstLine.length <= 120) {
		return firstLine;
	}
	return `Section ${sectionIndex}`;
}

function sectionIdFromPath(path: string, sectionIndex: number): string {
	const basename =
		path
			.split("/")
			.at(-1)
			?.replace(/\.[^.]+$/, "") ?? "";
	const normalized = basename
		.replace(/[^A-Za-z0-9_-]+/g, "-")
		.replace(/^-+|-+$/g, "");
	return normalized.length > 0 ? normalized : `section-${sectionIndex}`;
}

function isSpecificSectionTitle(title: string): boolean {
	return (
		title.length > 0 &&
		title !== " " &&
		!/^the project gutenberg ebook of /i.test(title)
	);
}
