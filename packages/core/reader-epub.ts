// A web reader's own content made into an EPUB again: the reader keeps every
// paragraph with its translation, the chapters, the pictures (as data:
// addresses) and the title, author and languages, so a reader page is
// enough to make the footnote EPUB (and from it every other layout). Also:
// a reader's chapters, and a reader with only some of them.
//
// The reader's own script makes the same files on the page, offline (see
// reader-extras.ts); this is the bundle's and the website's way.

import {
	DOMParser,
	MIME_TYPE,
	XMLSerializer,
	type Element as XmlElement,
	type Node as XmlNode,
} from "@xmldom/xmldom";
import JSZip from "jszip";
import { FOOTNOTE_CSS, shortCode } from "./convert.ts";

export { readerChapters, readerToEpub, readerWithChapters };
export type { ReaderChapter };

type ReaderChapter = { number: number; title: string; paragraphs: number };

const XHTML_NS = "http://www.w3.org/1999/xhtml";
const KEEP_ATTRIBUTES = new Set([
	"lang",
	"dir",
	"title",
	"alt",
	"src",
	"href",
	"colspan",
	"rowspan",
	"start",
	"type",
	"width",
	"height",
]);
const IMAGE_EXTENSIONS: Record<string, string> = {
	"image/png": "png",
	"image/jpeg": "jpg",
	"image/gif": "gif",
	"image/webp": "webp",
	"image/svg+xml": "svg",
	"image/avif": "avif",
};

function parse(html: string) {
	return new DOMParser({ onError: () => {} }).parseFromString(
		html,
		MIME_TYPE.HTML,
	);
}

function classes(element: XmlElement): string[] {
	return (element.getAttribute("class") ?? "").split(/\s+/u).filter(Boolean);
}

function children(element: XmlElement): XmlElement[] {
	return Array.from(element.childNodes).filter(
		(node) => node.nodeType === 1,
	) as XmlElement[];
}

function sectionsOf(document: ReturnType<typeof parse>): XmlElement[] {
	return Array.from(document.getElementsByTagName("section")).filter(
		(section) => classes(section).includes("chapter"),
	);
}

/** A section's paragraphs, pictures and other blocks, in order. */
function itemsOf(section: XmlElement): XmlElement[] {
	return children(section).flatMap((child) =>
		classes(child).includes("blk") ? children(child) : [child],
	);
}

/** The reader's chapters (its sections), numbered as its contents lists them. */
function readerChapters(html: string): ReaderChapter[] {
	return sectionsOf(parse(html)).map((section, index) => ({
		number: index + 1,
		title: section.getAttribute("data-title") ?? `Part ${index + 1}`,
		paragraphs: itemsOf(section).filter(
			(item) =>
				classes(item).includes("pair") || classes(item).includes("solo"),
		).length,
	}));
}

/** The reader with only the chosen chapters (1-based), its contents to match. */
function readerWithChapters(html: string, numbers: readonly number[]): string {
	const chosen = new Set(numbers);
	let n = 0;
	let out = html.replace(
		/<section class="chapter" id="c(\d+)"[\s\S]*?<\/section>\n?/gu,
		(found) => {
			n += 1;
			return chosen.has(n) ? found : "";
		},
	);
	out = out.replace(
		/<li class="d\d"><a href="#c(\d+)">[\s\S]*?<\/a><\/li>/gu,
		(found, number: string) => (chosen.has(Number(number)) ? found : ""),
	);
	return out;
}

type Block =
	| {
			kind: "pair";
			tag: string;
			source: string;
			target: string;
			machine: boolean;
			list?: { ordered: boolean; start: string; type: string };
	  }
	| { kind: "text"; tag: string; html: string }
	| { kind: "image"; src: string; alt: string; caption: string }
	| { kind: "table"; html: string }
	| { kind: "rule" };

