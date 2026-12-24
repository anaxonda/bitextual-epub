import {
	DOMParser,
	MIME_TYPE,
	XMLSerializer,
	type Document as XmlDocument,
	type Element as XmlElement,
	type Node as XmlNode,
} from "@xmldom/xmldom";
import JSZip from "jszip";
import type { AlignedParagraphPair, TranslationOnly } from "./align.ts";
import { partitionAlignedParagraphsBySections } from "./alignment-sections.ts";
import type { EpubSpineDocument } from "./epub.ts";
import { upgradeToEpub3 } from "./epub3.ts";

export {
	collectCandidateBlocks,
	createBilingualEpub,
	createTranslatedEpub,
	placeInlineTranslation,
	repairSourceEpub,
	TRANSLATION_ONLY_FILE,
	TRANSLATION_ONLY_REF,
	translationUnits,
	wrapLooseText,
};
export type {
	BilingualEpubMode,
	ParagraphBreaks,
	ChapterRepair,
	ChapterRepairResult,
	TranslationUnit,
};

type RenderableSection = {
	id: string;
	title: string;
	pairs: AlignedParagraphPair[];
	meta: {
		path: string;
		html: string;
	};
};

type SectionPart = {
	path: string;
	html: string;
	blockCount: number;
	partIndex: number;
	partCount: number;
};

type BilingualEpubMode = "footnotes" | "inline";

type ChapterRepair = {
	chapter: number;
	path: string;
	anchorId: string;
	sourceParagraph: string;
};

type ChapterRepairResult = {
	epub: Uint8Array;
	recovered: ChapterRepair[];
};

const XHTML_NS = "http://www.w3.org/1999/xhtml";
const EPUB_NS = "http://www.idpf.org/2007/ops";
const BLOCK_TAGS = new Set([
	"p",
	"li",
	"dd",
	"dt",
	"blockquote",
	"h1",
	"h2",
	"h3",
	"h4",
	"h5",
	"h6",
	"figcaption",
	"caption",
	"td",
	"th",
]);
// Containers that some books use as paragraphs (<div class="para">, often
// with the text inside a <span>): they count when they hold text and no
// paragraph inside.
const CONTAINER_TAGS = new Set([
	"div",
	"section",
	"article",
	"header",
	"footer",
	"main",
]);
const MAX_BLOCKS_PER_PART = 90;
const ENABLE_SPLITTING =
	typeof process !== "undefined" &&
	// biome-ignore lint/complexity/useLiteralKeys: tsconfig requires bracket access for index signatures
	process.env["BITEXTUAL_ENABLE_EPUB_SPLIT"] === "1";

async function createBilingualEpub(
	sourceEpubBytes: ArrayBuffer,
	_title: string,
	targetLang: string,
	alignedParagraphs: AlignedParagraphPair[],
	sourceSpineDocuments: EpubSpineDocument[],
	mode: BilingualEpubMode = "footnotes",
	options: {
		machineTranslation?: boolean;
		paragraphBreaks?: ParagraphBreaks;
		/** Parts only the translation has, to keep as ✻ footnotes. */
		translationOnly?: TranslationOnly[];
	} = {},
): Promise<Uint8Array> {
	const zip = await JSZip.loadAsync(sourceEpubBytes);
	const rootPath = await getRootPathFromZip(zip);
	const repairs = discoverChapterRepairs(
		sourceSpineDocuments,
		alignedParagraphs,
	);
	const repairedSpineDocuments = applyChapterRepairs(
		sourceSpineDocuments,
		repairs,
	);
	await updateChapterNavigation(zip, rootPath, repairs);
	const renderableSections = buildRenderableSections(
		repairedSpineDocuments,
		alignedParagraphs,
	);
	const extraParts: Array<{ originalPath: string; partPath: string }> = [];
	const noteDocuments: Array<{ sourcePath: string; notePath: string }> = [];

	const extras: Extras = {
		waiting: [...(options.translationOnly ?? [])],
		passed: 0,
		asides: [],
		path: "",
	};

	for (const section of renderableSections) {
		const parts = splitSection(section);
		const partPairs = partitionPairsByCounts(
			section.pairs,
			parts.map((part) => part.blockCount),
		);
		for (const [index, part] of parts.entries()) {
			let updatedSectionHtml = injectSectionFootnotes(
				section.id,
				part,
				partPairs[index] ?? [],
				targetLang,
				mode,
				options.machineTranslation === true,
				options.paragraphBreaks ?? "lines",
				extras,
			);
			if (mode === "footnotes") {
				const externalized = externalizeFootnotes(
					updatedSectionHtml,
					part.path,
				);
				if (externalized != null) {
					updatedSectionHtml = externalized.sourceHtml;
					zip.file(externalized.notePath, externalized.noteHtml);
					noteDocuments.push({
						sourcePath: part.path,
						notePath: externalized.notePath,
					});
				}
			}
			zip.file(part.path, updatedSectionHtml);
			if (index > 0) {
				extraParts.push({
					originalPath: section.meta.path,
					partPath: part.path,
				});
			}
		}
	}
	if (extras.asides.length > 0) {
		zip.file(extras.path, translationOnlyPage(extras.asides));
		noteDocuments.push({ sourcePath: extras.path, notePath: extras.path });
	}
	if (extraParts.length > 0) {
		await updatePackageForSplitParts(zip, rootPath, extraParts);
	}
	if (noteDocuments.length > 0) {
		await updatePackageForNoteDocuments(zip, rootPath, noteDocuments);
	}
	// the notes' markup is EPUB 3's
	await upgradeToEpub3(zip, rootPath);

	return zip.generateAsync({
		type: "uint8array",
		mimeType: "application/epub+zip",
		compression: "DEFLATE",
	});
}

type TranslationUnit = {
	/** The spine document the paragraph is in. */
	documentIndex: number;
	/** Its text as the writer matches it (whitespace collapsed). */
	matchText: string;
	/** Its text with line breaks kept (a poem's lines, a letter's address). */
	text: string;
	/** It already has a translation (a note, or an inline one after it). */
	covered: boolean;
	/** It is one of the book's own notes, or inside one. */
	footnote: boolean;
	/** An entry of a table of contents: a link, or inside a contents list. */
	contents: boolean;
	/** A heading (h1–h6). */
	heading: boolean;
	/** Not text to translate: a comment's author and arrows, a source line, or marked notranslate. */
	skip: boolean;
};

const NOTE_KINDS = /\b(foot|end|rear)notes?\b|\bdoc-(foot|end)notes?\b/i;

/** The book's own note: by class, epub:type or role (not one of ours). */
function isFootnoteElement(element: XmlElement): boolean {
	const kinds = [
		element.getAttribute("class") ?? "",
		element.getAttribute("epub:type") ?? "",
		element.getAttribute("role") ?? "",
	].join(" ");
	return NOTE_KINDS.test(kinds) && !kinds.includes("bitextual");
}

function insideFootnote(element: XmlElement): boolean {
	for (
		let node: XmlNode | null = element;
		node != null && node.nodeType === 1;
		node = node.parentNode
	) {
		if (isFootnoteElement(node as XmlElement)) {
			return true;
		}
	}
	return false;
}

const CONTENTS = /\b(toc|contents?|table-?of-?contents)\b/i;

/**
 * A table of contents entry: inside a link, a <nav> or an element marked as
 * a table of contents, or text that is all one link.
 */
function isContentsEntry(element: XmlElement): boolean {
	for (
		let node: XmlNode | null = element;
		node != null && node.nodeType === 1;
		node = node.parentNode
	) {
		const el = node as XmlElement;
		const tag = el.tagName.toLowerCase();
		if (tag === "a" || tag === "nav") {
			return true;
		}
		const marks = `${el.getAttribute("class") ?? ""} ${el.getAttribute("id") ?? ""} ${el.getAttribute("epub:type") ?? ""} ${el.getAttribute("role") ?? ""}`;
		if (CONTENTS.test(marks) || /doc-toc/.test(marks)) {
			return true;
		}
	}
	const text = (element.textContent ?? "").replace(/\s+/g, "");
	const links = Array.from(element.getElementsByTagName("a"))
		.map((link) => (link.textContent ?? "").replace(/\s+/g, ""))
		.join("");
	return text.length > 0 && links.length >= text.length * 0.8;
}

