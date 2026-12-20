// The structure of the EPUBs we write, checked without EPUBCheck (which
// needs Java): a valid EPUB 3 package, every file listed and present, ids
// unique, the notes reached and linking back, inline translations only
// where the markup allows them. EPUB 2 books come out as EPUB 3.

import { strict as assert } from "node:assert";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { fixturePath } from "@bitextual/test/util.ts";
import {
	DOMParser,
	MIME_TYPE,
	type Document as XmlDocument,
	type Element as XmlElement,
} from "@xmldom/xmldom";
import JSZip from "jszip";
import { createTranslatedEpub, translationUnits } from "./bilingual-epub.ts";
import { readBookForTranslation } from "./book.ts";
import { footnotesToInline, inlineToFootnotes } from "./convert.ts";

const PHRASING = new Set([
	"p",
	"h1",
	"h2",
	"h3",
	"h4",
	"h5",
	"h6",
	"span",
	"a",
]);

/** Problems found in an EPUB we wrote; none, if it is well made. */
async function problems(epub: Uint8Array): Promise<string[]> {
	const found: string[] = [];
	const zip = await JSZip.loadAsync(epub);
	const names = Object.keys(zip.files).filter((name) => !zip.files[name]?.dir);
	if (names[0] !== "mimetype") {
		found.push("mimetype is not the first entry");
	}
	const container =
		(await zip.file("META-INF/container.xml")?.async("text")) ?? "";
	const opfPath = container.match(/full-path="([^"]+)"/u)?.[1] ?? "";
	const opfDir = opfPath.split("/").slice(0, -1).join("/");
	const inZip = (href: string, from = opfPath) => {
		const dir = from.split("/").slice(0, -1);
		for (const part of decodeURIComponent(href.split("#")[0] ?? "").split(
			"/",
		)) {
			if (part === "..") {
				dir.pop();
			} else if (part && part !== ".") {
				dir.push(part);
			}
		}
		return dir.join("/");
	};
	const opf = parse(
		(await zip.file(opfPath)?.async("text")) ?? "",
		"package",
		found,
	);
	const version = opf.documentElement?.getAttribute("version") ?? "";
	if (!version.startsWith("3")) {
		found.push(`package version ${version}`);
	}
	const modified = Array.from(opf.getElementsByTagName("meta")).filter(
		(meta) => meta.getAttribute("property") === "dcterms:modified",
	);
	if (
		modified.length !== 1 ||
		!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/u.test(modified[0]?.textContent ?? "")
	) {
		found.push("not one well-formed dcterms:modified");
	}
	for (const element of Array.from(opf.getElementsByTagName("*"))) {
		for (const attribute of Array.from(element.attributes)) {
			if (attribute.name.startsWith("opf:")) {
				found.push(`EPUB 2 attribute ${attribute.name} in the package`);
			}
		}
	}
	const items = Array.from(opf.getElementsByTagName("item"));
	const ids = new Set<string>();
	const listed = new Set<string>();
	const byId = new Map<string, XmlElement>();
	for (const item of items) {
		const id = item.getAttribute("id") ?? "";
		if (ids.has(id)) {
			found.push(`manifest id ${id} twice`);
		}
		ids.add(id);
		byId.set(id, item);
		const path = inZip(item.getAttribute("href") ?? "");
		if (listed.has(path)) {
			found.push(`${path} listed twice`);
		}
		listed.add(path);
		if (zip.file(path) == null) {
			found.push(`${path} listed but missing`);
		}
	}
	const navs = items.filter((item) =>
		(item.getAttribute("properties") ?? "").split(" ").includes("nav"),
	);
	if (navs.length !== 1) {
		found.push(`${navs.length} navigation documents`);
	}
	const spine = new Map(
		Array.from(opf.getElementsByTagName("itemref")).map((ref) => [
			inZip(
				byId.get(ref.getAttribute("idref") ?? "")?.getAttribute("href") ?? "",
			),
			ref.getAttribute("linear"),
		]),
	);
	for (const name of names) {
		if (/\.x?html?$/u.test(name) && !listed.has(name)) {
			found.push(`${name} not in the manifest`);
		}
		if (name.includes(".bitextual-notes.") && spine.get(name) !== "no") {
			found.push(`${name} not in the spine as linear="no"`);
		}
	}

	// the content documents
	const documents = new Map<string, XmlDocument>();
	for (const item of items) {
		if (item.getAttribute("media-type") !== "application/xhtml+xml") {
			continue;
		}
		const path = inZip(item.getAttribute("href") ?? "");
		const text = (await zip.file(path)?.async("text")) ?? "";
		const doctype = text.match(/<!DOCTYPE[^>]*>/iu)?.[0];
		if (doctype && doctype.toLowerCase() !== "<!doctype html>") {
			found.push(`${path}: doctype ${doctype}`);
		}
		const entity = text.match(/&(?!(amp|lt|gt|quot|apos);)[A-Za-z]\w*;/u);
		if (entity) {
			found.push(`${path}: undefined entity ${entity[0]}`);
		}
		if (/\sepub:type=/u.test(text) && !/xmlns:epub=/u.test(text)) {
			found.push(`${path}: epub:type without its namespace`);
		}
		const document = parse(text, path, found);
		documents.set(path, document);
		const seen = new Set<string>();
		for (const element of Array.from(document.getElementsByTagName("*"))) {
			const id = element.getAttribute("id");
			if (id) {
				if (seen.has(id)) {
					found.push(`${path}: id ${id} twice`);
				}
				seen.add(id);
			}
		}
	}
	const byIdIn = (path: string, id: string) =>
		Array.from(documents.get(path)?.getElementsByTagName("*") ?? []).find(
			(element) => element.getAttribute("id") === id,
		);
	for (const [path, document] of documents) {
		for (const element of Array.from(document.getElementsByTagName("*"))) {
			const classes = (element.getAttribute("class") ?? "").split(/\s+/u);
			if (classes.includes("bitextual-note-ref")) {
				const href = element.getAttribute("href") ?? "";
				const target = href.startsWith("#") ? path : inZip(href, path);
				const note = byIdIn(
					target,
					decodeURIComponent(href.split("#")[1] ?? ""),
				);
				if (note == null) {
					found.push(`${path}: note link ${href} leads nowhere`);
					continue;
				}
				if (
					note.tagName !== "aside" ||
					note.getAttribute("epub:type") !== "footnote" ||
					element.getAttribute("epub:type") !== "noteref"
				) {
					found.push(`${path}: note ${href} not marked as a footnote`);
				}
				const back = Array.from(note.getElementsByTagName("a")).find((a) =>
					(a.getAttribute("class") ?? "").includes("bitextual-backlink"),
				);
				const backHref = back?.getAttribute("href") ?? "";
				if (
					byIdIn(
						inZip(backHref, target),
						decodeURIComponent(backHref.split("#")[1] ?? ""),
					) !== element
				) {
					found.push(`${path}: note ${href} doesn't link back`);
				}
			}
			if (classes.includes("bitextual-inline-translation")) {
				const parent = element.parentNode as XmlElement | null;
				const parentTag = parent?.tagName?.toLowerCase() ?? "";
				const tag = element.tagName.toLowerCase();
				if (
					["table", "thead", "tbody", "tfoot", "tr"].includes(parentTag) ||
					(PHRASING.has(parentTag) && tag !== "span") ||
					(["ol", "ul"].includes(parentTag) && tag !== "li")
				) {
					found.push(`${path}: inline translation <${tag}> in <${parentTag}>`);
				}
			}
		}
	}
	const nav = navs[0];
	if (nav) {
		const path = inZip(nav.getAttribute("href") ?? "");
		const document = documents.get(path);
		const toc = Array.from(document?.getElementsByTagName("nav") ?? []).find(
			(element) => element.getAttribute("epub:type") === "toc",
		);
		const links = Array.from(toc?.getElementsByTagName("a") ?? []);
		if (links.length === 0) {
			found.push("the navigation document has no contents");
		}
		for (const link of links) {
			if (!listed.has(inZip(link.getAttribute("href") ?? "", path))) {
				found.push(`contents link ${link.getAttribute("href")} leads nowhere`);
			}
			if (!(link.textContent ?? "").trim()) {
				found.push("a contents entry with no text");
			}
		}
	}
	void opfDir;
	return found;
}