/**
 * The reader's book as an EPUB: a footnote EPUB (each paragraph followed
 * by a ↔ link to its translation, in a notes file per chapter) for a
 * bilingual reader, the plain book for one without translations. Only the
 * chosen chapters (1-based, see readerChapters) when given.
 */
async function readerToEpub(
	html: string,
	options: { chapters?: readonly number[] } = {},
): Promise<Uint8Array> {
	const document = parse(html);
	const root = document.documentElement;
	const attr = (name: string) => root?.getAttribute(name) ?? "";
	const sourceLang = attr("data-source-code") || attr("lang") || "und";
	const targetLang = shortCode(attr("data-target-code"));
	const title =
		(document.getElementsByTagName("title")[0]?.textContent ?? "").trim() ||
		"Book";
	const author =
		Array.from(document.getElementsByTagName("p"))
			.find((p) => classes(p).includes("author"))
			?.textContent?.trim() ?? "";
	const note = Array.from(document.getElementsByTagName("p")).find((p) =>
		classes(p).includes("mt-note"),
	);
	const allMachine =
		note != null &&
		Array.from(note.getElementsByTagName("span")).every(
			(span) => !classes(span).includes("mt-tag"),
		);
	const images: Array<{ path: string; type: string; bytes: Uint8Array }> = [];
	const seenImages = new Map<string, string>();
	const imagePath = (src: string): string | undefined => {
		const known = seenImages.get(src);
		if (known) {
			return known;
		}
		const match = src.match(/^data:([^;,]+)(;base64)?,(.*)$/su);
		const type = match?.[1]?.toLowerCase() ?? "";
		const extension = IMAGE_EXTENSIONS[type];
		if (!match || !extension) {
			return undefined;
		}
		const data = match[3] ?? "";
		const bytes = match[2]
			? Uint8Array.from(atob(data), (c) => c.charCodeAt(0))
			: new TextEncoder().encode(decodeURIComponent(data));
		const path = `images/i${images.length + 1}.${extension}`;
		images.push({ path, type, bytes });
		seenImages.set(src, path);
		return path;
	};
	const chosen = options.chapters ? new Set(options.chapters) : undefined;
	const sections = sectionsOf(document)
		.map((section, index) => ({ section, number: index + 1 }))
		.filter(({ number }) => !chosen || chosen.has(number))
		.map(({ section }) => ({
			title: section.getAttribute("data-title") ?? "",
			blocks: itemsOf(section).flatMap((item) =>
				blockOf(item, imagePath, allMachine),
			),
		}))
		.filter((section) => section.blocks.length > 0);
	if (sections.length === 0) {
		throw new Error("None of the chosen chapters is in this book.");
	}
	const bilingual = Boolean(targetLang) && !root?.hasAttribute("data-plain");

	const zip = new JSZip();
	zip.file("mimetype", "application/epub+zip", { compression: "STORE" });
	zip.file(
		"META-INF/container.xml",
		'<?xml version="1.0" encoding="UTF-8"?>\n<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>',
	);
	const manifest: string[] = [];
	const spine: string[] = [];
	let noteNumber = 0;
	sections.forEach((section, index) => {
		const name = `c${index + 1}.xhtml`;
		const notesName = `c${index + 1}.bitextual-notes.xhtml`;
		const asides: string[] = [];
		const body = section.blocks
			.map((block) => {
				if (block.kind === "rule") {
					return "<hr/>";
				}
				if (block.kind === "image") {
					return `<figure><img src="${escapeAttr(block.src)}" alt="${escapeAttr(block.alt)}"/>${block.caption ? `<figcaption>${block.caption}</figcaption>` : ""}</figure>`;
				}
				if (block.kind === "table") {
					return block.html;
				}
				if (block.kind === "text") {
					return `<${block.tag}>${block.html}</${block.tag}>`;
				}
				let reference = "";
				if (bilingual && block.target) {
					noteNumber += 1;
					const noteId = `bitextual-note-${noteNumber}`;
					const refId = `bitextual-ref-${noteNumber}`;
					reference = ` <a href="${notesName}#${noteId}" id="${refId}" epub:type="noteref" role="doc-noteref" class="bitextual-note-ref">↔</a>`;
					asides.push(
						`<aside id="${noteId}" epub:type="footnote" role="doc-footnote" class="bitextual-translation-note${block.machine ? " bitextual-machine-translation" : ""}"><p lang="${escapeAttr(targetLang)}" xml:lang="${escapeAttr(targetLang)}">${block.target}</p><a href="${name}#${refId}" class="bitextual-backlink">Back</a></aside>`,
					);
				}
				if (block.list) {
					const tag = block.list.ordered ? "ol" : "ul";
					const start =
						block.list.ordered && block.list.start
							? ` start="${escapeAttr(block.list.start)}"`
							: "";
					return `<${tag}${start}><li>${block.source}${reference}</li></${tag}>`;
				}
				return `<${block.tag}>${block.source}${reference}</${block.tag}>`;
			})
			.join("\n");
		zip.file(
			`OEBPS/${name}`,
			xhtml(section.title || title, sourceLang, body, asides.length > 0),
		);
		manifest.push(
			`<item id="c${index + 1}" href="${name}" media-type="application/xhtml+xml"/>`,
		);
		spine.push(`<itemref idref="c${index + 1}"/>`);
		if (asides.length > 0) {
			zip.file(
				`OEBPS/${notesName}`,
				`<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE html>\n<html xmlns="${XHTML_NS}" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>Translations</title><style>${FOOTNOTE_CSS}</style></head><body><section class="bitextual-footnotes" epub:type="footnotes">${asides.join("")}</section></body></html>`,
			);
			manifest.push(
				`<item id="n${index + 1}" href="${notesName}" media-type="application/xhtml+xml"/>`,
			);
			spine.push(`<itemref idref="n${index + 1}" linear="no"/>`);
		}
	});
	images.forEach((image, index) => {
		zip.file(`OEBPS/${image.path}`, image.bytes);
		const first = sections[0]?.blocks[0];
		const cover =
			index === 0 && first?.kind === "image" && first.src === image.path;
		manifest.push(
			`<item id="img${index + 1}" href="${image.path}" media-type="${image.type}"${cover ? ' properties="cover-image"' : ""}/>`,
		);
	});
	const toc = sections
		.map(
			(section, index) =>
				`<li><a href="c${index + 1}.xhtml">${escapeHtml(section.title || `Part ${index + 1}`)}</a></li>`,
		)
		.join("");
	zip.file(
		"OEBPS/nav.xhtml",
		`<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE html>\n<html xmlns="${XHTML_NS}" xmlns:epub="http://www.idpf.org/2007/ops" lang="${escapeAttr(sourceLang)}" xml:lang="${escapeAttr(sourceLang)}"><head><title>${escapeHtml(title)}</title></head><body><nav epub:type="toc" id="toc"><h1>Contents</h1><ol>${toc}</ol></nav></body></html>`,
	);
	const identifier = `urn:uuid:${uuid()}`;
	zip.file(
		"OEBPS/toc.ncx",
		`<?xml version="1.0" encoding="UTF-8"?>\n<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1"><head><meta name="dtb:uid" content="${identifier}"/></head><docTitle><text>${escapeHtml(title)}</text></docTitle><navMap>${sections
			.map(
				(section, index) =>
					`<navPoint id="np${index + 1}" playOrder="${index + 1}"><navLabel><text>${escapeHtml(section.title || `Part ${index + 1}`)}</text></navLabel><content src="c${index + 1}.xhtml"/></navPoint>`,
			)
			.join("")}</navMap></ncx>`,
	);
	const translationTitle = attrOf(root, "data-target-title");
	zip.file(
		"OEBPS/content.opf",
		`<?xml version="1.0" encoding="UTF-8"?>\n<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="uid" xml:lang="${escapeAttr(sourceLang)}"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="uid">${identifier}</dc:identifier><dc:title>${escapeHtml(title)}</dc:title>${author ? `<dc:creator>${escapeHtml(author)}</dc:creator>` : ""}<dc:language>${escapeHtml(sourceLang)}</dc:language><meta property="dcterms:modified">${new Date().toISOString().replace(/\.\d+Z$/u, "Z")}</meta>${translationTitle ? `<meta name="bitextual:translation-title" content="${escapeAttr(translationTitle)}"/>` : ""}</metadata><manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/><item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>${manifest.join("")}</manifest><spine toc="ncx">${spine.join("")}</spine></package>`,
	);
	return zip.generateAsync({
		type: "uint8array",
		compression: "DEFLATE",
		mimeType: "application/epub+zip",
	});
}