/** Already translated: it has a note link, is an inline translation, or one follows it. */
function hasTranslation(element: XmlElement): boolean {
	const classOf = (node: XmlElement) => node.getAttribute("class") ?? "";
	if (classOf(element).includes("bitextual-inline-translation")) {
		return true;
	}
	if (
		Array.from(element.getElementsByTagName("a")).some((a) =>
			classOf(a).includes("bitextual-note-ref"),
		)
	) {
		return true;
	}
	// a translation inside it: a table cell's
	for (let child = element.firstChild; child; child = child.nextSibling) {
		if (
			child.nodeType === 1 &&
			classOf(child as XmlElement).includes("bitextual-inline-translation")
		) {
			return true;
		}
	}
	let next = element.nextSibling;
	while (next != null && next.nodeType !== 1) {
		next = next.nextSibling;
	}
	return (
		next != null &&
		classOf(next as XmlElement).includes("bitextual-inline-translation")
	);
}

/**
 * The paragraphs of a book that can carry a translation note, in reading
 * order, read from the book's own elements: one unit per paragraph element,
 * whatever its layout (lines separated by <br/> stay one unit).
 */
function translationUnits(
	sourceSpineDocuments: EpubSpineDocument[],
): TranslationUnit[] {
	const units: TranslationUnit[] = [];
	for (const [documentIndex, spineDocument] of sourceSpineDocuments.entries()) {
		if (
			spineDocument.path.includes(".bitextual-notes.") ||
			TRANSLATION_ONLY_FILE.test(spineDocument.path)
		) {
			continue;
		}
		const document = new DOMParser().parseFromString(
			spineDocument.html,
			MIME_TYPE.XML_APPLICATION,
		);
		const body = firstElementByTag(document, "body");
		if (body == null) {
			continue;
		}
		for (const candidate of collectCandidateBlocks(body)) {
			units.push({
				documentIndex,
				matchText: candidate.text,
				text: textWithLineBreaks(candidate.element),
				covered: hasTranslation(candidate.element),
				footnote: insideFootnote(candidate.element),
				contents: isContentsEntry(candidate.element),
				heading: /^h[1-6]$/i.test(candidate.element.tagName),
				skip: isNotTranslated(candidate.element),
			});
		}
	}
	return units;
}

/** translate="no", its class twin notranslate, and saved pages' own furniture (dala's). */
const NOT_TRANSLATED =
	/(^|\s)(notranslate|comment-header|nav-bar|post-meta)(\s|$)/;

/** A <pre> of program code, not verse. */
function isCode(pre: XmlElement): boolean {
	const parent = pre.parentNode as XmlElement | null;
	return (
		["code", "kbd", "samp"].some(
			(tag) => pre.getElementsByTagName(tag).length > 0,
		) ||
		/\b(code|highlight\w*|codehilite|sourcecode|language-\w+)\b/i.test(
			`${pre.getAttribute("class") ?? ""} ${parent?.nodeType === 1 ? (parent.getAttribute("class") ?? "") : ""}`,
		)
	);
}

function isNotTranslated(element: XmlElement): boolean {
	for (
		let node: XmlNode | null = element;
		node != null && node.nodeType === 1;
		node = node.parentNode
	) {
		const el = node as XmlElement;
		if (
			el.getAttribute("translate") === "no" ||
			(el.tagName.toLowerCase() === "pre" && isCode(el)) ||
			NOT_TRANSLATED.test(el.getAttribute("class") ?? "")
		) {
			return true;
		}
	}
	return false;
}

/** The class of a run of loose text made into a passage of its own. */
const PASSAGE = "bitextual-passage";
const isPassage = (element: XmlElement) =>
	(element.getAttribute("class") ?? "").split(/\s+/u).includes(PASSAGE);

/**
 * Text written straight into a container beside paragraphs (a comment's
 * first lines, before its <p>s) is no element of its own, so nothing could
 * carry its translation: each run of it goes into a <span>. Documents
 * without any come back as they are.
 */
function wrapLooseText<T extends { html: string }>(spine: T[]): T[] {
	return spine.map((item) => {
		const document = new DOMParser().parseFromString(
			item.html,
			MIME_TYPE.XML_APPLICATION,
		);
		const body = firstElementByTag(document, "body");
		if (body == null) {
			return item;
		}
		let changed = false;
		for (const parent of [body, ...descendantElements(body)]) {
			const tag = parent.tagName.toLowerCase();
			if (
				!(tag === "body" || BLOCK_TAGS.has(tag) || CONTAINER_TAGS.has(tag)) ||
				!hasCandidateDescendant(parent) ||
				isNotTranslated(parent)
			) {
				continue;
			}
			for (const run of looseRuns(parent)) {
				const span = document.createElementNS(XHTML_NS, "span");
				span.setAttribute("class", PASSAGE);
				parent.insertBefore(span, run[0] as XmlNode);
				for (const node of run) {
					span.appendChild(node);
				}
				changed = true;
			}
		}
		return changed
			? { ...item, html: serializeDocument(document, item.html) }
			: item;
	});
}

const NEVER_LOOSE = new Set(
	"hr table ul ol dl pre figure img svg aside nav math".split(" "),
);

/** The runs of text and inline elements among an element's blocks. */
function looseRuns(parent: XmlElement): XmlNode[][] {
	const runs: XmlNode[][] = [[]];
	let breaks = 0;
	for (let child = parent.firstChild; child; child = child.nextSibling) {
		const element = child.nodeType === 1 ? (child as XmlElement) : undefined;
		const tag = element?.tagName.toLowerCase() ?? "";
		const blank = !element && !(child.nodeValue ?? "").trim();
		breaks = tag === "br" ? breaks + 1 : blank ? breaks : 0;
		if (
			breaks >= 2 ||
			(element != null &&
				(NEVER_LOOSE.has(tag) ||
					(element.getAttribute("class") ?? "").includes(
						"bitextual-inline-translation",
					) ||
					isCandidateElement(element) ||
					hasCandidateDescendant(element)))
		) {
			runs.push([]);
		} else if (
			(element != null && tag !== "br") ||
			child.nodeType === 3 ||
			child.nodeType === 4 ||
			tag === "br"
		) {
			runs.at(-1)?.push(child);
		}
	}
	const empty = (node: XmlNode | undefined) =>
		node != null &&
		(node.nodeType === 1
			? (node as XmlElement).tagName.toLowerCase() === "br"
			: !(node.nodeValue ?? "").trim());
	for (const run of runs) {
		while (empty(run[0])) {
			run.shift();
		}
		while (empty(run.at(-1))) {
			run.pop();
		}
	}
	return runs.filter((run) =>
		run.some((node) =>
			/\p{L}/u.test(
				node.nodeType === 1 ? (node.textContent ?? "") : (node.nodeValue ?? ""),
			),
		),
	);
}

function textWithLineBreaks(element: XmlElement): string {
	let text = "";
	const walk = (node: XmlNode): void => {
		for (
			let child = node.firstChild;
			child != null;
			child = child.nextSibling
		) {
			if (child.nodeType === 3 || child.nodeType === 4) {
				// a line break in the source text is only a space; <br> is a line
				text += (child.nodeValue ?? "").replace(/\s+/g, " ");
			} else if (child.nodeType === 1) {
				if ((child as XmlElement).tagName.toLowerCase() === "br") {
					text += "\n";
				} else {
					walk(child);
				}
			}
		}
	};
	walk(element);
	return text
		.split("\n")
		.map((line) => line.replace(/\s+/g, " ").trim())
		.filter((line) => line.length > 0)
		.join("\n");
}

/**
 * Writes the translations of `translationUnits(spine)` into the book as notes
 * (or inline). `translations[i]` belongs to `units[i]`; an empty one leaves
 * its paragraph alone.
 */
async function createTranslatedEpub(
	sourceEpubBytes: ArrayBuffer,
	sourceSpineDocuments: EpubSpineDocument[],
	units: TranslationUnit[],
	translations: string[],
	targetLang: string,
	mode: BilingualEpubMode = "footnotes",
	options: { machineTranslation?: boolean } = {},
): Promise<Uint8Array> {
	const zip = await JSZip.loadAsync(sourceEpubBytes);
	const rootPath = await getRootPathFromZip(zip);
	const noteDocuments: Array<{ sourcePath: string; notePath: string }> = [];
	for (const [documentIndex, spineDocument] of sourceSpineDocuments.entries()) {
		const pairs: AlignedParagraphPair[] = [];
		for (const [index, unit] of units.entries()) {
			const translation = translations[index] ?? "";
			if (unit.documentIndex === documentIndex && translation) {
				pairs.push([[unit.matchText], [translation]]);
			}
		}
		if (pairs.length === 0) {
			continue;
		}
		const part: SectionPart = {
			path: spineDocument.path,
			html: spineDocument.html,
			blockCount: pairs.length,
			partIndex: 1,
			partCount: 1,
		};
		// A book that already has notes here (filling the gaps a published
		// translation left) gets new note ids, and its notes file gains them.
		const notePath = spineDocument.path.replace(
			/(\.[^.]+)$/u,
			".bitextual-notes$1",
		);
		const existingNotes = await zip.file(notePath)?.async("string");
		let html = injectSectionFootnotes(
			existingNotes == null && !spineDocument.html.includes("bitextual-")
				? spineDocument.id
				: `${spineDocument.id}-mt`,
			part,
			pairs,
			targetLang,
			mode,
			options.machineTranslation === true,
		);
		if (mode === "footnotes") {
			const externalized = externalizeFootnotes(html, spineDocument.path);
			if (externalized != null) {
				html = externalized.sourceHtml;
				if (existingNotes == null) {
					zip.file(externalized.notePath, externalized.noteHtml);
					noteDocuments.push({
						sourcePath: spineDocument.path,
						notePath: externalized.notePath,
					});
				} else {
					zip.file(
						externalized.notePath,
						mergeNoteDocuments(existingNotes, externalized.noteHtml),
					);
				}
			}
		}
		zip.file(spineDocument.path, html);
	}
	if (noteDocuments.length > 0) {
		await updatePackageForNoteDocuments(zip, rootPath, noteDocuments);
	}
	// the notes' markup is EPUB 3's
	await upgradeToEpub3(zip, rootPath);
	return zip.generateAsync({
		type: "uint8array",
		mimeType: "application/epub+zip",
		compression: "DEFLATE",
	});
}

