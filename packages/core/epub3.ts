// An EPUB 2 book made into an EPUB 3 one, so that the notes we add (<aside>,
// <section>, epub:type, role) are valid markup in it: the package says 3.0,
// its EPUB 2 metadata attributes become EPUB 3 ones, a navigation document
// is made from the NCX (which stays, for older readers), and the content
// documents get the HTML doctype, their named entities written out as
// characters. Nothing else in the book changes.

import {
	DOMParser,
	MIME_TYPE,
	XMLSerializer,
	type Document as XmlDocument,
	type Element as XmlElement,
} from "@xmldom/xmldom";
import type JSZip from "jszip";

export { numericEntities, upgradeToEpub3 };

const OPF_NS = "http://www.idpf.org/2007/opf";
const DC_NS = "http://purl.org/dc/elements/1.1/";
const NCX_NS = "http://www.daisy.org/z3986/2005/ncx/";
const XHTML_TYPE = "application/xhtml+xml";
const NAV_NAME = "bitextual-nav.xhtml";
// Font types EPUB 2 books use that EPUB 3 names otherwise.
const FONT_TYPES: Record<string, string> = {
	"application/x-font-ttf": "font/ttf",
	"application/x-font-truetype": "font/ttf",
	"application/x-font-otf": "font/otf",
	"application/x-font-opentype": "font/otf",
	"application/font-woff": "font/woff",
	"application/x-font-woff": "font/woff",
};