function attrOf(element: XmlElement | null | undefined, name: string): string {
	return element?.getAttribute(name) ?? "";
}

function blockOf(
	item: XmlElement,
	imagePath: (src: string) => string | undefined,
	allMachine: boolean,
): Block[] {
	const cls = classes(item);
	const tag = item.tagName.toLowerCase();
	if (cls.includes("pair")) {
		const parts = children(item);
		const source = parts.find((p) => classes(p).includes("src"));
		const target = parts.find(
			(p) => classes(p).includes("tgt") && !classes(p).includes("none"),
		);
		if (!source) {
			return [];
		}
		const listOf = (box: XmlElement | undefined) => {
			const first = box ? children(box)[0] : undefined;
			return first &&
				classes(first).includes("lst") &&
				children(box as XmlElement).length === 1
				? first
				: undefined;
		};
		const sourceList = listOf(source);
		const targetList = listOf(target);
		const inner = (
			box: XmlElement | undefined,
			list: XmlElement | undefined,
		) =>
			!box
				? ""
				: list
					? cleanInner(children(list)[0] ?? list, imagePath)
					: cleanInner(box, imagePath);
		const heading = cls.find((c) => /^h[1-6]$/u.test(c));
		return [
			{
				kind: "pair",
				tag: heading ?? "p",
				source: inner(source, sourceList),
				target: inner(target, targetList),
				machine:
					allMachine || (target != null && classes(target).includes("mt")),
				...(sourceList
					? {
							list: {
								ordered: sourceList.tagName.toLowerCase() === "ol",
								start: sourceList.getAttribute("start") ?? "",
								type: sourceList.getAttribute("type") ?? "",
							},
						}
					: {}),
			},
		];
	}
	if (tag === "figure" && cls.includes("img")) {
		const img = item.getElementsByTagName("img")[0];
		const src = img ? imagePath(img.getAttribute("src") ?? "") : undefined;
		if (!img || !src) {
			return [];
		}
		const caption = item.getElementsByTagName("figcaption")[0];
		return [
			{
				kind: "image",
				src,
				alt: img.getAttribute("alt") ?? "",
				caption: caption ? cleanInner(caption, imagePath) : "",
			},
		];
	}
	if (tag === "hr") {
		return [{ kind: "rule" }];
	}
	if (cls.includes("tbl")) {
		const table = item.getElementsByTagName("table")[0];
		if (!table) {
			return [];
		}
		for (const extra of Array.from(table.getElementsByTagName("div")).filter(
			(div) => classes(div).includes("ctgt"),
		)) {
			extra.parentNode?.removeChild(extra);
		}
		return [
			{ kind: "table", html: `<table>${cleanInner(table, imagePath)}</table>` },
		];
	}
	if (cls.includes("solo") || cls.includes("fn")) {
		const html = cleanInner(item, imagePath);
		if (!html.trim()) {
			return [];
		}
		return [{ kind: "text", tag: /^h[1-6]$/u.test(tag) ? tag : "p", html }];
	}
	return [];
}