/** The first notes document with the second's notes added to it. */
function mergeNoteDocuments(existingHtml: string, addedHtml: string): string {
	const parser = new DOMParser();
	const existing = parser.parseFromString(
		existingHtml,
		MIME_TYPE.XML_APPLICATION,
	);
	const added = parser.parseFromString(addedHtml, MIME_TYPE.XML_APPLICATION);
	const sectionOf = (document: XmlDocument) =>
		Array.from(document.getElementsByTagName("section")).find((element) =>
			(element.getAttribute("class") ?? "").includes("bitextual-footnotes"),
		);
	const into = sectionOf(existing);
	const from = sectionOf(added);
	if (into == null || from == null) {
		return existingHtml;
	}
	for (const aside of Array.from(from.getElementsByTagName("aside"))) {
		into.appendChild(existing.importNode(aside, true));
	}
	return serializeDocument(existing, existingHtml);
}

async function repairSourceEpub(
	sourceEpubBytes: ArrayBuffer,
	alignedParagraphs: AlignedParagraphPair[],
	sourceSpineDocuments: EpubSpineDocument[],
): Promise<ChapterRepairResult> {
	const zip = await JSZip.loadAsync(sourceEpubBytes);
	const rootPath = await getRootPathFromZip(zip);
	const recovered = discoverChapterRepairs(
		sourceSpineDocuments,
		alignedParagraphs,
	);
	for (const section of applyChapterRepairs(sourceSpineDocuments, recovered)) {
		zip.file(section.path, section.html);
	}
	await updateChapterNavigation(zip, rootPath, recovered);
	return {
		epub: await zip.generateAsync({
			type: "uint8array",
			mimeType: "application/epub+zip",
			compression: "DEFLATE",
		}),
		recovered,
	};
}

function discoverChapterRepairs(
	sourceSpineDocuments: EpubSpineDocument[],
	alignedParagraphs: AlignedParagraphPair[],
): ChapterRepair[] {
	const existingChapters = new Set(
		sourceSpineDocuments.flatMap((section) =>
			section.text
				.split("\n")
				.map(chapterNumberFromHeading)
				.filter((chapter): chapter is number => chapter != null),
		),
	);
	if (existingChapters.size === 0) {
		return [];
	}
	const minChapter = Math.min(...existingChapters);
	const maxChapter = Math.max(...existingChapters);
	const recovered = new Map<number, ChapterRepair>();
	const pendingChapters: number[] = [];
	for (const [sourceParagraphs, targetParagraphs] of alignedParagraphs) {
		for (const targetParagraph of targetParagraphs) {
			const chapter = chapterNumberFromHeading(targetParagraph);
			if (
				chapter != null &&
				chapter >= minChapter &&
				chapter <= maxChapter &&
				!existingChapters.has(chapter) &&
				!recovered.has(chapter) &&
				!pendingChapters.includes(chapter)
			) {
				pendingChapters.push(chapter);
			}
		}
		const sourceParagraph = normalizeParagraphs(sourceParagraphs)[0];
		if (sourceParagraph == null || pendingChapters.length === 0) {
			continue;
		}
		const path = uniqueSourceParagraphPath(
			sourceSpineDocuments,
			sourceParagraph,
		);
		if (path == null) {
			pendingChapters.length = 0;
			continue;
		}
		for (const chapter of pendingChapters) {
			recovered.set(chapter, {
				chapter,
				path,
				anchorId: `bitextual-recovered-chapter-${chapter}`,
				sourceParagraph,
			});
		}
		pendingChapters.length = 0;
	}
	return [...recovered.values()].sort((a, b) => a.chapter - b.chapter);
}

function uniqueSourceParagraphPath(
	sections: EpubSpineDocument[],
	sourceParagraph: string,
): string | undefined {
	const target = comparableText(sourceParagraph);
	const paths = sections.flatMap((section) =>
		section.text
			.split("\n")
			.some((paragraph) => comparableText(paragraph) === target)
			? [section.path]
			: [],
	);
	return paths.length === 1 ? paths[0] : undefined;
}

function applyChapterRepairs(
	sections: EpubSpineDocument[],
	repairs: ChapterRepair[],
): EpubSpineDocument[] {
	const repairsByPath = new Map<string, ChapterRepair[]>();
	for (const repair of repairs) {
		repairsByPath.set(repair.path, [
			...(repairsByPath.get(repair.path) ?? []),
			repair,
		]);
	}
	return sections.map((section) => {
		const sectionRepairs = repairsByPath.get(section.path);
		if (sectionRepairs == null || sectionRepairs.length === 0) {
			return section;
		}
		return {
			...section,
			html: insertRecoveredChapterHeadings(section.html, sectionRepairs),
		};
	});
}

function insertRecoveredChapterHeadings(
	htmlText: string,
	repairs: ChapterRepair[],
): string {
	const parser = new DOMParser();
	const document = parser.parseFromString(htmlText, MIME_TYPE.XML_APPLICATION);
	const body = firstElementByTag(document, "body");
	if (body == null) {
		return htmlText;
	}
	for (const repair of repairs) {
		if (document.getElementById(repair.anchorId) != null) {
			continue;
		}
		const candidates = collectCandidateBlocks(body);
		const index = findCandidateIndex(candidates, 0, repair.sourceParagraph);
		const candidate = index == null ? undefined : candidates[index]?.element;
		const parent = candidate?.parentNode;
		if (candidate == null || parent == null) {
			continue;
		}
		const heading = document.createElementNS(XHTML_NS, "span");
		heading.setAttribute("id", repair.anchorId);
		heading.setAttribute("class", "bitextual-recovered-chapter");
		heading.appendChild(document.createTextNode(intToRoman(repair.chapter)));
		parent.insertBefore(heading, candidate);
		for (let count = 0; count < 2; count += 1) {
			const br = document.createElementNS(XHTML_NS, "br");
			br.setAttribute("class", "bitextual-recovered-break");
			parent.insertBefore(br, candidate);
		}
	}
	ensureRecoveredHeadingStyle(document);
	return serializeDocument(document, htmlText);
}

function ensureRecoveredHeadingStyle(document: XmlDocument): void {
	const head = firstElementByTag(document, "head");
	if (
		head == null ||
		(head.textContent ?? "").includes(".bitextual-recovered-chapter")
	) {
		return;
	}
	const style = document.createElementNS(XHTML_NS, "style");
	style.appendChild(
		document.createTextNode(
			".bitextual-recovered-chapter { display: block; margin: 1.5em 0 1em; text-align: center; font-size: 1.15em; font-weight: normal; }",
		),
	);
	head.appendChild(style);
}

function chapterNumberFromHeading(text: unknown): number | undefined {
	if (typeof text !== "string") {
		return undefined;
	}
	const normalized = text.normalize("NFKC").trim();
	const match = normalized.match(
		/^(?:chapter|chap\.?|cap[ií]tulo)?\s*(\d{1,3}|[ivxlcdm]{1,12})$/iu,
	);
	if (match?.[1] == null) {
		return undefined;
	}
	if (/^\d+$/u.test(match[1])) {
		return Number(match[1]);
	}
	return romanToInt(match[1]);
}

function romanToInt(roman: string): number {
	const values: Record<string, number> = {
		I: 1,
		V: 5,
		X: 10,
		L: 50,
		C: 100,
		D: 500,
		M: 1000,
	};
	let total = 0;
	let previous = 0;
	for (const symbol of [...roman.toUpperCase()].reverse()) {
		const value = values[symbol] ?? 0;
		total += value < previous ? -value : value;
		previous = Math.max(previous, value);
	}
	return total;
}