/** Upgrades the book in `zip` in place; an EPUB 3 book is left as it is. */
async function upgradeToEpub3(zip: JSZip, rootPath: string): Promise<void> {
	const opfText = await zip.file(rootPath)?.async("text");
	if (opfText == null) {
		return;
	}
	const parser = new DOMParser({ onError: () => {} });
	const opf = parser.parseFromString(opfText, MIME_TYPE.XML_APPLICATION);
	const pkg = opf.documentElement;
	if (pkg == null || !/^2(\.|$)/u.test(pkg.getAttribute("version") ?? "")) {
		return;
	}
	const metadata = byTag(opf, OPF_NS, "metadata")[0];
	const manifest = byTag(opf, OPF_NS, "manifest")[0];
	const spine = byTag(opf, OPF_NS, "spine")[0];
	if (metadata == null || manifest == null || spine == null) {
		return;
	}
	pkg.setAttribute("version", "3.0");
	upgradeMetadata(opf, metadata);

	const title =
		byTag(opf, DC_NS, "title")[0]?.textContent?.trim() || "Contents";
	const opfDir = rootPath.split("/").slice(0, -1).join("/");
	const inZip = (href: string) =>
		normalize(opfDir ? `${opfDir}/${decode(href)}` : decode(href));
	const items = Array.from(manifest.getElementsByTagNameNS(OPF_NS, "item"));
	let hasNav = false;
	for (const item of items) {
		const type = item.getAttribute("media-type") ?? "";
		const font = FONT_TYPES[type];
		if (font) {
			item.setAttribute("media-type", font);
		}
		const properties = new Set(
			(item.getAttribute("properties") ?? "").split(/\s+/u).filter(Boolean),
		);
		hasNav ||= properties.has("nav");
		if (type !== XHTML_TYPE) {
			continue;
		}
		const path = inZip(item.getAttribute("href") ?? "");
		const text = await zip.file(path)?.async("text");
		if (text == null) {
			continue;
		}
		// what EPUB 3 wants declared about a content document
		if (/<(\w+:)?svg[\s>]/u.test(text)) {
			properties.add("svg");
		}
		if (/<(\w+:)?math[\s>]/u.test(text)) {
			properties.add("mathml");
		}
		if (/<(\w+:)?script[\s>]/u.test(text)) {
			properties.add("scripted");
		}
		if (properties.size > 0) {
			item.setAttribute("properties", Array.from(properties).join(" "));
		}
		// (a document not in UTF-8, which EPUB 3 doesn't allow either, is
		// left as it is rather than spoiled)
		const encoding = text.match(/^\s*<\?xml[^>]*encoding=["']([^"']+)/u)?.[1];
		if (
			!text.includes("\uFFFD") &&
			(encoding == null || /^utf-?8$/iu.test(encoding))
		) {
			zip.file(path, html5Document(text, title));
		}
	}

	if (!hasNav) {
		const tocId = spine.getAttribute("toc");
		const ncxItem = items.find(
			(item) =>
				(tocId && item.getAttribute("id") === tocId) ||
				item.getAttribute("media-type") === "application/x-dtbncx+xml",
		);
		const ncxPath = ncxItem ? inZip(ncxItem.getAttribute("href") ?? "") : "";
		const ncxText = ncxPath ? await zip.file(ncxPath)?.async("text") : null;
		const navPath = opfDir ? `${opfDir}/${NAV_NAME}` : NAV_NAME;
		let entries = ncxText
			? ncxEntries(parser, ncxText, (src) =>
					relative(navPath, normalize(join(ncxPath, src))),
				)
			: [];
		if (entries.length === 0) {
			// no NCX to go by: each document in reading order
			const byId = new Map(
				items.map((item) => [item.getAttribute("id") ?? "", item]),
			);
			entries = Array.from(spine.getElementsByTagNameNS(OPF_NS, "itemref"))
				.filter((ref) => ref.getAttribute("linear") !== "no")
				.map((ref) => byId.get(ref.getAttribute("idref") ?? ""))
				.filter((item) => item != null)
				.map((item, index) => ({
					label: `${index + 1}`,
					href: relative(navPath, inZip(item.getAttribute("href") ?? "")),
					children: [],
				}));
		}
		const language =
			byTag(opf, DC_NS, "language")[0]?.textContent?.trim() || "en";
		zip.file(navPath, navDocument(entries, language, title));
		const item = opf.createElementNS(OPF_NS, "item");
		item.setAttribute("id", uniqueId(opf, "bitextual-nav"));
		item.setAttribute("href", NAV_NAME);
		item.setAttribute("media-type", XHTML_TYPE);
		item.setAttribute("properties", "nav");
		manifest.appendChild(item);
	}

	const serialized = new XMLSerializer().serializeToString(opf);
	zip.file(
		rootPath,
		/^\s*<\?xml/u.test(serialized)
			? serialized
			: `<?xml version="1.0" encoding="UTF-8"?>\n${serialized}`,
	);
}

// EPUB 2's opf:role, opf:file-as, opf:scheme and opf:event attributes, and
// any others the EPUB 3 schema has no place for, go; a creator's role and
// sort name become refining <meta> elements. One dc:date stays, and the
// required modification date is added.
function upgradeMetadata(opf: XmlDocument, metadata: XmlElement) {
	let dated = false;
	const refines: XmlElement[] = [];
	for (const element of Array.from(metadata.childNodes)) {
		if (element.nodeType !== 1) {
			continue;
		}
		const el = element as XmlElement;
		if (el.namespaceURI === DC_NS) {
			if (el.localName === "date") {
				if (dated) {
					metadata.removeChild(el);
					continue;
				}
				dated = true;
			}
			const role = opfAttribute(el, "role");
			const fileAs = opfAttribute(el, "file-as");
			for (const attribute of Array.from(el.attributes)) {
				if (!["id", "xml:lang", "dir"].includes(attribute.name)) {
					el.removeAttributeNode(attribute);
				}
			}
			if (
				(role || fileAs) &&
				(el.localName === "creator" || el.localName === "contributor")
			) {
				if (!el.getAttribute("id")) {
					el.setAttribute("id", uniqueId(opf, `bt-${el.localName}`));
				}
				const id = el.getAttribute("id") ?? "";
				if (role) {
					refines.push(meta(opf, id, "role", role, "marc:relators"));
				}
				if (fileAs) {
					refines.push(meta(opf, id, "file-as", fileAs));
				}
			}
		} else if (
			el.localName === "meta" &&
			el.getAttribute("property") === "dcterms:modified"
		) {
			metadata.removeChild(el);
		}
	}
	for (const element of refines) {
		metadata.appendChild(element);
	}
	const modified = opf.createElementNS(OPF_NS, "meta");
	modified.setAttribute("property", "dcterms:modified");
	modified.appendChild(
		opf.createTextNode(new Date().toISOString().replace(/\.\d+Z$/u, "Z")),
	);
	metadata.appendChild(modified);
}

function opfAttribute(element: XmlElement, name: string): string {
	return (
		element.getAttributeNS(OPF_NS, name) ||
		element.getAttribute(`opf:${name}`) ||
		""
	).trim();
}

function meta(
	opf: XmlDocument,
	id: string,
	property: string,
	value: string,
	scheme?: string,
): XmlElement {
	const element = opf.createElementNS(OPF_NS, "meta");
	element.setAttribute("refines", `#${id}`);
	element.setAttribute("property", property);
	if (scheme) {
		element.setAttribute("scheme", scheme);
	}
	element.appendChild(opf.createTextNode(value));
	return element;
}

const KEPT_ENTITIES = new Set(["amp", "lt", "gt", "quot", "apos"]);

/**
 * A content document with the HTML doctype. Named entities an XHTML 1.1 DTD
 * defined (&nbsp;, &eacute;…) are undefined without it, so they are written
 * as numeric references. An empty title, which HTML doesn't allow, becomes
 * the book's.
 */
function html5Document(text: string, title: string): string {
	return numericEntities(
		text
			.replace(/<!DOCTYPE[^>[]*(\[[^\]]*\])?\s*>/iu, "<!DOCTYPE html>")
			// and a title, which XHTML 1.1 let be empty
			.replace(
				/<title(\s[^>]*)?(\/>|>\s*<\/title>)/iu,
				(_, attributes = "") =>
					`<title${attributes}>${escapeXml(title)}</title>`,
			)
			// HTML allows only this spelling of the old encoding declaration
			.replace(
				/<meta\s[^>]*http-equiv\s*=\s*["']content-type["'][^>]*>/giu,
				(tag) =>
					tag.replace(
						/content\s*=\s*(["'])[^"']*\1/iu,
						'content="text/html; charset=utf-8"',
					),
			),
	);
}

type NavEntry = { label: string; href: string; children: NavEntry[] };

function ncxEntries(
	parser: DOMParser,
	ncxText: string,
	href: (src: string) => string,
): NavEntry[] {
	const ncx = parser.parseFromString(ncxText, MIME_TYPE.XML_APPLICATION);
	const navMap = byTag(ncx, NCX_NS, "navMap")[0];
	const read = (parent: XmlElement): NavEntry[] =>
		Array.from(parent.childNodes)
			.filter(
				(node): node is XmlElement =>
					node.nodeType === 1 && (node as XmlElement).localName === "navPoint",
			)
			.flatMap((point) => {
				const children = read(point);
				const label = Array.from(point.childNodes).find(
					(node) =>
						node.nodeType === 1 &&
						(node as XmlElement).localName === "navLabel",
				);
				const content = Array.from(point.childNodes).find(
					(node) =>
						node.nodeType === 1 && (node as XmlElement).localName === "content",
				) as XmlElement | undefined;
				const src = content?.getAttribute("src");
				if (!src) {
					return children;
				}
				return [
					{
						label:
							(label?.textContent ?? "").replace(/\s+/gu, " ").trim() || "•",
						href: href(src),
						children,
					},
				];
			});
	return navMap ? read(navMap) : [];
}

function navDocument(
	entries: NavEntry[],
	language: string,
	title: string,
): string {
	const list = (items: NavEntry[]): string =>
		`<ol>${items
			.map(
				(entry) =>
					`<li><a href="${escapeXml(entry.href)}">${escapeXml(entry.label)}</a>${entry.children.length ? list(entry.children) : ""}</li>`,
			)
			.join("")}</ol>`;
	const lang = escapeXml(language);
	return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="${lang}" xml:lang="${lang}">
<head><title>${escapeXml(title)}</title></head>
<body><nav epub:type="toc" id="toc">${list(entries)}</nav></body>
</html>
`;
}

// ------------------------------------------------------------------ helpers

function byTag(
	document: XmlDocument,
	namespace: string,
	name: string,
): XmlElement[] {
	return Array.from(document.getElementsByTagNameNS(namespace, name));
}

function uniqueId(document: XmlDocument, base: string): string {
	let id = base;
	for (
		let n = 2;
		document.getElementById(id) != null || used(document, id);
		n++
	) {
		id = `${base}-${n}`;
	}
	return id;
}

// getElementById only knows attributes declared as ids
function used(document: XmlDocument, id: string): boolean {
	return Array.from(document.getElementsByTagName("*")).some(
		(element) => element.getAttribute("id") === id,
	);
}

function decode(href: string): string {
	try {
		return decodeURI(href.split("#")[0] ?? "");
	} catch {
		return href.split("#")[0] ?? "";
	}
}

/** `src`, relative to the file at `from`, as a path in the archive (still encoded, with its fragment). */
function join(from: string, src: string): string {
	const dir = from.split("/").slice(0, -1).join("/");
	return dir ? `${dir}/${src}` : src;
}

function normalize(path: string): string {
	const parts: string[] = [];
	for (const part of path.split("/")) {
		if (part === "..") {
			parts.pop();
		} else if (part !== "." && part !== "") {
			parts.push(part);
		}
	}
	return parts.join("/");
}

/** The path `to` (in the archive) as seen from the file at `from`. */
function relative(from: string, to: string): string {
	const fromDir = from.split("/").slice(0, -1);
	const toParts = to.split("/");
	while (
		fromDir.length > 0 &&
		toParts.length > 1 &&
		fromDir[0] === toParts[0]
	) {
		fromDir.shift();
		toParts.shift();
	}
	return [...fromDir.map(() => ".."), ...toParts].join("/");
}

function escapeXml(text: string): string {
	return text
		.replace(/&/gu, "&amp;")
		.replace(/</gu, "&lt;")
		.replace(/>/gu, "&gt;")
		.replace(/"/gu, "&quot;");
}

const decoder = new DOMParser({ onError: () => {} });
const entities = new Map<string, string>();

/**
 * A document's named entities other than XML's own (&nbsp;, &eacute;…,
 * which only an XHTML DTD defines) written as numeric references, which
 * need no DTD; an unknown one is left as it is.
 */
function numericEntities(text: string): string {
	return text.includes("&")
		? text.replace(/&([A-Za-z][A-Za-z0-9]*);/gu, numericEntity)
		: text;
}

function numericEntity(whole: string, name: string): string {
	if (KEPT_ENTITIES.has(name)) {
		return whole;
	}
	let value = entities.get(name);
	if (value == null) {
		const text =
			decoder.parseFromString(
				`<x xmlns="http://www.w3.org/1999/xhtml">&${name};</x>`,
				MIME_TYPE.XML_XHTML_APPLICATION,
			).documentElement?.textContent ?? "";
		value =
			text && text !== whole
				? Array.from(text)
						.map((char) => `&#${char.codePointAt(0)};`)
						.join("")
				: whole;
		entities.set(name, value);
	}
	return value;
}