function parse(text: string, name: string, found: string[]): XmlDocument {
	return new DOMParser({
		onError: (level, message) => {
			if (level !== "warning") {
				found.push(`${name}: ${message.split("\n")[0]}`);
			}
		},
	}).parseFromString(text, MIME_TYPE.XML_APPLICATION);
}

async function translated(path: string, layout: "footnotes" | "inline") {
	const book = await readBookForTranslation(await readFile(path));
	return createTranslatedEpub(
		book.bytes.slice(0),
		book.spine,
		book.units,
		book.units.map((_, i) => (i % 2 ? `EN ${i} <&> "q"\nline two` : "")),
		"en",
		layout,
		{ machineTranslation: true },
	);
}

test("an EPUB 3 book, with notes and inline", async () => {
	for (const layout of ["footnotes", "inline"] as const) {
		const epub = await translated(fixturePath("bovary.french.epub"), layout);
		assert.deepEqual(await problems(epub), [], layout);
		assert.deepEqual(
			await problems(
				layout === "footnotes"
					? await footnotesToInline(epub)
					: await inlineToFootnotes(epub),
			),
			[],
			`${layout}, converted`,
		);
	}
});

test("an EPUB 2 book comes out as EPUB 3, its NCX kept", async () => {
	const source = await readFile(fixturePath("bovary.english.epub"));
	const before = await JSZip.loadAsync(source);
	assert.equal(
		(await problems(new Uint8Array(source))).includes("package version 2.0"),
		true,
	);
	for (const layout of ["footnotes", "inline"] as const) {
		const epub = await translated(fixturePath("bovary.english.epub"), layout);
		assert.deepEqual(await problems(epub), [], layout);
		const zip = await JSZip.loadAsync(epub);
		const opfName = Object.keys(zip.files).find((name) =>
			name.endsWith(".opf"),
		) as string;
		const opf = (await zip.file(opfName)?.async("text")) ?? "";
		assert.match(opf, /<spine[^>]* toc="/u);
		assert.match(opf, /properties="nav"/u);
		const ncx = Object.keys(before.files).find((name) => name.endsWith(".ncx"));
		assert.ok(ncx && zip.file(ncx), "NCX kept");
	}
});

test("inline translations in tables, verse and an EPUB 2 book's entities", async () => {
	const body = [
		"<p>Plain&nbsp;paragraph &mdash; one.</p>",
		"<table><tr><td>A table cell.</td><td>Another cell.</td></tr></table>",
		"<p><span>Verse line one.</span><br/><span>Verse line two.</span></p>",
		"<ul><li>A list item.</li></ul>",
		"<dl><dt>A term.</dt><dd>Its definition.</dd></dl>",
	].join("");
	const html = `<?xml version="1.0" encoding="utf-8"?>\n<!DOCTYPE html PUBLIC "-//W3C//DTD XHTML 1.1//EN" "http://www.w3.org/TR/xhtml11/DTD/xhtml11.dtd">\n<html xmlns="http://www.w3.org/1999/xhtml"><head><title></title></head><body>${body}</body></html>`;
	const zip = new JSZip();
	zip.file("mimetype", "application/epub+zip");
	zip.file(
		"META-INF/container.xml",
		`<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`,
	);
	zip.file(
		"OEBPS/content.opf",
		`<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="2.0" unique-identifier="uid"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:opf="http://www.idpf.org/2007/opf"><dc:title>A Book</dc:title><dc:creator opf:role="aut" opf:file-as="Author, An">An Author</dc:creator><dc:identifier id="uid" opf:scheme="uuid">x-1</dc:identifier><dc:language>fr</dc:language><dc:date opf:event="publication">2001</dc:date><dc:date opf:event="modification">2002</dc:date></metadata><manifest><item id="c" href="Text/chapter.xhtml" media-type="application/xhtml+xml"/><item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/></manifest><spine toc="ncx"><itemref idref="c"/></spine></package>`,
	);
	zip.file(
		"OEBPS/toc.ncx",
		`<?xml version="1.0"?><ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1"><head/><docTitle><text>A Book</text></docTitle><navMap><navPoint id="n1" playOrder="1"><navLabel><text>Chapter &amp; verse</text></navLabel><content src="Text/chapter.xhtml"/></navPoint></navMap></ncx>`,
	);
	zip.file("OEBPS/Text/chapter.xhtml", html);
	const bytes = await zip.generateAsync({ type: "uint8array" });
	const book = await readBookForTranslation(bytes);
	const units = translationUnits(book.spine);
	assert.equal(units.length, 8);
	const make = (layout: "footnotes" | "inline") =>
		createTranslatedEpub(
			book.bytes.slice(0),
			book.spine,
			book.units,
			book.units.map((_, i) => `T${i}`),
			"en",
			layout,
		);
	const inline = await make("inline");
	assert.deepEqual(await problems(inline), []);
	const chapter =
		(await (
			await JSZip.loadAsync(inline)
		)
			.file("OEBPS/Text/chapter.xhtml")
			?.async("text")) ?? "";
	// in the cell, at its end; beside a line of verse, a <span>
	assert.match(
		chapter,
		/<td>A table cell\.<span class="bitextual-inline-translation bitextual-inline-in"/u,
	);
	assert.match(
		chapter,
		/Verse line one\.<\/span><span class="bitextual-inline-translation"/u,
	);
	assert.match(chapter, /Plain\u00a0paragraph|Plain&#160;paragraph/u);
	assert.match(chapter, /<title>A Book<\/title>/u);
	const opf =
		(await (
			await JSZip.loadAsync(inline)
		)
			.file("OEBPS/content.opf")
			?.async("text")) ?? "";
	assert.match(opf, /property="role" scheme="marc:relators">aut</u);
	assert.match(opf, /property="file-as">Author, An</u);
	assert.equal((opf.match(/<dc:date/gu) ?? []).length, 1);
	const nav =
		(await (
			await JSZip.loadAsync(inline)
		)
			.file("OEBPS/bitextual-nav.xhtml")
			?.async("text")) ?? "";
	assert.match(nav, /<a href="Text\/chapter\.xhtml">Chapter &amp; verse<\/a>/u);

	// each way round, every translation kept, in the right place
	const footnotes = await inlineToFootnotes(inline);
	assert.deepEqual(await problems(footnotes), []);
	const back = await footnotesToInline(footnotes);
	assert.deepEqual(await problems(back), []);
	const text = async (epub: Uint8Array) =>
		(await (
			await JSZip.loadAsync(epub)
		)
			.file("OEBPS/Text/chapter.xhtml")
			?.async("text")) ?? "";
	assert.equal(
		(await text(back)).match(/class="bitextual-inline-translation/gu)?.length,
		8,
	);
	assert.match(
		await text(back),
		/<td>A table cell\.\s?<span class="bitextual-inline-translation bitextual-inline-in"/u,
	);
	const notes = await make("footnotes");
	assert.deepEqual(await problems(notes), []);
});

test("a book given more notes later: no id used twice", async () => {
	const book = await readBookForTranslation(
		await readFile(fixturePath("bovary.french.epub")),
	);
	const first = book.units.find((unit) => unit.text)?.documentIndex;
	const once = await createTranslatedEpub(
		book.bytes.slice(0),
		book.spine,
		book.units,
		book.units.map((unit) => (unit.documentIndex === first ? "EN" : "")),
		"en",
		"footnotes",
	);
	const again = await readBookForTranslation(once);
	const twice = await createTranslatedEpub(
		again.bytes.slice(0),
		again.spine,
		again.units,
		again.units.map((unit) => (unit.covered ? "" : "MT")),
		"en",
		"footnotes",
		{ machineTranslation: true },
	);
	assert.deepEqual(await problems(twice), []);
});