function intToRoman(value: number): string {
	const numerals: Array<[number, string]> = [
		[1000, "M"],
		[900, "CM"],
		[500, "D"],
		[400, "CD"],
		[100, "C"],
		[90, "XC"],
		[50, "L"],
		[40, "XL"],
		[10, "X"],
		[9, "IX"],
		[5, "V"],
		[4, "IV"],
		[1, "I"],
	];
	let remaining = value;
	let result = "";
	for (const [number, numeral] of numerals) {
		while (remaining >= number) {
			result += numeral;
			remaining -= number;
		}
	}
	return result;
}

function buildRenderableSections(
	sourceSpineDocuments: EpubSpineDocument[],
	alignedParagraphs: AlignedParagraphPair[],
): RenderableSection[] {
	return partitionAlignedParagraphsBySections(
		sourceSpineDocuments,
		alignedParagraphs,
		(section) => ({
			path: section.path,
			html: section.html,
		}),
	).map((section) => ({
		id: section.id,
		title: section.title,
		pairs: section.pairs,
		meta: section.meta,
	}));
}

function splitSection(section: RenderableSection): SectionPart[] {
	if (!ENABLE_SPLITTING) {
		return [
			{
				path: section.meta.path,
				html: section.meta.html,
				blockCount: collectCandidateBlocksFromHtml(section.meta.html),
				partIndex: 1,
				partCount: 1,
			},
		];
	}
	const parser = new DOMParser();
	const document = parser.parseFromString(
		section.meta.html,
		MIME_TYPE.XML_APPLICATION,
	);
	const body = firstElementByTag(document, "body");
	if (body == null) {
		return [
			{
				path: section.meta.path,
				html: section.meta.html,
				blockCount: 0,
				partIndex: 1,
				partCount: 1,
			},
		];
	}
	const splitRoot = chooseSplitRoot(body);
	const rootChildren = childElements(splitRoot);
	if (rootChildren.length === 0) {
		return [
			{
				path: section.meta.path,
				html: section.meta.html,
				blockCount: collectCandidateBlocks(body).length,
				partIndex: 1,
				partCount: 1,
			},
		];
	}
	const groups = groupChildrenByBlockCount(rootChildren, MAX_BLOCKS_PER_PART);
	if (groups.length <= 1) {
		return [
			{
				path: section.meta.path,
				html: section.meta.html,
				blockCount:
					groups[0]?.blockCount ?? collectCandidateBlocks(body).length,
				partIndex: 1,
				partCount: 1,
			},
		];
	}

	return groups.map((group, index) => {
		const partDocument = parser.parseFromString(
			section.meta.html,
			MIME_TYPE.XML_APPLICATION,
		);
		const partBody = firstElementByTag(partDocument, "body");
		if (partBody == null) {
			return {
				path: partPath(section.meta.path, index + 1),
				html: section.meta.html,
				blockCount: group.blockCount,
				partIndex: index + 1,
				partCount: groups.length,
			};
		}
		const partRoot = chooseSplitRoot(partBody);
		clearChildren(partRoot);
		for (const childIndex of group.indexes) {
			const sourceChild = rootChildren[childIndex];
			if (sourceChild == null) {
				continue;
			}
			partRoot.appendChild(sourceChild.cloneNode(true));
		}
		return {
			path: partPath(section.meta.path, index + 1),
			html: serializeDocument(partDocument, section.meta.html),
			blockCount: group.blockCount,
			partIndex: index + 1,
			partCount: groups.length,
		};
	});
}

function chooseSplitRoot(body: XmlElement): XmlElement {
	const bodyChildren = childElements(body);
	if (
		bodyChildren.length === 1 &&
		bodyChildren[0] != null &&
		(bodyChildren[0].tagName.toLowerCase() === "div" ||
			bodyChildren[0].tagName.toLowerCase() === "section")
	) {
		return bodyChildren[0];
	}
	return body;
}

function childElements(node: XmlElement): XmlElement[] {
	const children: XmlElement[] = [];
	for (let child = node.firstChild; child != null; child = child.nextSibling) {
		if (child.nodeType === 1) {
			children.push(child as XmlElement);
		}
	}
	return children;
}

function groupChildrenByBlockCount(
	children: XmlElement[],
	maxBlocksPerPart: number,
): Array<{ indexes: number[]; blockCount: number }> {
	const groups: Array<{ indexes: number[]; blockCount: number }> = [];
	let currentIndexes: number[] = [];
	let currentBlockCount = 0;

	for (const [index, child] of children.entries()) {
		const childBlockCount = countCandidateBlocks(child);
		const wouldOverflow =
			currentIndexes.length > 0 &&
			currentBlockCount > 0 &&
			currentBlockCount + childBlockCount > maxBlocksPerPart;
		if (wouldOverflow) {
			groups.push({ indexes: currentIndexes, blockCount: currentBlockCount });
			currentIndexes = [];
			currentBlockCount = 0;
		}
		currentIndexes.push(index);
		currentBlockCount += childBlockCount;
	}
	if (currentIndexes.length > 0) {
		groups.push({ indexes: currentIndexes, blockCount: currentBlockCount });
	}
	return groups;
}

function partitionPairsByCounts(
	pairs: AlignedParagraphPair[],
	blockCounts: number[],
): AlignedParagraphPair[][] {
	const rendered = blockCounts.map(() => [] as AlignedParagraphPair[]);
	let partIndex = 0;
	let remaining = blockCounts[0] ?? 0;

	for (const [sourceParasRaw, targetParasRaw] of pairs) {
		const sourceParas = normalizeParagraphs(sourceParasRaw);
		if (sourceParas.length === 0) {
			continue;
		}
		const targetParas = normalizeParagraphs(targetParasRaw);
		let sourceCursor = 0;

		while (
			sourceCursor < sourceParas.length &&
			partIndex < blockCounts.length
		) {
			while (remaining <= 0 && partIndex < blockCounts.length - 1) {
				partIndex += 1;
				remaining = blockCounts[partIndex] ?? 0;
			}
			if (partIndex >= blockCounts.length) {
				break;
			}
			const fallbackRemaining =
				remaining > 0 ? remaining : sourceParas.length - sourceCursor;
			const takeCount = Math.min(
				fallbackRemaining,
				sourceParas.length - sourceCursor,
			);
			const splitSourceParas = sourceParas.slice(
				sourceCursor,
				sourceCursor + takeCount,
			);
			rendered[partIndex]?.push([splitSourceParas, targetParas]);
			sourceCursor += takeCount;
			remaining -= takeCount;
			if (remaining <= 0 && partIndex < blockCounts.length - 1) {
				partIndex += 1;
				remaining = blockCounts[partIndex] ?? 0;
			}
		}
	}

	return rendered;
}

