// A book's chapters: read from its own table of contents (EPUB 3 nav or
// EPUB 2 NCX), mapped onto the translation units, so a translation can be
// limited to chosen chapters and readers can show a table of contents.

import type { Element } from "@xmldom/xmldom";
import { DOMParser, MIME_TYPE } from "@xmldom/xmldom";
import JSZip from "jszip";
import type { TranslationUnit } from "./bilingual-epub.ts";
import type { EpubSpineDocument } from "./epub.ts";

export { bookChapters, epubTableOfContents, parseChapterSelection };
export type { Chapter, TocEntry };

type TocEntry = {
	label: string;
	/** Zip path of the document the entry points to. */
	path: string;
	/** The id after "#", if any. */
	fragment: string;
	/** 0 for top-level entries. */
	depth: number;
};

type Chapter = {
	/** 1-based, as shown to people and used by --chapters. */
	number: number;
	title: string;
	/** Range of translation units, end exclusive. */
	start: number;
	end: number;
	paragraphs: number;
	characters: number;
};

/** Reads the table of contents; empty when the book has none. */
async function epubTableOfContents(
	epubBytes: ArrayBuffer | Uint8Array,
): Promise<TocEntry[]> {
	const zip = await JSZip.loadAsync(epubBytes);
	const parser = new DOMParser({ onError: () => {} });
	const container = await zip.file("META-INF/container.xml")?.async("string");
	const opfPath =
		container?.match(/full-path="([^"]+)"/)?.[1] ??
		Object.keys(zip.files).find((name) => name.endsWith(".opf"));
	const opfText = opfPath ? await zip.file(opfPath)?.async("string") : null;
	if (!opfPath || !opfText) {
		return [];
	}
	const opf = parser.parseFromString(opfText, MIME_TYPE.XML_TEXT);
	const items = Array.from(opf.getElementsByTagName("item"));
	const navItem = items.find((item) =>
		(item.getAttribute("properties") ?? "").split(/\s+/).includes("nav"),
	);
	const tocId = opf.getElementsByTagName("spine")[0]?.getAttribute("toc");
	const ncxItem =
		items.find((item) => tocId && item.getAttribute("id") === tocId) ??
		items.find(
			(item) => item.getAttribute("media-type") === "application/x-dtbncx+xml",
		);
	const fromNav = navItem
		? await readNav(
				zip,
				parser,
				resolve(opfPath, navItem.getAttribute("href") ?? ""),
			)
		: [];
	if (fromNav.length > 0) {
		return fromNav;
	}
	return ncxItem
		? readNcx(zip, parser, resolve(opfPath, ncxItem.getAttribute("href") ?? ""))
		: [];
}

async function readNav(
	zip: JSZip,
	parser: DOMParser,
	navPath: string,
): Promise<TocEntry[]> {
	const text = await zip.file(navPath)?.async("string");
	if (!text) {
		return [];
	}
	const doc = parser.parseFromString(text, MIME_TYPE.XML_TEXT);
	const navs = Array.from(doc.getElementsByTagName("nav"));
	const toc =
		navs.find((nav) => (nav.getAttribute("epub:type") ?? "").includes("toc")) ??
		navs[0];
	if (!toc) {
		return [];
	}
	const entries: TocEntry[] = [];
	const walk = (list: Element, depth: number) => {
		for (let li = list.firstChild; li; li = li.nextSibling) {
			if (li.nodeType !== 1 || (li as Element).tagName.toLowerCase() !== "li") {
				continue;
			}
			const element = li as Element;
			const link = Array.from(element.childNodes).find(
				(child) =>
					child.nodeType === 1 &&
					(child as Element).tagName.toLowerCase() === "a",
			) as Element | undefined;
			if (link) {
				const [path, fragment] = splitHref(
					navPath,
					link.getAttribute("href") ?? "",
				);
				entries.push({
					label: cleanLabel(link.textContent ?? ""),
					path,
					fragment,
					depth,
				});
			}
			for (const child of Array.from(element.childNodes)) {
				if (
					child.nodeType === 1 &&
					/^[ou]l$/i.test((child as Element).tagName)
				) {
					walk(child as Element, depth + 1);
				}
			}
		}
	};
	const list = Array.from(toc.childNodes).find(
		(child) =>
			child.nodeType === 1 && /^[ou]l$/i.test((child as Element).tagName),
	) as Element | undefined;
	if (list) {
		walk(list, 0);
	}
	return entries.filter((entry) => entry.label);
}

async function readNcx(
	zip: JSZip,
	parser: DOMParser,
	ncxPath: string,
): Promise<TocEntry[]> {
	const text = await zip.file(ncxPath)?.async("string");
	if (!text) {
		return [];
	}
	const doc = parser.parseFromString(text, MIME_TYPE.XML_TEXT);
	const entries: TocEntry[] = [];
	const walk = (parent: Element, depth: number) => {
		for (let node = parent.firstChild; node; node = node.nextSibling) {
			if (node.nodeType !== 1 || (node as Element).tagName !== "navPoint") {
				continue;
			}
			const point = node as Element;
			const label = point.getElementsByTagName("text")[0]?.textContent ?? "";
			const src =
				point.getElementsByTagName("content")[0]?.getAttribute("src") ?? "";
			const [path, fragment] = splitHref(ncxPath, src);
			entries.push({ label: cleanLabel(label), path, fragment, depth });
			walk(point, depth + 1);
		}
	};
	const navMap = doc.getElementsByTagName("navMap")[0];
	if (navMap) {
		walk(navMap, 0);
	}
	return entries.filter((entry) => entry.label);
}