/**
 * An element's content as EPUB markup: the reader's own parts (note
 * markers' way back, line numbers, search marks, in-book links) left out
 * or unwrapped, paragraph breaks marked as the EPUB marks them, pictures
 * as files, only plain attributes kept.
 */
function cleanInner(
	element: XmlElement,
	imagePath: (src: string) => string | undefined,
): string {
	const copy = element.cloneNode(true) as XmlElement;
	const walk = (node: XmlNode) => {
		let child = node.firstChild;
		while (child != null) {
			const next: XmlNode | null = child.nextSibling;
			if (child.nodeType === 8) {
				node.removeChild(child);
			} else if (child.nodeType === 1) {
				const el = child as XmlElement;
				const tag = el.tagName.toLowerCase();
				const cls = classes(el);
				if (
					cls.includes("fnback") ||
					cls.includes("lnum") ||
					tag === "script" ||
					tag === "style" ||
					tag === "button"
				) {
					node.removeChild(el);
				} else if (cls.includes("pb")) {
					const owner = el.ownerDocument as NonNullable<
						XmlElement["ownerDocument"]
					>;
					const span = owner.createElementNS(XHTML_NS, "span");
					span.setAttribute("class", "bitextual-paragraph-break");
					span.appendChild(owner.createElementNS(XHTML_NS, "br"));
					node.replaceChild(span, el);
				} else if (
					tag === "mark" ||
					(tag === "a" &&
						!/^(https?:|mailto:)/iu.test(el.getAttribute("href") ?? ""))
				) {
					walk(el);
					while (el.firstChild) {
						node.insertBefore(el.firstChild, el);
					}
					node.removeChild(el);
				} else if (tag === "img") {
					const src = imagePath(el.getAttribute("src") ?? "");
					if (!src) {
						node.removeChild(el);
					} else {
						for (const a of Array.from(el.attributes)) {
							if (!KEEP_ATTRIBUTES.has(a.name)) {
								el.removeAttribute(a.name);
							}
						}
						el.setAttribute("src", src);
						if (!el.hasAttribute("alt")) {
							el.setAttribute("alt", "");
						}
					}
				} else {
					for (const a of Array.from(el.attributes)) {
						if (!KEEP_ATTRIBUTES.has(a.name) && !a.name.startsWith("xmlns")) {
							el.removeAttribute(a.name);
						}
					}
					walk(el);
				}
			}
			child = next;
		}
	};
	walk(copy);
	const serializer = new XMLSerializer();
	return Array.from(copy.childNodes)
		.map((node) => serializer.serializeToString(node))
		.join("")
		.replace(/ xmlns="http:\/\/www\.w3\.org\/1999\/xhtml"/gu, "")
		.trim();
}

function xhtml(
	title: string,
	lang: string,
	body: string,
	notes: boolean,
): string {
	return `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE html>\n<html xmlns="${XHTML_NS}" xmlns:epub="http://www.idpf.org/2007/ops" lang="${escapeAttr(lang)}" xml:lang="${escapeAttr(lang)}"><head><title>${escapeHtml(title)}</title>${notes ? `<style>${FOOTNOTE_CSS}</style>` : ""}</head><body><section epub:type="chapter">\n${body}\n</section></body></html>`;
}

function escapeHtml(text: string): string {
	return text
		.replaceAll("&", "&amp;")
		.replaceAll("<", "&lt;")
		.replaceAll(">", "&gt;");
}

function escapeAttr(text: string): string {
	return escapeHtml(text).replaceAll('"', "&quot;");
}

function uuid(): string {
	return typeof crypto !== "undefined" && "randomUUID" in crypto
		? crypto.randomUUID()
		: "xxxxxxxx-xxxx-4xxx-8xxx-xxxxxxxxxxxx".replace(/x/gu, () =>
				Math.floor(Math.random() * 16).toString(16),
			);
}