function injectSectionFootnotes(
	sectionId: string,
	part: SectionPart,
	pairs: AlignedParagraphPair[],
	targetLang: string,
	mode: BilingualEpubMode,
	machineTranslation = false,
	breaks: ParagraphBreaks = "lines",
	extras?: Extras,
): string {
	const parser = new DOMParser();
	const document = parser.parseFromString(part.html, MIME_TYPE.XML_APPLICATION);
	const html = document.documentElement;
	if (html !== null && html.getAttribute("xmlns:epub") == null) {
		html.setAttribute("xmlns:epub", EPUB_NS);
	}

	const body = firstElementByTag(document, "body");
	if (body == null) {
		return part.html;
	}

	const candidates = collectCandidateBlocks(body);
	let candidateCursor = 0;
	let noteIndex = 1;
	const footnoteSection =
		mode === "footnotes" ? document.createElementNS(XHTML_NS, "section") : null;
	if (footnoteSection != null) {
		footnoteSection.setAttribute("class", "bitextual-footnotes");
		footnoteSection.setAttribute("aria-label", "Translations");
	}
	let injectedCount = 0;

	// Where each translation goes. One whose passage can't be found on its own
	// (a later line of a paragraph with line breaks in it, say) joins the one
	// before it, or after it at the start: no translation is ever dropped.
	const places: {
		element: XmlElement;
		pairIndex: number;
		sourceIndex: number;
		texts: string[];
		/** Its place among all of the original's paragraphs. */
		at: number;
	}[] = [];
	let at = extras?.passed ?? 0;
	let waiting: string[] = [];
	for (const [pairIndex, [sourceParasRaw, targetParasRaw]] of pairs.entries()) {
		const sourceParas = normalizeParagraphs(sourceParasRaw);
		const targetParas = normalizeParagraphs(targetParasRaw);
		const start = at;
		at += sourceParas.length;
		if (sourceParas.length === 0 || targetParas.length === 0) {
			continue;
		}
		let placed = false;
		for (const [sourceIndex, sourcePara] of sourceParas.entries()) {
			const candidateIndex = findCandidateIndex(
				candidates,
				candidateCursor,
				sourcePara,
			);
			const candidate =
				candidateIndex == null ? undefined : candidates[candidateIndex];
			if (candidateIndex == null || candidate == null) {
				continue;
			}
			candidateCursor = candidateIndex + 1;
			places.push({
				element: candidate.element,
				pairIndex,
				sourceIndex,
				texts: [...waiting, ...targetParas],
				at: start + sourceIndex,
			});
			waiting = [];
			placed = true;
		}
		if (!placed) {
			(places.at(-1)?.texts ?? waiting).push(...targetParas);
		}
	}

	for (const { element, pairIndex, sourceIndex, texts } of places) {
		const translation = texts.join(PARAGRAPH_JOIN);
		const noteId = `${sectionId}-p${part.partIndex}-note-${noteIndex}`;
		const refId = `${noteId}-ref`;
		if (mode === "footnotes") {
			appendNoteReference(
				document,
				element,
				noteId,
				refId,
				pairIndex + 1,
				sourceIndex + 1,
			);
			footnoteSection?.appendChild(
				buildNoteAside(
					document,
					noteId,
					refId,
					targetLang,
					translation,
					machineTranslation,
					breaks,
				),
			);
		} else {
			insertInlineTranslation(
				document,
				element,
				targetLang,
				translation,
				machineTranslation,
				breaks,
			);
		}
		injectedCount += 1;
		noteIndex += 1;
	}

	if (extras != null) {
		extras.passed = at;
	}
	if (injectedCount === 0) {
		return part.html;
	}
	if (extras != null) {
		placeTranslationOnly(document, part.path, places, targetLang, extras);
	}

	if (mode === "footnotes" && footnoteSection != null) {
		const trailingHeading = trailingChapterHeadingElement(body);
		if (trailingHeading != null) {
			body.insertBefore(footnoteSection, trailingHeading);
		} else {
			body.appendChild(footnoteSection);
		}
	}
	ensureInjectedStyle(document, mode);
	return serializeDocument(document, part.html);
}

/** Parts only the translation has, on their way into the book. */
type Extras = {
	waiting: TranslationOnly[];
	/** How many of the original's paragraphs the chapters so far hold. */
	passed: number;
	/** The notes, as markup. */
	asides: string[];
	/** The page they are on. */
	path: string;
};

/**
 * Marks where the translation says more than the original: a ✻ after the
 * paragraph before it (after the first one, for a foreword), leading to a
 * note on a page of its own. In the markup of a book's own notes, so every
 * reader and every other format of the book treats it as one.
 */
function placeTranslationOnly(
	document: XmlDocument,
	path: string,
	places: { element: XmlElement; at: number }[],
	targetLang: string,
	extras: Extras,
): void {
	const first = places[0];
	if (first == null) {
		return;
	}
	let marked = false;
	// "eng", the matcher's name for it, is "en" in a book
	const lang = Intl.getCanonicalLocales(targetLang)[0] ?? targetLang;
	while ((extras.waiting[0]?.at ?? Number.POSITIVE_INFINITY) <= extras.passed) {
		const extra = extras.waiting.shift() as TranslationOnly;
		const place = places.findLast(({ at }) => at < extra.at) ?? first;
		extras.path ||= path.replace(/[^/]*$/u, TRANSLATION_ONLY_PAGE);
		const n = extras.asides.length + 1;
		place.element.appendChild(document.createTextNode(" "));
		const reference = document.createElementNS(XHTML_NS, "a");
		reference.setAttribute(
			"href",
			`${encodedRelativeHref(path, extras.path)}#only-${n}`,
		);
		reference.setAttribute("id", `only-${n}-ref`);
		reference.setAttribute("epub:type", "noteref");
		reference.setAttribute("role", "doc-noteref");
		reference.setAttribute("class", TRANSLATION_ONLY_REF);
		reference.setAttribute("title", "Only in the translation");
		reference.appendChild(document.createTextNode("✻"));
		place.element.appendChild(reference);
		const paragraph = document.createElementNS(XHTML_NS, "p");
		paragraph.setAttribute("lang", lang);
		paragraph.setAttribute("xml:lang", lang);
		const label = document.createElementNS(XHTML_NS, "b");
		label.setAttribute("lang", "en");
		label.setAttribute("xml:lang", "en");
		label.appendChild(document.createTextNode("Only in the translation"));
		paragraph.appendChild(label);
		paragraph.appendChild(document.createElementNS(XHTML_NS, "br"));
		appendTextWithBreaks(
			document,
			paragraph,
			extra.texts.map((text) => text.trim()).join(PARAGRAPH_JOIN),
		);
		extras.asides.push(
			`<aside id="only-${n}" epub:type="footnote" role="doc-footnote" class="only-in-translation" translate="no">${new XMLSerializer().serializeToString(paragraph)}<a href="${encodedRelativeHref(extras.path, path)}#only-${n}-ref" class="bitextual-backlink">Back</a></aside>`,
		);
		marked = true;
	}
	const head = firstElementByTag(document, "head");
	if (marked && head != null) {
		const style = document.createElementNS(XHTML_NS, "style");
		style.appendChild(
			document.createTextNode(
				`.${TRANSLATION_ONLY_REF} { -cr-hint: noteref; font-size: 0.8em; vertical-align: super; text-decoration: none; }`,
			),
		);
		head.appendChild(style);
	}
}

const TRANSLATION_ONLY_PAGE = "only-in-translation.xhtml";
const TRANSLATION_ONLY_REF = "only-in-translation-ref";
const TRANSLATION_ONLY_FILE = /(^|\/)only-in-translation\.xhtml$/u;

function translationOnlyPage(asides: string[]): string {
	return `<?xml version="1.0" encoding="UTF-8"?>\n<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>Only in the translation</title><style>.only-in-translation { -cr-hint: footnote; margin: 0 0 1em; font-size: 0.9em; line-height: 1.3; }.only-in-translation p { margin: 0 0 0.3em; }.bitextual-backlink { text-decoration: none; }</style></head><body><section epub:type="footnotes">${asides.join("")}</section></body></html>`;
}

function trailingChapterHeadingElement(
	body: XmlElement,
): XmlElement | undefined {
	const last = childElements(body).at(-1);
	if (last == null) {
		return undefined;
	}
	const headingElements = [
		...(chapterNumberFromHeading(
			(last.textContent ?? "").replaceAll("↔", ""),
		) == null
			? []
			: [last]),
		...descendantElements(last).filter(
			(element) =>
				chapterNumberFromHeading(
					(element.textContent ?? "").replaceAll("↔", ""),
				) != null,
		),
	];
	return headingElements.length > 0 ? last : undefined;
}

function externalizeFootnotes(
	sourceHtml: string,
	sourcePath: string,
): { sourceHtml: string; noteHtml: string; notePath: string } | undefined {
	const parser = new DOMParser();
	const document = parser.parseFromString(
		sourceHtml,
		MIME_TYPE.XML_APPLICATION,
	);
	const body = firstElementByTag(document, "body");
	if (body == null) {
		return undefined;
	}
	const footnotes = childElements(body).find((element) =>
		(element.getAttribute("class") ?? "")
			.split(/\s+/u)
			.includes("bitextual-footnotes"),
	);
	if (footnotes == null) {
		return undefined;
	}
	const notePath = sourcePath.replace(/(\.[^.]+)$/u, ".bitextual-notes$1");
	for (const reference of Array.from(document.getElementsByTagName("a"))) {
		if (reference.getAttribute("epub:type") !== "noteref") {
			continue;
		}
		const href = reference.getAttribute("href");
		if (href?.startsWith("#")) {
			reference.setAttribute(
				"href",
				`${encodedRelativeHref(sourcePath, notePath)}${href}`,
			);
		}
	}
	for (const backlink of Array.from(footnotes.getElementsByTagName("a"))) {
		const href = backlink.getAttribute("href");
		if (href?.startsWith("#")) {
			backlink.setAttribute(
				"href",
				`${encodedRelativeHref(notePath, sourcePath)}${href}`,
			);
		}
	}

	const noteDocument = parser.parseFromString(
		serializeDocument(document, sourceHtml),
		MIME_TYPE.XML_APPLICATION,
	);
	const noteBody = firstElementByTag(noteDocument, "body");
	const noteFootnotes =
		noteBody == null
			? undefined
			: childElements(noteBody).find((element) =>
					(element.getAttribute("class") ?? "")
						.split(/\s+/u)
						.includes("bitextual-footnotes"),
				);
	if (noteBody == null || noteFootnotes == null) {
		return undefined;
	}
	clearChildren(noteBody);
	noteBody.appendChild(noteFootnotes);
	footnotes.parentNode?.removeChild(footnotes);
	return {
		sourceHtml: serializeDocument(document, sourceHtml),
		noteHtml: serializeDocument(noteDocument, sourceHtml),
		notePath,
	};
}