function cleanLabel(label: string): string {
	return label.replace(/\s+/g, " ").trim();
}

function splitHref(base: string, href: string): [string, string] {
	const [file = "", fragment = ""] = href.split("#");
	return [file ? resolve(base, decodeURIComponent(file)) : base, fragment];
}

/** Resolves `href` relative to the file at `base` (both zip paths). */
function resolve(base: string, href: string): string {
	const parts = base.split("/").slice(0, -1);
	for (const part of href.split("/")) {
		if (part === "..") {
			parts.pop();
		} else if (part && part !== ".") {
			parts.push(part);
		}
	}
	return parts.join("/");
}

/**
 * The book's chapters as ranges of translation units. Uses the table of
 * contents (top two levels) when it covers the book; otherwise one chapter
 * per spine document, split again at chapter headings.
 */
function bookChapters(
	spine: EpubSpineDocument[],
	units: TranslationUnit[],
	toc: TocEntry[],
): Chapter[] {
	const starts: Array<{ title: string; start: number }> = [];
	const documentStart = new Map<number, number>();
	for (const [index, unit] of units.entries()) {
		if (!documentStart.has(unit.documentIndex)) {
			documentStart.set(unit.documentIndex, index);
		}
	}
	const spineIndex = new Map(spine.map((doc, index) => [doc.path, index]));
	const entries = toc.filter((entry) => entry.depth <= 1);
	let previous = -1;
	for (const entry of entries) {
		const documentIndex = spineIndex.get(entry.path);
		const first =
			documentIndex == null ? undefined : documentStart.get(documentIndex);
		if (first == null) {
			continue;
		}
		// Several entries in one file (a packed EPUB): find the heading.
		let start = first;
		if (starts.some((chapter) => chapter.start >= first)) {
			const label = normalize(entry.label);
			const found = units.findIndex(
				(unit, index) =>
					index > previous &&
					unit.documentIndex === documentIndex &&
					label.length > 0 &&
					normalize(unit.text).startsWith(label.slice(0, 40)),
			);
			if (found < 0) {
				continue;
			}
			start = found;
		}
		if (start <= previous) {
			continue;
		}
		starts.push({ title: entry.label, start });
		previous = start;
	}
	const covers =
		starts.length >= 2 || (starts.length === 1 && units.length < 200);
	const chosen = covers ? starts : fallbackStarts(spine, units, documentStart);
	if (chosen.length === 0 || (chosen[0]?.start ?? 0) > 0) {
		chosen.unshift({ title: "Beginning", start: 0 });
	}
	return chosen.map((chapter, index) => {
		const end = chosen[index + 1]?.start ?? units.length;
		const slice = units.slice(chapter.start, end);
		return {
			number: index + 1,
			title: chapter.title,
			start: chapter.start,
			end,
			paragraphs: slice.length,
			characters: slice.reduce((sum, unit) => sum + unit.text.length, 0),
		};
	});
}

const CHAPTER_LINE =
	/^(?:chapter|chapitre|cap[ií]tulo|kapitel|capitolo|hoofdstuk|part|partie|parte|book|livre|libro)\b.{0,80}$|^[IVXLCDM]{1,7}\.?$|^\d{1,3}\.?$/iu;

function fallbackStarts(
	spine: EpubSpineDocument[],
	units: TranslationUnit[],
	documentStart: Map<number, number>,
): Array<{ title: string; start: number }> {
	const starts: Array<{ title: string; start: number }> = [];
	for (const [documentIndex, start] of documentStart) {
		starts.push({ title: spine[documentIndex]?.title ?? "", start });
	}
	for (const [index, unit] of units.entries()) {
		const line = unit.text.split("\n")[0]?.trim() ?? "";
		if (
			line.length <= 90 &&
			CHAPTER_LINE.test(line) &&
			!starts.some((s) => s.start === index)
		) {
			starts.push({ title: line, start: index });
		}
	}
	starts.sort((a, b) => a.start - b.start);
	// A heading right after a document start names that chapter.
	const merged: Array<{ title: string; start: number }> = [];
	for (const start of starts) {
		const last = merged.at(-1);
		if (last && start.start - last.start <= 1) {
			last.title = CHAPTER_LINE.test(start.title) ? start.title : last.title;
			continue;
		}
		merged.push({ ...start });
	}
	return merged.map((start) => ({
		...start,
		title:
			start.title ||
			(units[start.start]?.text.split("\n")[0]?.slice(0, 60) ?? ""),
	}));
}

function normalize(text: string): string {
	return text
		.normalize("NFKC")
		.toLowerCase()
		.replace(/[\s\p{P}]+/gu, " ")
		.trim();
}

/** "1-3,7" → [1,2,3,7]; checks against the number of chapters. */
function parseChapterSelection(text: string, count: number): number[] {
	const chosen = new Set<number>();
	for (const part of text
		.split(",")
		.map((piece) => piece.trim())
		.filter(Boolean)) {
		const match = /^(\d+)(?:\s*-\s*(\d+))?$/.exec(part);
		if (!match) {
			throw new Error(
				`--chapters: "${part}" is not a chapter number or range like 1-3`,
			);
		}
		const from = Number(match[1]);
		const to = Number(match[2] ?? match[1]);
		if (from < 1 || to > count || from > to) {
			throw new Error(`--chapters: ${part} is outside 1-${count}`);
		}
		for (let n = from; n <= to; n++) {
			chosen.add(n);
		}
	}
	return [...chosen].sort((a, b) => a - b);
}