function collectCandidateBlocks(
	root: XmlElement,
): Array<{ element: XmlElement; text: string }> {
	const collected: Array<{ element: XmlElement; text: string }> = [];
	visitElements(root, (element) => {
		if (!isCandidateElement(element) || hasCandidateDescendant(element)) {
			return;
		}
		const text = normalizeElementText(element.textContent ?? "");
		if (text.length === 0) {
			return;
		}
		collected.push({ element, text });
	});
	return collected;
}

function countCandidateBlocks(root: XmlElement): number {
	return collectCandidateBlocks(root).length;
}

function isParagraphLikeSpan(element: XmlElement): boolean {
	if (element.tagName.toLowerCase() !== "span") {
		return false;
	}
	const parent = element.parentNode;
	if (parent == null || parent.nodeType !== 1) {
		return false;
	}
	if (
		!descendantElements(parent as XmlElement).some(
			(descendant) => descendant.tagName.toLowerCase() === "br",
		)
	) {
		return false;
	}
	// It stands between line breaks (or at the start or end). A drop cap or a
	// styled word runs on into text and is part of a paragraph, not one.
	return (
		breakOrEdge(element, "previousSibling") &&
		breakOrEdge(element, "nextSibling")
	);
}

function breakOrEdge(
	element: XmlElement,
	direction: "previousSibling" | "nextSibling",
): boolean {
	let node = element[direction];
	while (node != null) {
		if (node.nodeType === 3 && (node.nodeValue ?? "").trim().length === 0) {
			node = node[direction];
			continue;
		}
		return (
			node.nodeType === 1 && (node as XmlElement).tagName.toLowerCase() === "br"
		);
	}
	return true;
}

// A paragraph span ("<span>…</span><br/>" layouts) always counts; a
// paragraph-like container only when it has text of its own; a block element
// (<p>, a heading, a list item) when it holds a paragraph span itself
// (paragraph spans win over it).
function isCandidateElement(element: XmlElement): boolean {
	if (isPassage(element) || isParagraphLikeSpan(element)) {
		return true;
	}
	const tag = element.tagName.toLowerCase();
	if (BLOCK_TAGS.has(tag)) {
		return true;
	}
	return (
		CONTAINER_TAGS.has(tag) &&
		normalizeElementText(element.textContent ?? "").length > 0
	);
}

function hasCandidateDescendant(element: XmlElement): boolean {
	return descendantElements(element).some(
		(descendant) =>
			isCandidateElement(descendant) &&
			normalizeElementText(descendant.textContent ?? "").length > 0,
	);
}

function descendantElements(root: XmlElement): XmlElement[] {
	const descendants: XmlElement[] = [];
	visitElements(root, (element) => descendants.push(element));
	return descendants;
}

function visitElements(
	node: XmlNode,
	visit: (element: XmlElement) => void,
): void {
	for (let child = node.firstChild; child != null; child = child.nextSibling) {
		if (child.nodeType === 1) {
			visit(child as XmlElement);
			visitElements(child, visit);
		}
	}
}

function findCandidateIndex(
	candidates: Array<{ element: XmlElement; text: string }>,
	startIndex: number,
	sourcePara: string,
): number | undefined {
	const target = comparableText(sourcePara);
	if (target.length === 0) {
		return undefined;
	}

	// Passages come in book order, so the match is normally just ahead. Look
	// near the cursor first; jumping far ahead on a short or partial match
	// (a title that recurs, a passage that sits in no paragraph element) would
	// strand every passage after it.
	const nearEnd = Math.min(candidates.length, startIndex + MATCH_WINDOW);
	let fallbackIndex: number | undefined;
	for (let index = startIndex; index < candidates.length; index += 1) {
		const candidate = candidates[index];
		if (candidate == null) {
			continue;
		}
		const candidateText = comparableText(candidate.text);
		const near = index < nearEnd;
		if (
			candidateText === target &&
			(near || target.length >= FAR_MATCH_MIN_CHARS)
		) {
			return index;
		}
		if (
			near &&
			fallbackIndex === undefined &&
			Math.min(candidateText.length, target.length) >=
				PARTIAL_MATCH_MIN_CHARS &&
			(candidateText.includes(target) || target.includes(candidateText))
		) {
			fallbackIndex = index;
		}
	}
	return fallbackIndex;
}

const MATCH_WINDOW = 60;
const FAR_MATCH_MIN_CHARS = 40;
const PARTIAL_MATCH_MIN_CHARS = 20;

function appendNoteReference(
	document: XmlDocument,
	element: XmlElement,
	noteId: string,
	refId: string,
	pairIndex: number,
	sourceIndex: number,
): void {
	element.appendChild(document.createTextNode(" "));
	const reference = document.createElementNS(XHTML_NS, "a");
	reference.setAttribute("href", `#${noteId}`);
	reference.setAttribute("id", refId);
	reference.setAttribute("epub:type", "noteref");
	reference.setAttribute("role", "doc-noteref");
	reference.setAttribute("class", "bitextual-note-ref");
	reference.setAttribute("data-bt-pair", String(pairIndex));
	reference.setAttribute("data-bt-source-index", String(sourceIndex));
	reference.appendChild(document.createTextNode("↔"));
	element.appendChild(reference);
}

function insertInlineTranslation(
	document: XmlDocument,
	sourceElement: XmlElement,
	targetLang: string,
	translation: string,
	machineTranslation = false,
	breaks: ParagraphBreaks = "lines",
): void {
	placeInlineTranslation(sourceElement, (tag) => {
		const element = buildInlineTranslationElement(
			document,
			tag,
			targetLang,
			translation,
			breaks,
		);
		if (machineTranslation) {
			element.setAttribute(
				"class",
				"bitextual-inline-translation bitextual-machine-translation",
			);
		}
		return element;
	});
}

// Elements that may hold only text and inline elements: a translation
// beside a paragraph in one (a line of verse, a <span> between <br/>s) is a
// <span> shown as a block, not a <p>.
const PHRASING_PARENTS = new Set([
	"p",
	"h1",
	"h2",
	"h3",
	"h4",
	"h5",
	"h6",
	"span",
	"a",
	"em",
	"strong",
	"i",
	"b",
	"u",
	"s",
	"small",
	"big",
	"q",
	"cite",
	"label",
	"sub",
	"sup",
	"pre",
	"abbr",
	"code",
	"mark",
	"font",
]);
const TABLE_PARENTS = new Set(["table", "thead", "tbody", "tfoot", "tr"]);

/**
 * Puts an inline translation where the markup allows it: after its
 * paragraph as a sibling of the right kind (<li> in a list, <dd> in a
 * definition list, <span> where only inline content may go, <p> elsewhere),
 * or, for a table cell or caption, inside it at the end, marked
 * bitextual-inline-in. `create` makes the element, given its tag.
 */
function placeInlineTranslation(
	source: XmlElement,
	create: (tag: string) => XmlElement,
): void {
	const parent = source.parentNode;
	if (parent == null) {
		return;
	}
	const sourceTag = source.tagName.toLowerCase();
	const parentTag =
		parent.nodeType === 1 ? (parent as XmlElement).tagName.toLowerCase() : "";
	if (
		sourceTag === "td" ||
		sourceTag === "th" ||
		sourceTag === "caption" ||
		TABLE_PARENTS.has(parentTag)
	) {
		const element = create("span");
		element.setAttribute(
			"class",
			`${element.getAttribute("class") ?? ""} bitextual-inline-in`.trim(),
		);
		source.appendChild(element);
		return;
	}
	const tag =
		PHRASING_PARENTS.has(parentTag) || sourceTag === "span"
			? "span"
			: parentTag === "ol" || parentTag === "ul"
				? "li"
				: parentTag === "dl"
					? "dd"
					: "p";
	const element = create(tag);
	if (source.nextSibling != null) {
		parent.insertBefore(element, source.nextSibling);
	} else {
		parent.appendChild(element);
	}
}

function buildInlineTranslationElement(
	document: XmlDocument,
	tagName: string,
	targetLang: string,
	translation: string,
	breaks: ParagraphBreaks,
): XmlElement {
	const element = document.createElementNS(XHTML_NS, tagName);
	element.setAttribute("class", "bitextual-inline-translation");
	element.setAttribute("lang", targetLang);
	element.setAttribute("xml:lang", targetLang);
	const span = document.createElementNS(XHTML_NS, "span");
	span.setAttribute("class", "bitextual-inline-content");
	appendTextWithBreaks(document, span, translation, breaks);
	element.appendChild(span);
	return element;
}

function buildNoteAside(
	document: XmlDocument,
	noteId: string,
	refId: string,
	targetLang: string,
	translation: string,
	machineTranslation = false,
	breaks: ParagraphBreaks = "lines",
): XmlElement {
	const aside = document.createElementNS(XHTML_NS, "aside");
	aside.setAttribute("id", noteId);
	aside.setAttribute("epub:type", "footnote");
	aside.setAttribute("role", "doc-footnote");
	aside.setAttribute(
		"class",
		machineTranslation
			? "bitextual-translation-note bitextual-machine-translation"
			: "bitextual-translation-note",
	);

	const paragraph = document.createElementNS(XHTML_NS, "p");
	paragraph.setAttribute("lang", targetLang);
	paragraph.setAttribute("xml:lang", targetLang);
	appendTextWithBreaks(document, paragraph, translation, breaks);
	aside.appendChild(paragraph);
	const backlink = document.createElementNS(XHTML_NS, "a");
	backlink.setAttribute("href", `#${refId}`);
	backlink.setAttribute("class", "bitextual-backlink");
	backlink.appendChild(document.createTextNode("Back"));
	aside.appendChild(backlink);
	return aside;
}

// Where one passage's translation is several paragraphs of the translated
// book. It is written in a marked span, so readers that know it (the web
// reader) can show it their own way: as a line break, " / ", or a space.
const PARAGRAPH_JOIN = "\u2029";

/** How a translation's own paragraph breaks are shown in the EPUB. */
type ParagraphBreaks = "lines" | "slash" | "none";

// A translation of a poem or letter keeps its line breaks.
function appendTextWithBreaks(
	document: XmlDocument,
	element: XmlElement,
	text: string,
	breaks: ParagraphBreaks = "lines",
): void {
	for (const [index, line] of text.split("\n").entries()) {
		if (index > 0) {
			element.appendChild(document.createElementNS(XHTML_NS, "br"));
		}
		for (const [part, piece] of line.split(PARAGRAPH_JOIN).entries()) {
			if (part > 0) {
				const join = document.createElementNS(XHTML_NS, "span");
				join.setAttribute("class", "bitextual-paragraph-break");
				if (breaks === "lines") {
					join.appendChild(document.createElementNS(XHTML_NS, "br"));
				} else {
					join.appendChild(
						document.createTextNode(breaks === "slash" ? " / " : " "),
					);
				}
				element.appendChild(join);
			}
			element.appendChild(document.createTextNode(piece));
		}
	}
}

function ensureInjectedStyle(
	document: XmlDocument,
	mode: BilingualEpubMode,
): void {
	const head = firstElementByTag(document, "head");
	if (head == null) {
		return;
	}
	for (let child = head.firstChild; child != null; child = child.nextSibling) {
		if (
			child.nodeType === 1 &&
			(child as XmlElement).tagName.toLowerCase() === "style" &&
			(child.textContent ?? "").includes(".bitextual-note-ref")
		) {
			return;
		}
	}

	const style = document.createElementNS(XHTML_NS, "style");
	const css =
		mode === "footnotes"
			? ".bitextual-note-ref { -cr-hint: noteref; font-size: 0.8em; vertical-align: super; text-decoration: none; }" +
				".bitextual-note-ref:hover { text-decoration: underline; }" +
				".bitextual-footnotes { margin: 0; padding: 0; }" +
				".bitextual-translation-note { -cr-hint: footnote; margin: 0 0 0.6em; font-size: 0.9em; line-height: 1.25; }" +
				".bitextual-translation-note p { margin: 0 0 0.3em; font-size: inherit; }" +
				".bitextual-backlink { text-decoration: none; font-size: 0.9em; }"
			: ".bitextual-inline-translation { margin: 0.15em 0 0.75em 1.1em; padding: 0; text-indent: 0 !important; font-size: 0.9em; line-height: 1.25; color: #444; }" +
				".bitextual-inline-content { display: inline; font-style: italic; }" +
				"span.bitextual-inline-translation { display: block; }" +
				".bitextual-inline-in { margin-left: 0; }";
	style.appendChild(document.createTextNode(css));
	head.appendChild(style);
}

function serializeDocument(
	document: XmlDocument,
	originalHtml: string,
): string {
	const serializer = new XMLSerializer();
	const content = serializer.serializeToString(document);
	const hasXmlDeclaration = /^\s*<\?xml\s/u.test(content);
	const hasDoctype = /<!DOCTYPE\s/i.test(content);
	const xmlPrefix =
		originalHtml.startsWith("<?xml") && !hasXmlDeclaration
			? '<?xml version="1.0" encoding="UTF-8"?>\n'
			: "";
	const doctypeMatch = originalHtml.match(/<!DOCTYPE[^>]*>/i);
	const doctypePrefix =
		doctypeMatch == null || hasDoctype ? "" : `${doctypeMatch[0]}\n`;
	return `${xmlPrefix}${doctypePrefix}${content}`;
}

function firstElementByTag(
	document: XmlDocument,
	tagName: string,
): XmlElement | undefined {
	return (
		document.getElementsByTagName(tagName)[0] ??
		document.getElementsByTagName(`html:${tagName}`)[0] ??
		document.getElementsByTagName(`xhtml:${tagName}`)[0] ??
		undefined
	);
}

function clearChildren(node: XmlElement): void {
	while (node.firstChild != null) {
		node.removeChild(node.firstChild);
	}
}

async function getRootPathFromZip(zip: JSZip): Promise<string> {
	const container = zip.file("META-INF/container.xml");
	if (container == null) {
		throw new Error("META-INF/container.xml not found in epub");
	}
	const text = await container.async("text");
	const match = text.match(/full-path="([^"]+)"/);
	if (match?.[1] == null) {
		throw new Error("rootfile full-path not found in container.xml");
	}
	return match[1];
}

async function updateChapterNavigation(
	zip: JSZip,
	rootPath: string,
	repairs: ChapterRepair[],
): Promise<void> {
	if (repairs.length === 0) {
		return;
	}
	const opfFile = zip.file(rootPath);
	if (opfFile == null) {
		throw new Error(`opf file not found at ${rootPath}`);
	}
	const parser = new DOMParser();
	const opfText = await opfFile.async("text");
	const opf = parser.parseFromString(opfText, MIME_TYPE.XML_APPLICATION);
	for (const item of Array.from(opf.getElementsByTagName("item"))) {
		const href = item.getAttribute("href");
		if (href == null) {
			continue;
		}
		const path = resolveZipPath(rootPath, href);
		const mediaType = item.getAttribute("media-type") ?? "";
		const properties = item.getAttribute("properties") ?? "";
		if (mediaType === "application/x-dtbncx+xml") {
			await updateNcxNavigation(zip, path, repairs);
		} else if (properties.split(/\s+/u).includes("nav")) {
			await updateEpub3Navigation(zip, path, repairs);
		}
	}
}

async function updateNcxNavigation(
	zip: JSZip,
	ncxPath: string,
	repairs: ChapterRepair[],
): Promise<void> {
	const file = zip.file(ncxPath);
	if (file == null) {
		return;
	}
	const parser = new DOMParser();
	const original = await file.async("text");
	const document = parser.parseFromString(original, MIME_TYPE.XML_APPLICATION);
	const navMap = firstElementByTag(document, "navMap");
	if (navMap == null) {
		return;
	}
	for (const repair of repairs) {
		if (
			document.getElementById(`bitextual-nav-chapter-${repair.chapter}`) != null
		) {
			continue;
		}
		const navPoint = document.createElement("navPoint");
		navPoint.setAttribute("id", `bitextual-nav-chapter-${repair.chapter}`);
		const label = document.createElement("navLabel");
		const text = document.createElement("text");
		text.appendChild(document.createTextNode(intToRoman(repair.chapter)));
		label.appendChild(text);
		navPoint.appendChild(label);
		const content = document.createElement("content");
		content.setAttribute(
			"src",
			`${relativeHref(ncxPath, repair.path)}#${repair.anchorId}`,
		);
		navPoint.appendChild(content);
		insertChapterNavigationNode(navMap, navPoint, repair.chapter);
	}
	for (const [index, navPoint] of Array.from(
		document.getElementsByTagName("navPoint"),
	).entries()) {
		navPoint.setAttribute("playOrder", String(index + 1));
	}
	zip.file(ncxPath, serializeDocument(document, original));
}

async function updateEpub3Navigation(
	zip: JSZip,
	navPath: string,
	repairs: ChapterRepair[],
): Promise<void> {
	const file = zip.file(navPath);
	if (file == null) {
		return;
	}
	const parser = new DOMParser();
	const original = await file.async("text");
	const document = parser.parseFromString(original, MIME_TYPE.XML_APPLICATION);
	const toc = Array.from(document.getElementsByTagName("nav")).find(
		(nav) =>
			(nav.getAttribute("epub:type") ?? nav.getAttribute("type")) === "toc",
	);
	const list =
		toc == null ? undefined : Array.from(toc.getElementsByTagName("ol"))[0];
	if (list == null) {
		return;
	}
	for (const repair of repairs) {
		if (
			document.getElementById(`bitextual-nav-chapter-${repair.chapter}`) != null
		) {
			continue;
		}
		const item = document.createElementNS(XHTML_NS, "li");
		item.setAttribute("id", `bitextual-nav-chapter-${repair.chapter}`);
		const link = document.createElementNS(XHTML_NS, "a");
		link.setAttribute(
			"href",
			`${relativeHref(navPath, repair.path)}#${repair.anchorId}`,
		);
		link.appendChild(document.createTextNode(intToRoman(repair.chapter)));
		item.appendChild(link);
		insertChapterNavigationNode(list, item, repair.chapter);
	}
	zip.file(navPath, serializeDocument(document, original));
}

function insertChapterNavigationNode(
	parent: XmlElement,
	node: XmlElement,
	chapter: number,
): void {
	for (
		let child = parent.firstChild;
		child != null;
		child = child.nextSibling
	) {
		if (child.nodeType !== 1) {
			continue;
		}
		const childChapter = chapterNumberFromNavigationNode(child as XmlElement);
		if (childChapter != null && childChapter > chapter) {
			parent.insertBefore(node, child);
			return;
		}
	}
	parent.appendChild(node);
}

function chapterNumberFromNavigationNode(node: XmlElement): number | undefined {
	const labels = [
		...Array.from(node.getElementsByTagName("text")),
		...Array.from(node.getElementsByTagName("a")),
	];
	return labels
		.map((label) => chapterNumberFromHeading(label.textContent ?? ""))
		.find((chapter) => chapter != null);
}

function resolveZipPath(fromPath: string, href: string): string {
	const components = [...fromPath.split("/").slice(0, -1), ...href.split("/")];
	const resolved: string[] = [];
	for (const component of components) {
		if (component === "..") {
			resolved.pop();
		} else if (component !== "." && component.length > 0) {
			resolved.push(component);
		}
	}
	return resolved.join("/");
}

async function updatePackageForSplitParts(
	zip: JSZip,
	rootPath: string,
	extraParts: Array<{ originalPath: string; partPath: string }>,
): Promise<void> {
	const opfFile = zip.file(rootPath);
	if (opfFile == null) {
		throw new Error(`opf file not found at ${rootPath}`);
	}
	const parser = new DOMParser();
	const originalOpf = await opfFile.async("text");
	const document = parser.parseFromString(
		originalOpf,
		MIME_TYPE.XML_APPLICATION,
	);
	const manifest = firstElementByTag(document, "manifest");
	const spine = firstElementByTag(document, "spine");
	if (manifest == null || spine == null) {
		throw new Error("manifest or spine not found in opf");
	}
	const manifestItems = Array.from(manifest.getElementsByTagName("item"));
	const itemByHref = new Map<string, XmlElement>();
	for (const item of manifestItems) {
		const href = item.getAttribute("href");
		if (href != null) {
			itemByHref.set(href, item);
		}
	}
	const spineInsertionPoint = new Map<string, XmlNode>();
	for (const [index, extraPart] of extraParts.entries()) {
		const originalHref = relativeHref(rootPath, extraPart.originalPath);
		const partHref = relativeHref(rootPath, extraPart.partPath);
		const originalItem = itemByHref.get(originalHref);
		if (originalItem == null) {
			continue;
		}
		const originalId = originalItem.getAttribute("id");
		if (originalId == null) {
			continue;
		}
		if (itemByHref.has(partHref)) {
			continue;
		}
		const newId = `${originalId}-bitextual-part-${index + 2}`;
		const newItem = document.createElement("item");
		newItem.setAttribute("id", newId);
		newItem.setAttribute("href", partHref);
		newItem.setAttribute("media-type", "application/xhtml+xml");
		manifest.appendChild(newItem);
		itemByHref.set(partHref, newItem);

		const originalItemref: XmlNode | undefined =
			spineInsertionPoint.get(originalId) ??
			Array.from(spine.getElementsByTagName("itemref")).find(
				(itemref) => itemref.getAttribute("idref") === originalId,
			);
		if (originalItemref == null || originalItemref.parentNode !== spine) {
			continue;
		}
		const newItemref = document.createElement("itemref");
		newItemref.setAttribute("idref", newId);
		if (originalItemref.nextSibling != null) {
			spine.insertBefore(newItemref, originalItemref.nextSibling);
		} else {
			spine.appendChild(newItemref);
		}
		spineInsertionPoint.set(originalId, newItemref);
	}
	zip.file(rootPath, serializeDocument(document, originalOpf));
}

async function updatePackageForNoteDocuments(
	zip: JSZip,
	rootPath: string,
	noteDocuments: Array<{ sourcePath: string; notePath: string }>,
): Promise<void> {
	const opfFile = zip.file(rootPath);
	if (opfFile == null) {
		throw new Error(`opf file not found at ${rootPath}`);
	}
	const parser = new DOMParser();
	const originalOpf = await opfFile.async("text");
	const document = parser.parseFromString(
		originalOpf,
		MIME_TYPE.XML_APPLICATION,
	);
	const manifest = firstElementByTag(document, "manifest");
	const spine = firstElementByTag(document, "spine");
	if (manifest == null || spine == null) {
		throw new Error("manifest or spine not found in opf");
	}
	const existingHrefs = new Set(
		Array.from(manifest.getElementsByTagName("item"))
			.map((item) => item.getAttribute("href"))
			.filter((href): href is string => href != null),
	);
	// ids not taken: a book given more notes later (its gaps filled) has
	// some already
	const ids = new Set(
		Array.from(document.getElementsByTagName("*")).map((element) =>
			element.getAttribute("id"),
		),
	);
	let n = 0;
	for (const noteDocument of noteDocuments) {
		const href = encodedRelativeHref(rootPath, noteDocument.notePath);
		if (existingHrefs.has(href)) {
			continue;
		}
		do {
			n += 1;
		} while (ids.has(`bitextual-notes-${n}`));
		const id = `bitextual-notes-${n}`;
		const item = document.createElement("item");
		item.setAttribute("id", id);
		item.setAttribute("href", href);
		item.setAttribute("media-type", "application/xhtml+xml");
		manifest.appendChild(item);
		const itemref = document.createElement("itemref");
		itemref.setAttribute("idref", id);
		itemref.setAttribute("linear", "no");
		spine.appendChild(itemref);
		existingHrefs.add(href);
	}
	zip.file(rootPath, serializeDocument(document, originalOpf));
}

function encodedRelativeHref(fromPath: string, toPath: string): string {
	return relativeHref(fromPath, toPath)
		.split("/")
		.map(encodeURIComponent)
		.join("/");
}

function relativeHref(fromPath: string, toPath: string): string {
	const fromDir = fromPath.split("/").slice(0, -1);
	const toParts = toPath.split("/");
	while (
		fromDir.length > 0 &&
		toParts.length > 0 &&
		fromDir[0] === toParts[0]
	) {
		fromDir.shift();
		toParts.shift();
	}
	return `${"../".repeat(fromDir.length)}${toParts.join("/")}`;
}

function partPath(sectionPath: string, partIndex: number): string {
	if (partIndex === 1) {
		return sectionPath;
	}
	return sectionPath.replace(
		/(\.[^.]+)$/u,
		`.bitextual-part-${String(partIndex).padStart(3, "0")}$1`,
	);
}

function normalizeParagraphs(paragraphs: string[]): string[] {
	return paragraphs
		.filter((paragraph): paragraph is string => typeof paragraph === "string")
		.map((paragraph) => paragraph.trim())
		.filter((paragraph) => paragraph.length > 0);
}

function normalizeElementText(text: string): string {
	return text.replace(/\s+/g, " ").trim();
}

function comparableText(text: string): string {
	return normalizeElementText(text)
		.toLowerCase()
		.normalize("NFKC")
		.replaceAll(/[“”]/g, '"')
		.replaceAll(/[‘’]/g, "'")
		.replaceAll(/[‐‑–—]/g, "-")
		.replaceAll(/[\s.,;:!?()[\]{}"'`]+/g, " ")
		.trim();
}

function collectCandidateBlocksFromHtml(html: string): number {
	const parser = new DOMParser();
	const document = parser.parseFromString(html, MIME_TYPE.XML_APPLICATION);
	const body = firstElementByTag(document, "body");
	if (body == null) {
		return 0;
	}
	return collectCandidateBlocks(body).length;
}
