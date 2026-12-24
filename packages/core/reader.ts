// A bilingual book as one self-contained HTML file for reading in a
// browser: original and translation paragraph by paragraph, with a table of
// contents, search, three layouts and remembered position. It is built from
// a footnote EPUB (either kind: aligned or machine-translated), so the
// book's own formatting, headings and images carry over.
//
// What carries over of the book's own layout: pictures at their own size
// (small ones, such as drop caps and symbols, stay in the text), figures
// with their captions, tables, lists with their numbers, verse with its line
// breaks and indents, formulas (MathML), ruby, right-to-left text, and a
// small safe part of the book's formatting as the reader's own classes (see
// reader-styles.ts), which the reader can turn off. A fixed-layout book
// (a comic, a picture book) is shown a page at a time, its pages as pictures.

import type { Element, Node } from "@xmldom/xmldom";
import { DOMParser, MIME_TYPE } from "@xmldom/xmldom";
import JSZip from "jszip";
import { epubTableOfContents, type TocEntry } from "./chapters.ts";
import { READER_CSS, READER_SCRIPT } from "./reader-assets.ts";
import { imageSize, mathHtml, svgDataUrl, svgSize } from "./reader-media.ts";
import {
	READER_DOWNLOAD_FORMATS,
	type ReaderDownloadFormat,
	withReaderOptions,
} from "./reader-options.ts";
import {
	blockStyles,
	inlineStyles,
	parseStyleSheets,
	type StyleMap,
	sceneGaps,
	verseIndent,
} from "./reader-styles.ts";

export {
	createReaderHtml,
	languageName,
	READER_CSS,
	READER_DOWNLOAD_FORMATS,
	READER_SCRIPT,
	type ReaderDownloadFormat,
	type ResizeImage,
	withReaderOptions,
};

/** A list item's marker: its number in an ordered list, or a bullet. */
type ListMark = { ordered: boolean; n: number; type: string };

/** What a block keeps of where it stood in the book. */
type BlockMeta = {
	anchors?: string[];
	footnote?: boolean;
	/** publisher styles and layout classes (ps-center, vl, ...) */
	cls?: string[];
	lang?: string;
	dir?: string;
	/** inside a list: how deep, and the item's marker if it starts one */
	list?: { depth: number; mark?: ListMark };
	/** a picture's caption (attached to the picture before rendering) */
	caption?: boolean;
};

type Block = (
	| {
			kind: "pair";
			source: string;
			target: string;
			machine: boolean;
			tag: string;
	  }
	| { kind: "text"; html: string; tag: string }
	| {
			kind: "image";
			src: string;
			alt: string;
			width?: number;
			height?: number;
			/** a drawing (SVG): shown on a light ground */
			svg?: boolean;
			/** a page of a fixed-layout book */
			page?: boolean;
			title?: string;
			captionHtml?: string;
	  }
	| { kind: "table"; html: string }
	| { kind: "rule" }
) &
	BlockMeta;

/**
 * Makes a large picture smaller (the website does, in its worker): the
 * picture's bytes again, at most maxSide pixels on its long side, or
 * undefined to keep it as it is.
 */
type ResizeImage = (
	bytes: Uint8Array,
	type: string,
	maxSide: number,
) => Promise<{ bytes: Uint8Array; type: string } | undefined>;

/** What the parts of a page share while it's read (see inlineNodesHtml). */
type LinkContext = {
	base: string;
	keys: string[];
	styles?: StyleMap;
	/** pictures kept in the text, by their element: their HTML */
	inline?: Map<Element, string>;
	/** inside a poem: indented lines are kept */
	verse?: boolean;
};

type Section = { title: string; depth: number; blocks: Block[] };

const INLINE_TAGS = new Set([
	"em",
	"i",
	"b",
	"strong",
	"u",
	"small",
	"sup",
	"sub",
	"span",
	"a",
	"cite",
	"abbr",
	"q",
	"s",
	"del",
	"ins",
	"mark",
	"code",
	"var",
	"dfn",
	"bdi",
	"bdo",
	"ruby",
	"rb",
	"rt",
	"rp",
	"rtc",
	"math",
	"kbd",
	"samp",
	"time",
	"font",
	"tt",
	"big",
	"wbr",
]);
const KEEP_INLINE = new Set([
	"em",
	"i",
	"b",
	"strong",
	"u",
	"small",
	"sup",
	"sub",
	"cite",
	"q",
	"s",
	"del",
	"mark",
	"code",
	"ruby",
	"rb",
	"rt",
	"rp",
	"rtc",
	"kbd",
	"samp",
	"var",
	"dfn",
	"abbr",
	"bdi",
]);
const BLOCK_TAGS = new Set([
	"p",
	"h1",
	"h2",
	"h3",
	"h4",
	"h5",
	"h6",
	"li",
	"dd",
	"dt",
	"figcaption",
	"caption",
	"td",
	"th",
	"pre",
]);
const MAX_IMAGE_BYTES = 1_500_000;
// Pictures larger than this are made smaller where the platform can (the
// website, in its worker); the command line keeps them as they are.
const RESIZE_SIDE = 1600;
const RESIZE_BYTES = 400_000;

const RTL_LANGUAGES = new Set([
	"ar",
	"arc",
	"dv",
	"fa",
	"he",
	"iw",
	"ku",
	"ckb",
	"ps",
	"sd",
	"ug",
	"ur",
	"yi",
	"syr",
]);

function isRtl(lang: string): boolean {
	return RTL_LANGUAGES.has(lang.toLowerCase().split(/[-_]/)[0] ?? "");
}

/** An element's own name, without a namespace prefix ("m:math"). */
function tagOf(element: Element): string {
	return (element.localName ?? element.tagName).toLowerCase();
}

const SITE = "https://anaxonda.github.io/bitextual-epub/";

// Long books: paragraphs go in blocks of BLOCK_SIZE, and the browser lays out
// a block only when it's scrolled near (content-visibility). A block's height
// is estimated from its text (data-h, in em; the script applies it, as the
// website's security policy refuses inline styles) until it has been shown once. Whole blocks rather
// than single paragraphs keep fast scrolling smooth.
const BLOCK_SIZE = 50;

function inBlocks(items: string[]): string {
	const out: string[] = [];
	for (let start = 0; start < items.length; start += BLOCK_SIZE) {
		const chunk = items.slice(start, start + BLOCK_SIZE);
		const ems = chunk.reduce((sum, item) => {
			const text = item.replace(/<[^>]*>/gu, "").length;
			const images = (item.match(/<img(?! class="ii)/gu) ?? []).length;
			return sum + Math.ceil(text / 2 / 50) * 1.6 + 0.8 + images * 15;
		}, 0);
		out.push(
			`<div class="blk" data-h="${Math.max(5, Math.round(ems))}">${chunk.join("\n")}</div>`,
		);
	}
	return out.join("\n");
}

// Classes and epub:types that mark a poem, a stanza or a line group.
const VERSE =
	/\b(poem|poetry|verse|stanza|linegroup|lg|z3998:poem|z3998:verse|z3998:song|z3998:hymn|z3998:lyrics)\b/i;
const CAPTION =
	/\b(caption|legend|figcaption|figcap|illustration-caption|fig-caption|imgcaption)\b/i;
const FIGURE = /\b(fig\w*|figure|illus\w*|image|img\w*|picture|photo|plate)\b/i;
// A scene break written as text: "* * *", "⁂", "~", "•••"
const ORNAMENT = /^[\s*⁂✻✽❧☙·•~◆◇✦✧♦❦†—–-]{1,15}$/u;

async function createReaderHtml(
	footnoteEpub: Uint8Array | ArrayBuffer,
	options: {
		/** A banner under the toolbar, e.g. on the website's example. */
		banner?: { text: string; href: string };
		/** Makes large pictures smaller (the website's worker can). */
		resizeImage?: ResizeImage;
	} = {},
): Promise<string> {
	const zip = await JSZip.loadAsync(footnoteEpub);
	const parser = new DOMParser({ onError: () => {} });
	const container = await zip.file("META-INF/container.xml")?.async("string");
	const opfPath = container?.match(/full-path="([^"]+)"/)?.[1] ?? "";
	const opfText = (await zip.file(opfPath)?.async("string")) ?? "";
	const opf = parser.parseFromString(opfText, MIME_TYPE.XML_TEXT);
	const meta = (tag: string) =>
		(opf.getElementsByTagName(tag)[0]?.textContent ?? "").trim();
	const title = meta("dc:title") || "Book";
	const author = meta("dc:creator");
	const sourceLang = meta("dc:language");
	const bookDir = isRtl(sourceLang) ? "rtl" : "ltr";
	// a fixed-layout book: each page drawn for a screen of its own
	const fixedBook = Array.from(opf.getElementsByTagName("meta")).some(
		(m) =>
			m.getAttribute("property") === "rendition:layout" &&
			(m.textContent ?? "").trim() === "pre-paginated",
	);
	const spineElement = opf.getElementsByTagName("spine")[0];
	const pagesRtl =
		spineElement?.getAttribute("page-progression-direction") === "rtl";

	const manifest = new Map<string, { href: string; type: string }>();
	for (const item of Array.from(opf.getElementsByTagName("item"))) {
		manifest.set(item.getAttribute("id") ?? "", {
			href: resolve(opfPath, item.getAttribute("href") ?? ""),
			type: item.getAttribute("media-type") ?? "",
		});
	}
	const spine = Array.from(opf.getElementsByTagName("itemref"))
		.map((ref) => ({
			path: manifest.get(ref.getAttribute("idref") ?? "")?.href ?? "",
			properties: ref.getAttribute("properties") ?? "",
		}))
		.filter(({ path }) => path && !path.includes(".bitextual-notes."));

	// The book's style sheets, for its formatting (publisher styles).
	const sheets: string[] = [];
	for (const item of manifest.values()) {
		if (item.type === "text/css") {
			sheets.push((await zip.file(item.href)?.async("string")) ?? "");
		}
	}
	const styles = parseStyleSheets(sheets);

	// Pictures: their bytes and sizes, read for each page before it's read.
	const pictures = new Map<
		string,
		{ bytes?: Uint8Array; width?: number; height?: number }
	>();
	const loadPictures = async (
		doc: ReturnType<DOMParser["parseFromString"]>,
		base: string,
	) => {
		for (const img of [
			...Array.from(doc.getElementsByTagName("img")),
			...Array.from(doc.getElementsByTagName("image")),
			...Array.from(doc.getElementsByTagName("svg:image")),
		]) {
			const ref = imageRef(img, base);
			if (!ref?.startsWith("zip:")) {
				continue;
			}
			const path = ref.slice(4);
			if (pictures.has(path)) {
				continue;
			}
			const file = zip.file(path);
			const bytes = file ? await file.async("uint8array") : undefined;
			let size: { width: number; height: number } | undefined;
			if (bytes && /\.svg$/i.test(path)) {
				const svg = parser
					.parseFromString(new TextDecoder().decode(bytes), MIME_TYPE.XML_TEXT)
					.getElementsByTagName("svg")[0];
				size = svg ? svgSize(svg) : undefined;
			} else if (bytes) {
				size = imageSize(bytes);
			}
			pictures.set(path, {
				...(bytes ? { bytes } : {}),
				...(size ? { width: size.width, height: size.height } : {}),
			});
		}
	};

	// Every note, by "<notes file>#<id>".
	const notes = new Map<
		string,
		{ html: string; machine: boolean; lang: string }
	>();
	for (const name of Object.keys(zip.files)) {
		if (!name.includes(".bitextual-notes.")) {
			continue;
		}
		const doc = parser.parseFromString(
			(await zip.file(name)?.async("string")) ?? "",
			MIME_TYPE.XML_APPLICATION,
		);
		for (const aside of Array.from(doc.getElementsByTagName("aside"))) {
			const p = aside.getElementsByTagName("p")[0];
			const html = p ? inlineHtml(p) : "";
			notes.set(`${name}#${aside.getAttribute("id") ?? ""}`, {
				// books made before the break was marked: " / " in a note is
				// the same join
				html: html.includes(PARAGRAPH_BREAK)
					? html
					: html.replaceAll(" / ", PARAGRAPH_BREAK),
				machine: (aside.getAttribute("class") ?? "").includes(
					"bitextual-machine-translation",
				),
				lang: p?.getAttribute("lang") ?? "",
			});
		}
	}

	const toc = (await epubTableOfContents(footnoteEpub)).filter(
		(entry) => entry.depth <= 1,
	);
	const sections: Section[] = [{ title: "", depth: 0, blocks: [] }];
	let targetLang = "";
	let machine = false;
	const links: string[] = [];
	// Ids met since the last block; they all point at the next block.
	let pending: string[] = [];

	// Where the reading is within the page: inherited as the page is walked
	// (saved and restored around each element).
	let lang = "";
	let dir = "";
	let ps: string[] = [];
	let left = 0;
	let quote = 0;
	let verse = false;
	let lineIndent = 0;
	let stanzaNext = false;
	let lists: Array<{ ordered: boolean; next: number; type: string }> = [];
	let mark: ListMark | undefined;
	let inFigure = false;

	// a gap in the page since the last paragraph: a new scene starts after it
	let gap = false;

	const push = (block: Block) => {
		block.anchors = pending;
		pending = [];
		if (block.kind === "text" || block.kind === "pair") {
			const isHeading = /^h[1-6]$/.test(block.tag);
			const cls = [...ps];
			if (left > 0) {
				cls.push(`ps-ml${Math.min(4, Math.round(left))}`);
			}
			if (quote > 0) {
				cls.push("ps-bq");
			}
			if (verse && !isHeading) {
				cls.push("vl");
				if (stanzaNext) {
					cls.push("vs");
					stanzaNext = false;
				}
				if (lineIndent > 0) {
					cls.push(`vi${lineIndent}`);
				}
			}
			const html = block.kind === "pair" ? block.source : block.html;
			// short ones only: the text of every paragraph is costly to get
			const text = html.length < 80 || inFigure ? plain(html) : "x".repeat(400);
			if (text.length > 0 && ORNAMENT.test(text)) {
				cls.push("orn");
			}
			if (gap && !isHeading && block.tag === "p" && !block.footnote) {
				cls.push("scn");
			}
			gap = false;
			if (cls.length > 0) {
				block.cls = cls;
			}
			if (lang && !sameLanguage(lang, sourceLang)) {
				block.lang = lang;
			}
			if (dir && dir !== bookDir) {
				block.dir = dir;
			}
			if (lists.length > 0 && !isHeading) {
				block.list = {
					depth: lists.length,
					...(mark ? { mark } : {}),
				};
				mark = undefined;
			}
			const last = (sections.at(-1) as Section).blocks.at(-1);
			if (
				!block.caption &&
				inFigure &&
				last?.kind === "image" &&
				text.length > 0 &&
				text.length < 400
			) {
				block.caption = true;
			}
		}
		if (block.kind === "rule") {
			const last = (sections.at(-1) as Section).blocks.at(-1);
			if (!last || last.kind === "rule") {
				return;
			}
		}
		(sections.at(-1) as Section).blocks.push(block);
	};
	const idsWithin = (element: Element, path: string) => {
		for (const inner of Array.from(element.getElementsByTagName("*"))) {
			const innerId = inner.getAttribute("id");
			if (innerId) {
				pending.push(`${path}#${innerId}`);
			}
		}
	};

	const startSection = (entry: TocEntry) => {
		const last = sections.at(-1);
		if (last && last.blocks.length === 0 && !last.title) {
			last.title = entry.label;
			last.depth = entry.depth;
			return;
		}
		sections.push({ title: entry.label, depth: entry.depth, blocks: [] });
	};

	for (const [pageIndex, { path, properties }] of spine.entries()) {
		const text = await zip.file(path)?.async("string");
		if (!text) {
			continue;
		}
		const doc = parser.parseFromString(text, MIME_TYPE.XML_APPLICATION);
		const root = doc.documentElement;
		const body =
			doc.getElementsByTagName("body")[0] ??
			(root && tagOf(root) === "svg" ? root : undefined);
		if (!body) {
			continue;
		}
		await loadPictures(doc, path);
		pending.push(path);
		const ctx: LinkContext = {
			base: path,
			keys: links,
			styles,
			inline: new Map(),
		};
		const entriesHere = toc.filter((entry) => entry.path === path);
		const byFragment = new Map(
			entriesHere.filter((e) => e.fragment).map((e) => [e.fragment, e]),
		);
		for (const entry of entriesHere.filter((e) => !e.fragment)) {
			startSection(entry);
		}
		// the page's language and direction
		lang = sourceLang;
		dir = bookDir;
		for (const element of [root, body]) {
			if (element) {
				lang = langAttribute(element) || lang;
				dir = dirAttribute(element) || dir;
			}
		}
		ps = [];
		left = 0;
		quote = 0;
		verse = false;
		lineIndent = 0;
		stanzaNext = false;
		lists = [];
		mark = undefined;
		inFigure = false;

		const imageBlock = (img: Element): Block | undefined => {
			if (tagOf(img) === "svg") {
				const size = svgSize(img);
				return {
					kind: "image",
					src: svgDataUrl(img),
					alt: titleOfSvg(img),
					svg: true,
					...(size ? { width: size.width, height: size.height } : {}),
				};
			}
			const src = imageRef(img, path);
			if (!src) {
				return undefined;
			}
			const picture = src.startsWith("zip:")
				? pictures.get(src.slice(4))
				: undefined;
			const titleText = (img.getAttribute("title") ?? "").trim();
			return {
				kind: "image",
				src,
				alt: img.getAttribute("alt") ?? "",
				...(picture?.width
					? { width: picture.width, height: picture.height ?? 0 }
					: {}),
				...(/\.svg$/i.test(src) ? { svg: true } : {}),
				...(titleText ? { title: titleText } : {}),
			};
		};

		// A page drawn for the screen (a fixed-layout page): its main picture,
		// or, without one, its text.
		const fixedPage =
			fixedBook || /rendition:layout-pre-paginated/.test(properties);
		if (fixedPage) {
			const candidates = [
				...Array.from(body.getElementsByTagName("img")),
				...Array.from(body.getElementsByTagName("image")),
			];
			const svgs = Array.from(body.getElementsByTagName("svg")).filter(
				(svg) => svg.getElementsByTagName("image").length === 0,
			);
			if (tagOf(body) === "svg" && candidates.length === 0) {
				svgs.unshift(body);
			}
			const blocks = [...candidates, ...svgs]
				.map((img) => imageBlock(img))
				.filter((block): block is Extract<Block, { kind: "image" }> =>
					Boolean(block && block.kind === "image"),
				);
			const main = blocks.sort(
				(a, b) =>
					(b.width ?? 0) * (b.height ?? 0) - (a.width ?? 0) * (a.height ?? 0),
			)[0];
			if (main) {
				if (fixedBook) {
					sections.push({
						title: entriesHere[0]?.label ?? `Page ${pageIndex + 1}`,
						depth: 0,
						blocks: [],
					});
					main.alt ||= `Page ${pageIndex + 1}`;
				}
				idsWithin(body, path);
				push({
					...main,
					page: fixedBook,
					...(/page-spread-left/.test(properties)
						? { cls: ["spread-left"] }
						: /page-spread-right/.test(properties)
							? { cls: ["spread-right"] }
							: {}),
				});
				continue;
			}
			if (fixedBook) {
				sections.push({
					title: entriesHere[0]?.label ?? "",
					depth: 0,
					blocks: [],
				});
			}
		}

		const visit = (node: Node, inNote = false) => {
			if (node.nodeType !== 1) {
				return;
			}
			const element = node as Element;
			// What the element changes for what it holds, put back after it.
			const saved = {
				lang,
				dir,
				ps,
				left,
				quote,
				verse,
				lineIndent,
				lists,
				inFigure,
			};
			enter(element);
			try {
				visitElement(element, inNote);
			} finally {
				({ lang, dir, ps, left, quote, verse, lineIndent, lists, inFigure } =
					saved);
				if (tagOf(element) === "li") {
					mark = undefined;
				}
				ctx.verse = verse;
			}
		};
		const enter = (element: Element) => {
			const tag = tagOf(element);
			lang = langAttribute(element) || lang;
			dir =
				dirAttribute(element) ||
				(langAttribute(element) ? (isRtl(lang) ? "rtl" : "ltr") : dir);
			const own = blockStyles(element, styles);
			// inherited: alignment, emphasis, size; a margin adds up
			const inherited = ps.filter((c) => !/^ps-(ti|dc|ml\d)$/.test(c));
			ps = [
				...new Set([
					...inherited,
					...own.filter((c) => !c.startsWith("ps-ml")),
				]),
			];
			const ml = own.find((c) => c.startsWith("ps-ml"));
			if (ml) {
				left += Number(ml.slice(5));
			}
			if (tag === "blockquote") {
				quote += 1;
			}
			const kinds = `${element.getAttribute("class") ?? ""} ${element.getAttribute("epub:type") ?? ""}`;
			if (VERSE.test(kinds)) {
				verse = true;
			}
			if (verse) {
				lineIndent = verseIndent(element, styles);
				if (lineIndent > 0) {
					left = Math.max(0, left - lineIndent);
				}
				// a stanza: several lines in one element
				if (
					/\b(stanza|linegroup|lg)\b/i.test(kinds) ||
					(/^(p|div|blockquote|section|article|li)$/.test(tag) &&
						(element.getElementsByTagName("br").length > 0 ||
							Array.from(element.childNodes).filter(
								(c) =>
									c.nodeType === 1 && /^(p|div|li)$/.test(tagOf(c as Element)),
							).length >= 2))
				) {
					stanzaNext = true;
				}
			}
			ctx.verse = verse;
			if (tag === "ul" || tag === "ol") {
				// contents, and a saved discussion's threads, have no numbers
				const inNav = isWithin(element, "nav") || inDiscussion(element);
				const start = Number(element.getAttribute("start"));
				lists = [
					...lists,
					{
						ordered: tag === "ol" && !inNav,
						next:
							Number.isFinite(start) && element.hasAttribute("start")
								? start
								: 1,
						type: inNav
							? "none"
							: tag === "ol"
								? (element.getAttribute("type") ?? "")
								: "",
					},
				];
			}
			if (tag === "li") {
				const list = lists.at(-1);
				if (list) {
					const value = Number(element.getAttribute("value"));
					if (element.hasAttribute("value") && Number.isFinite(value)) {
						list.next = value;
					}
					mark = { ordered: list.ordered, n: list.next, type: list.type };
					list.next += 1;
				}
			}
			if (
				tag === "figure" ||
				FIGURE.test(element.getAttribute("class") ?? "")
			) {
				inFigure = true;
			}
		};
		/** The translations these elements link to: a link around several paragraphs has several. */
		const notesFor = (elements: Element[]) => {
			const found = elements.flatMap(noteRefs).flatMap((ref) => {
				const [file = "", fragment = ""] = (
					ref.getAttribute("href") ?? ""
				).split("#");
				return notes.get(`${resolve(path, file)}#${fragment}`) ?? [];
			});
			const first = found[0];
			if (!first) {
				return undefined;
			}
			targetLang ||= first.lang;
			machine ||= first.machine;
			return { ...first, html: found.map((note) => note.html).join(" ") };
		};
		const visitElement = (element: Element, inNote: boolean) => {
			const tag = tagOf(element);
			const footnote = inNote || isFootnote(element);
			// Project Gutenberg's own header and licence; parts the book hides
			if (
				(element.getAttribute("class") ?? "").includes("pg-boilerplate") ||
				element.hasAttribute("hidden") ||
				tag === "script" ||
				tag === "style" ||
				tag === "head"
			) {
				return;
			}
			const id = element.getAttribute("id");
			const entry = id ? byFragment.get(id) : undefined;
			if (entry) {
				startSection(entry);
				byFragment.delete(id ?? "");
			}
			if (id) {
				pending.push(`${path}#${id}`);
			}
			if (tag === "img" || tag === "image") {
				const block = imageBlock(element);
				if (block) {
					push(block);
				}
				return;
			}
			if (tag === "svg") {
				if (element.getElementsByTagName("image").length > 0) {
					walk(element, footnote);
					return;
				}
				const block = imageBlock(element);
				if (block) {
					push(block);
				}
				return;
			}
			if (tag === "hr") {
				push({ kind: "rule" });
				return;
			}
			if (tag === "math") {
				idsWithin(element, path);
				push({ kind: "text", html: mathHtml(element), tag: "p", footnote });
				return;
			}
			if (tag === "table" && !hasPicture(element) && !isLayoutTable(element)) {
				idsWithin(element, path);
				const table = tableHtml(element, ctx, (ref) => {
					const [file = "", fragment = ""] = (
						ref.getAttribute("href") ?? ""
					).split("#");
					const note = notes.get(`${resolve(path, file)}#${fragment}`);
					if (note) {
						targetLang ||= note.lang;
						machine ||= note.machine;
					}
					return note;
				});
				if (table) {
					push({ kind: "table", html: table, footnote });
				}
				return;
			}
			if (tag === "pre") {
				// code, or verse set line by line: its spaces and lines stay
				idsWithin(element, path);
				const text = preText(element);
				if (text.trim()) {
					const note = notesFor([element]);
					const kind = CODE.test(codeMarks(element)) ? "code" : "span";
					const html = `<${kind} class="pre">${escapeHtml(text)}</${kind}>`;
					push(
						note
							? {
									kind: "pair",
									source: html,
									target: note.html,
									machine: note.machine,
									tag: "p",
									footnote,
								}
							: { kind: "text", html, tag: "p", footnote },
					);
				}
				return;
			}
			const apart =
				BLOCK_TAGS.has(tag) && !hasBlockChild(element)
					? sceneGaps(element, styles)
					: { above: false, below: false };
			gap ||= apart.above;
			const caption =
				tag === "figcaption" ||
				CAPTION.test(element.getAttribute("class") ?? "");
			const ref = noteRef(element);
			if (ref && ownsNoteRef(element, ref)) {
				const note = notesFor([element]);
				pushImages([element]);
				idsWithin(element, path);
				push({
					kind: "pair",
					source: inlineHtml(element, ref, ctx),
					target: note?.html ?? "",
					machine: note?.machine ?? false,
					tag: /^h[1-6]$/.test(tag) ? tag : "p",
					footnote,
					...(caption ? { caption } : {}),
				});
				gap = apart.below;
				return;
			}
			if (
				BLOCK_TAGS.has(tag) &&
				!hasBlockChild(element) &&
				!/^h[1-6]$/.test(tag) &&
				hasDoubleBreak(element)
			) {
				// several paragraphs in one, parted by <br/><br/>
				walk(element, footnote);
				return;
			}
			if (BLOCK_TAGS.has(tag) && !hasBlockChild(element)) {
				pushImages([element]);
				idsWithin(element, path);
				const html = trimBreaks(inlineHtml(element, undefined, ctx));
				if (html.replace(/<(?!img|math)[^>]+>/g, "").trim()) {
					push({
						kind: "text",
						html,
						tag: /^h[1-6]$/.test(tag) ? tag : "p",
						footnote,
						...(caption ? { caption } : {}),
					});
					gap = apart.below;
				} else if (!hasPicture(element)) {
					// an empty paragraph is there for the space it takes
					gap = true;
				}
				return;
			}
			walk(element, footnote);
		};
		const isInline = (child: Node) =>
			isInlineNode(child) ||
			(child.nodeType === 1 &&
				(tagOf(child as Element) === "img" ||
					tagOf(child as Element) === "image") &&
				isSmallPicture(child as Element));
		// The children of a container, in order. Text written straight into
		// a container (a <div>, <blockquote> or <body> rather than a <p>), as
		// some converters do, often as spans parted by <br/><br/>, is not
		// lost: each run of it between blocks, and each part of a run between
		// double line breaks, is a paragraph.
		const walk = (parent: Element, footnote: boolean) => {
			let run: Node[] = [];
			for (let child = parent.firstChild; child; child = child.nextSibling) {
				if (isInline(child)) {
					run.push(child);
				} else {
					paragraphsOf(run, footnote, parent);
					run = [];
					visit(child, footnote);
				}
			}
			paragraphsOf(run, footnote, parent);
		};
		const paragraphsOf = (run: Node[], footnote: boolean, parent: Element) => {
			const groups: Node[][] = [[]];
			let breaks: Node[] = [];
			for (const node of run) {
				const group = groups.at(-1) as Node[];
				if (isBr(node) || (breaks.length > 0 && isBlank(node))) {
					breaks.push(node);
					continue;
				}
				if (breaks.filter(isBr).length >= 2) {
					groups.push([node]);
				} else {
					group.push(...breaks, node);
				}
				breaks = [];
			}
			for (const group of groups) {
				paragraph(group, footnote, parent);
			}
		};
		const paragraph = (group: Node[], footnote: boolean, parent: Element) => {
			const hasText = group.some(
				(node) =>
					(node.textContent ?? "").trim() ||
					(node.nodeType === 1 &&
						(node as Element).getElementsByTagName("math").length > 0),
			);
			if (!hasText) {
				// no text: anchors and images only, as before
				for (const node of group) {
					visit(node, footnote);
				}
				return;
			}
			const elements = group.filter(
				(node): node is Element => node.nodeType === 1,
			);
			for (const element of elements) {
				for (const inner of [
					element,
					...Array.from(element.getElementsByTagName("*")),
				]) {
					const id = inner.getAttribute("id");
					const entry = id ? byFragment.get(id) : undefined;
					if (entry) {
						startSection(entry);
						byFragment.delete(id ?? "");
					}
					if (id) {
						pending.push(`${path}#${id}`);
					}
				}
			}
			pushImages(elements);
			const ref = elements
				.map((element) =>
					(element.getAttribute("class") ?? "").includes("bitextual-note-ref")
						? element
						: noteRef(element),
				)
				.find(Boolean);
			const html = trimBreaks(inlineNodesHtml(group, ref, ctx));
			if (!html.replace(/<(?!img|math)[^>]+>/g, "").trim()) {
				return;
			}
			const caption =
				CAPTION.test(parent.getAttribute("class") ?? "") ||
				elements.some((element) =>
					CAPTION.test(element.getAttribute("class") ?? ""),
				);
			if (ref) {
				const note = notesFor(elements);
				push({
					kind: "pair",
					source: html,
					target: note?.html ?? "",
					machine: note?.machine ?? false,
					tag: "p",
					footnote,
					...(caption ? { caption } : {}),
				});
				return;
			}
			push({
				kind: "text",
				html,
				tag: "p",
				footnote,
				...(caption ? { caption } : {}),
			});
		};
		/** Width and height of a picture: its attributes, else its file. */
		const sizeOf = (img: Element) => {
			const src = imageRef(img, path);
			const picture = src?.startsWith("zip:")
				? pictures.get(src.slice(4))
				: undefined;
			const px = (name: string) => {
				const m = (img.getAttribute(name) ?? "").match(
					/^\s*([\d.]+)\s*(px)?\s*$/,
				);
				return m ? Number(m[1]) : undefined;
			};
			const width = px("width") ?? picture?.width;
			const height = px("height") ?? picture?.height;
			return { width, height };
		};
		const HINT =
			/drop|initial|lettrine|dropcap|ornament|glyph|icon|emoji|symbol|inline|char|letter|^cap$/i;
		const hintOf = (img: Element) =>
			[
				img.getAttribute("class") ?? "",
				img.getAttribute("id") ?? "",
				(img.getAttribute("src") ?? "").split("/").pop() ?? "",
			].join(" ");
		/** A picture small enough to stay in the text: a drop cap, a symbol. */
		const isSmallPicture = (img: Element) => {
			if (HINT.test(hintOf(img))) {
				return true;
			}
			const { width, height } = sizeOf(img);
			return Boolean(width && height && width <= 240 && height <= 200);
		};
		// Pictures of a paragraph: small ones stay in its text, others become
		// figures of their own before it.
		const pushImages = (elements: Element[]) => {
			const hasText = elements.some((e) => (e.textContent ?? "").trim());
			const all = elements.flatMap((element) => [
				...(isPicture(element) ? [element] : []),
				...Array.from(element.getElementsByTagName("img")),
				...Array.from(element.getElementsByTagName("image")),
				...Array.from(element.getElementsByTagName("svg")).filter(
					(svg) => svg.getElementsByTagName("image").length === 0,
				),
			]);
			for (const img of all) {
				if (hasText && tagOf(img) !== "svg" && isSmallPicture(img)) {
					ctx.inline?.set(img, inlinePictureHtml(img, elements));
					continue;
				}
				const block = imageBlock(img);
				if (block) {
					push(block);
				}
			}
		};
		const inlinePictureHtml = (img: Element, elements: Element[]) => {
			const src = imageRef(img, path) ?? "";
			const { width, height } = sizeOf(img);
			const first = firstContent(elements) === img;
			const drop =
				/drop|initial|lettrine/i.test(hintOf(img)) ||
				(first && (height ?? 0) >= 40 && (width ?? 0) <= 240);
			const em = height
				? Math.round(
						Math.min(drop ? 5.5 : 3, Math.max(drop ? 2 : 0.6, height / 16)) *
							10,
					) / 10
				: drop
					? 3.2
					: 1;
			return `<img class="ii${drop ? " dc" : ""}" src="${IMAGE_START}${escapeAttr(src)}${IMAGE_END}" alt="${escapeAttr(img.getAttribute("alt") ?? "")}"${width && height ? ` width="${Math.round(width)}" height="${Math.round(height)}"` : ""} data-em="${em}">`;
		};
		walk(body, false);
	}

	withoutGutenbergBoilerplate(sections);
	// Without a usable table of contents, headings make the chapters.
	const kept = sections.filter((section) => section.blocks.length > 0);
	// where every other paragraph stands apart, the gaps say nothing about scenes
	const prose = kept
		.flatMap((section) => section.blocks)
		.filter((block) => block.kind === "text" || block.kind === "pair");
	if (
		prose.filter((block) => block.cls?.includes("scn")).length * 4 >
		prose.length
	) {
		for (const block of prose) {
			if (block.cls) {
				block.cls = block.cls.filter((name) => name !== "scn");
			}
		}
	}
	for (const section of kept) {
		if (
			!section.title &&
			section.blocks.every((block) => block.kind === "image")
		) {
			section.title = fixedBook ? "" : "Cover";
		}
	}
	let finalSections =
		kept.length > 1 || fixedBook
			? kept
			: splitAtHeadings(kept[0]?.blocks ?? []);
	if (fixedBook) {
		finalSections = spreads(finalSections, pagesRtl);
	}
	for (const section of finalSections) {
		section.blocks = withFigures(section.blocks);
	}
	await embedImages(finalSections, zip, pictures, options.resizeImage);
	// A book without translations (any EPUB): its paragraphs are written as
	// pairs with no translation, so the reader keeps the place in it, and
	// the page is laid out for one language.
	const plainBook = !finalSections.some((section) =>
		section.blocks.some(
			(block) =>
				(block.kind === "pair" && block.target) ||
				(block.kind === "table" && block.html.includes('class="ctgt"')),
		),
	);
	if (plainBook) {
		for (const section of finalSections) {
			section.blocks = section.blocks.map((block) => {
				if (block.kind === "text" && block.tag === "p" && !block.footnote) {
					const { html, kind: _kind, tag: _tag, ...rest } = block;
					return {
						...rest,
						kind: "pair",
						source: html,
						target: "",
						machine: false,
						tag: "p",
					};
				}
				return block;
			});
		}
	}
	return renderHtml({
		plain: plainBook,
		title,
		author,
		sourceLang,
		targetLang,
		machine,
		sections: finalSections,
		links,
		fixed: fixedBook,
		pagesRtl,
		...(options.banner ? { banner: options.banner } : {}),
		targetTitle: Array.from(opf.getElementsByTagName("meta"))
			.find((m) => m.getAttribute("name") === "bitextual:translation-title")
			?.getAttribute("content")
			?.trim(),
	});
}

function sameLanguage(a: string, b: string): boolean {
	const primary = (code: string) => code.toLowerCase().split(/[-_]/)[0];
	return primary(a) === primary(b);
}

function langAttribute(element: Element): string {
	return (
		element.getAttribute("xml:lang") ??
		element.getAttribute("lang") ??
		""
	).trim();
}

function dirAttribute(element: Element): string {
	const value = (element.getAttribute("dir") ?? "").trim().toLowerCase();
	return value === "rtl" || value === "ltr" ? value : "";
}

function isWithin(element: Element, tag: string): boolean {
	for (
		let parent = element.parentNode as Element | null;
		parent && parent.nodeType === 1;
		parent = parent.parentNode as Element | null
	) {
		if (tagOf(parent) === tag) {
			return true;
		}
	}
	return false;
}

function inDiscussion(element: Element): boolean {
	for (
		let node: Node | null = element;
		node != null && node.nodeType === 1;
		node = node.parentNode
	) {
		const el = node as Element;
		if (
			tagOf(el) === "section" &&
			/(^|\s)(\w+-)?comments(\s|$)/.test(el.getAttribute("class") ?? "")
		) {
			return true;
		}
	}
	return false;
}

function isPicture(element: Element): boolean {
	const tag = tagOf(element);
	return tag === "img" || tag === "image";
}

/** A table only to place things (one cell, or marked as presentation). */
function isLayoutTable(table: Element): boolean {
	const role = table.getAttribute("role") ?? "";
	if (role === "presentation" || role === "none") {
		return true;
	}
	const cells =
		table.getElementsByTagName("td").length +
		table.getElementsByTagName("th").length;
	return cells <= 1;
}

function hasPicture(element: Element): boolean {
	return (
		element.getElementsByTagName("img").length > 0 ||
		element.getElementsByTagName("image").length > 0 ||
		element.getElementsByTagName("svg").length > 0
	);
}

function titleOfSvg(svg: Element): string {
	const title = Array.from(svg.childNodes).find(
		(c) => c.nodeType === 1 && tagOf(c as Element) === "title",
	);
	return (svg.getAttribute("aria-label") ?? title?.textContent ?? "").trim();
}

/** The first thing with content in a paragraph: a picture or text. */
function firstContent(nodes: Node[]): Node | undefined {
	for (const node of nodes) {
		if (node.nodeType === 3 || node.nodeType === 4) {
			if ((node.nodeValue ?? "").trim()) {
				return node;
			}
			continue;
		}
		if (node.nodeType !== 1) {
			continue;
		}
		if (isPicture(node as Element)) {
			return node;
		}
		const children: Node[] = [];
		for (let c = node.firstChild; c; c = c.nextSibling) {
			children.push(c);
		}
		const inner = firstContent(children);
		if (inner) {
			return inner;
		}
	}
	return undefined;
}

/**
 * A table, cleaned: rows and cells with their spans, a caption, emphasis
 * and links in the cells. A cell with a translation (a note) shows it under
 * the original. Empty tables (layout only) are left out.
 */
function tableHtml(
	table: Element,
	ctx: LinkContext,
	noteOf: (ref: Element) => { html: string; lang: string } | undefined,
): string {
	const cellHtml = (cell: Element): string => {
		const ref = noteRef(cell);
		const source = trimBreaks(blockText(cell, ref, ctx));
		const note = ref ? noteOf(ref) : undefined;
		return note?.html
			? `${source}<div class="ctgt"${note.lang ? ` lang="${escapeAttr(note.lang)}"` : ""}>${note.html}</div>`
			: source;
	};
	let rows = "";
	let caption = "";
	let text = false;
	const visitRows = (parent: Element) => {
		for (let child = parent.firstChild; child; child = child.nextSibling) {
			if (child.nodeType !== 1) {
				continue;
			}
			const element = child as Element;
			const tag = tagOf(element);
			if (tag === "caption") {
				caption = `<caption>${cellHtml(element)}</caption>`;
			} else if (tag === "thead" || tag === "tbody" || tag === "tfoot") {
				visitRows(element);
			} else if (tag === "tr") {
				let cells = "";
				for (let c = element.firstChild; c; c = c.nextSibling) {
					if (c.nodeType !== 1) {
						continue;
					}
					const cell = c as Element;
					const cellTag = tagOf(cell);
					if (cellTag !== "td" && cellTag !== "th") {
						continue;
					}
					const span = ["colspan", "rowspan"]
						.map((name) => {
							const n = Number(cell.getAttribute(name));
							return n > 1 && n < 100 ? ` ${name}="${n}"` : "";
						})
						.join("");
					const html = cellHtml(cell);
					text ||= Boolean(plain(html));
					const align = (
						cell.getAttribute("align") ??
						(cell.getAttribute("style") ?? "").match(
							/text-align\s*:\s*(\w+)/,
						)?.[1] ??
						""
					).toLowerCase();
					const cls =
						align === "center" || align === "right" ? ` class="${align}"` : "";
					cells += `<${cellTag}${span}${cls}>${html}</${cellTag}>`;
				}
				rows += `<tr>${cells}</tr>`;
			}
		}
	};
	visitRows(table);
	return text ? `<table>${caption}${rows}</table>` : "";
}

/** A container's text as inline HTML, its paragraphs parted by line breaks. */
function blockText(
	element: Element,
	skip: Element | undefined,
	ctx: LinkContext,
): string {
	if (!hasBlockChild(element)) {
		return inlineHtml(element, skip, ctx);
	}
	const parts: string[] = [];
	let run: Node[] = [];
	const flush = () => {
		const html = inlineNodesHtml(run, skip, ctx);
		if (html) {
			parts.push(html);
		}
		run = [];
	};
	for (let child = element.firstChild; child; child = child.nextSibling) {
		if (isInlineNode(child)) {
			run.push(child);
		} else {
			flush();
			if (child.nodeType === 1) {
				const tag = tagOf(child as Element);
				if (tag === "ul" || tag === "ol") {
					for (const li of Array.from((child as Element).childNodes)) {
						if (li.nodeType === 1) {
							parts.push(`• ${blockText(li as Element, skip, ctx)}`);
						}
					}
				} else {
					const html = blockText(child as Element, skip, ctx);
					if (html) {
						parts.push(html);
					}
				}
			}
		}
	}
	flush();
	return parts.join("<br>");
}

/**
 * Pictures with what belongs to them: a caption right after a picture goes
 * with it (one in two languages stays a pair, placed right under it), and
 * a picture of a single letter before a paragraph starting with the rest of
 * the word is that paragraph's drop cap.
 */
function withFigures(blocks: Block[]): Block[] {
	const out: Block[] = [];
	for (let i = 0; i < blocks.length; i++) {
		const block = blocks[i] as Block;
		const next = blocks[i + 1];
		if (block.kind !== "image" || block.page) {
			out.push(block);
			continue;
		}
		// a letter as a picture, then the word's rest
		if (
			next &&
			(next.kind === "text" || next.kind === "pair") &&
			/^\W{0,2}\p{Lu}\W{0,2}$/u.test(block.alt.trim()) &&
			(block.width ?? 0) <= 240 &&
			(block.height ?? 0) <= 240 &&
			/^\W{0,3}\p{L}/u.test(
				plain(next.kind === "pair" ? next.source : next.html),
			)
		) {
			const em =
				Math.round(Math.min(5.5, Math.max(2, (block.height ?? 64) / 16)) * 10) /
				10;
			const src = block.src.startsWith("zip:")
				? `${IMAGE_START}${escapeAttr(block.src)}${IMAGE_END}`
				: escapeAttr(block.src);
			const img = `<img class="ii dc" src="${src}" alt="${escapeAttr(block.alt)}"${block.width && block.height ? ` width="${block.width}" height="${block.height}"` : ""} data-em="${em}">`;
			const anchors = [...(block.anchors ?? []), ...(next.anchors ?? [])];
			out.push(
				next.kind === "pair"
					? { ...next, anchors, source: img + next.source }
					: { ...next, anchors, html: img + next.html },
			);
			i += 1;
			continue;
		}
		if (next?.caption && next.kind === "text" && !next.footnote) {
			out.push({
				...block,
				captionHtml: next.html,
				anchors: [...(block.anchors ?? []), ...(next.anchors ?? [])],
			});
			i += 1;
			continue;
		}
		if (next?.caption && next.kind === "pair") {
			out.push(block, { ...next, cls: [...(next.cls ?? []), "cap"] });
			i += 1;
			continue;
		}
		if (block.title && !block.captionHtml) {
			out.push({ ...block, captionHtml: escapeHtml(block.title) });
			continue;
		}
		out.push(block);
	}
	return out;
}

/**
 * A fixed-layout book's pages as spreads: the pages that face each other
 * (by their page-spread properties, or else after a first page alone) in
 * one section, shown side by side on a wide screen.
 */
function spreads(sections: Section[], rtl: boolean): Section[] {
	const out: Section[] = [];
	let i = 0;
	const sideOf = (section: Section | undefined) => {
		const block = section?.blocks.find((b) => b.kind === "image");
		return block?.cls?.includes("spread-left")
			? "left"
			: block?.cls?.includes("spread-right")
				? "right"
				: "";
	};
	const first = rtl ? "right" : "left";
	const second = rtl ? "left" : "right";
	const anySides = sections.some((section) => sideOf(section));
	while (i < sections.length) {
		const one = sections[i] as Section;
		const two = sections[i + 1];
		const pairs = anySides
			? sideOf(one) === first && sideOf(two) === second
			: i > 0 && Boolean(two);
		const onlyImages = (s: Section | undefined) =>
			Boolean(s?.blocks.length) &&
			(s?.blocks.every((b) => b.kind === "image") ?? false);
		if (pairs && two && onlyImages(one) && onlyImages(two)) {
			const pageNumbers = [one.title, two.title].map(
				(t) => t.match(/^Page (\d+)$/)?.[1],
			);
			out.push({
				title:
					pageNumbers[0] && pageNumbers[1]
						? `Pages ${pageNumbers[0]}–${pageNumbers[1]}`
						: one.title || two.title,
				depth: 0,
				blocks: [...one.blocks, ...two.blocks],
			});
			i += 2;
		} else {
			out.push(one);
			i += 1;
		}
	}
	return out;
}

/**
 * Leaves out Project Gutenberg's header and licence: everything up to its
 * "*** START OF ..." line and from its "*** END OF ..." line. The book
 * itself is in the public domain; the reader is not Gutenberg's edition.
 */
function withoutGutenbergBoilerplate(sections: Section[]): void {
	const textOf = (block: Block) =>
		block.kind === "pair"
			? plain(block.source)
			: block.kind === "text"
				? plain(block.html)
				: "";
	const all = sections.flatMap((section) =>
		section.blocks.map((block) => ({ section, block })),
	);
	const start = all.findIndex(({ block }) =>
		/\*\*\*\s*START OF (THE|THIS) PROJECT GUTENBERG/i.test(textOf(block)),
	);
	const end = all.findIndex(({ block }) =>
		/\*\*\*\s*END OF (THE|THIS) PROJECT GUTENBERG/i.test(textOf(block)),
	);
	if (start < 0 && end < 0) {
		return;
	}
	const drop = new Set(
		all
			.filter((_, index) => index <= start || (end >= 0 && index >= end))
			.map(({ block }) => block),
	);
	for (const section of sections) {
		section.blocks = section.blocks.filter((block) => !drop.has(block));
	}
}

function splitAtHeadings(blocks: Block[]): Section[] {
	const sections: Section[] = [];
	for (const block of blocks) {
		const heading =
			(block.kind === "pair" || block.kind === "text") &&
			/^h[1-3]$/.test(block.tag)
				? plain(block.kind === "pair" ? block.source : block.html)
				: "";
		if (heading || sections.length === 0) {
			sections.push({ title: heading, depth: 0, blocks: [] });
		}
		sections.at(-1)?.blocks.push(block);
	}
	return sections;
}

const NOTE_TYPES = /\b(foot|end|rear)notes?\b|\bdoc-(foot|end)notes?\b/i;

/** The book's own note: by class, epub:type or role. */
function isFootnote(element: Element): boolean {
	const kinds = [
		element.getAttribute("class") ?? "",
		element.getAttribute("epub:type") ?? "",
		element.getAttribute("role") ?? "",
	].join(" ");
	return NOTE_TYPES.test(kinds) && !/bitextual/.test(kinds);
}

/**
 * A marker a note starts with, written as plain text in the running text
 * too: [1], [a], (3) or asterisks. Bare numbers are left alone: they are
 * too common to find reliably.
 */
const NOTE_MARKER = /^\s*(\[[^\]\s]{1,4}\]|\(\d{1,3}\)|\*{1,3})(?=\s)/;

const isNoteRef = (element: Element) =>
	(element.getAttribute("class") ?? "").includes("bitextual-note-ref");

function noteRefs(element: Element): Element[] {
	return isNoteRef(element)
		? [element]
		: Array.from(element.getElementsByTagName("a")).filter(isNoteRef);
}

function noteRef(element: Element): Element | undefined {
	return noteRefs(element)[0];
}

/** Marks of program code, as opposed to verse or a letter in a <pre>. */
const CODE =
	/\b(code|kbd|samp|highlight\w*|codehilite|sourcecode|language-\w+)\b/i;

function codeMarks(pre: Element): string {
	const parent = pre.parentNode as Element | null;
	return [
		pre.getAttribute("class") ?? "",
		parent?.nodeType === 1 ? (parent.getAttribute("class") ?? "") : "",
		...["code", "kbd", "samp"].filter(
			(tag) => pre.getElementsByTagName(tag).length > 0,
		),
	].join(" ");
}

/** A <pre>'s text, line by line, whichever way its lines are marked. */
function preText(element: Element): string {
	let text = "";
	const walk = (node: Node): void => {
		for (let child = node.firstChild; child; child = child.nextSibling) {
			if (child.nodeType === 3 || child.nodeType === 4) {
				text += child.nodeValue ?? "";
			} else if (child.nodeType === 1 && !isNoteRef(child as Element)) {
				const tag = tagOf(child as Element);
				if (tag === "br") {
					text += "\n";
					continue;
				}
				const block = /^(div|p|li|tr)$/.test(tag);
				if (block && text && !text.endsWith("\n")) {
					text += "\n";
				}
				walk(child);
				if (block && !text.endsWith("\n")) {
					text += "\n";
				}
			}
		}
	};
	walk(element);
	return text.replace(/^\s*\n|\s+$/g, "");
}

/**
 * The translation the link leads to is this element's, not that of a
 * paragraph, a reply or a run of loose text inside it.
 */
function ownsNoteRef(element: Element, ref: Element): boolean {
	if (!hasBlockChild(element)) {
		return true;
	}
	let top: Node = ref;
	while (top.parentNode && top.parentNode !== element) {
		top = top.parentNode;
		if (!isInlineNode(top)) {
			return false;
		}
	}
	// text of its own just before the link: that text's translation
	for (
		let node: Node | null = top === ref ? ref.previousSibling : top;
		node && isInlineNode(node);
		node = node.previousSibling
	) {
		if ((node.textContent ?? "").replace(/↔/gu, "").trim()) {
			return false;
		}
	}
	return BLOCK_TAGS.has(tagOf(element));
}

function isBr(node: Node): boolean {
	return (
		node.nodeType === 1 && (node as Element).tagName.toLowerCase() === "br"
	);
}

/** Line breaks at a paragraph's start or end only add space. */
function trimBreaks(html: string): string {
	return html.replace(/^(?:<br>)+|(?:<br>)+$/g, "");
}

function hasDoubleBreak(element: Element): boolean {
	let breaks = 0;
	for (let child = element.firstChild; child; child = child.nextSibling) {
		if (isBr(child)) {
			breaks += 1;
			if (breaks >= 2) {
				return true;
			}
		} else if (!isBlank(child)) {
			breaks = 0;
		}
	}
	return false;
}

function isBlank(node: Node): boolean {
	return (
		(node.nodeType === 3 || node.nodeType === 4) &&
		!(node.nodeValue ?? "").trim()
	);
}

/** Text, or an inline element holding no blocks: part of a paragraph. */
function isInlineNode(node: Node): boolean {
	if (node.nodeType === 3 || node.nodeType === 4) {
		return true;
	}
	if (node.nodeType !== 1) {
		return false;
	}
	const element = node as Element;
	const tag = tagOf(element);
	return (
		(INLINE_TAGS.has(tag) || tag === "br") &&
		!hasBlockChild(element) &&
		!isFootnote(element) &&
		!(element.getAttribute("class") ?? "").includes("pg-boilerplate")
	);
}

function hasBlockChild(element: Element): boolean {
	for (let child = element.firstChild; child; child = child.nextSibling) {
		if (child.nodeType === 1) {
			const tag = tagOf(child as Element);
			if (
				!INLINE_TAGS.has(tag) &&
				tag !== "br" &&
				tag !== "img" &&
				tag !== "image"
			) {
				return true;
			}
		}
	}
	return false;
}

/** The element's contents as safe inline HTML: emphasis kept, the rest as text. */
function inlineHtml(
	element: Element,
	skip?: Element,
	ctx?: LinkContext,
): string {
	const children: Node[] = [];
	for (let child = element.firstChild; child; child = child.nextSibling) {
		children.push(child);
	}
	return inlineNodesHtml(children, skip, ctx);
}

/** Text and inline elements, as in a paragraph: see inlineHtml. */
function inlineNodesHtml(
	nodes: Node[],
	skip?: Element,
	ctx?: LinkContext,
): string {
	let out = "";
	for (const child of nodes) {
		if (child === skip) {
			continue;
		}
		if (child.nodeType === 3 || child.nodeType === 4) {
			out += escapeHtml(child.nodeValue ?? "");
			continue;
		}
		if (child.nodeType !== 1) {
			continue;
		}
		const element = child as Element;
		const tag = tagOf(element);
		if (tag === "br") {
			out += "<br>";
			continue;
		}
		const cls = element.getAttribute("class") ?? "";
		if (cls.includes("bitextual-note-ref")) {
			continue; // its translation is shown beside the text
		}
		if (cls.includes("bitextual-backlink")) {
			continue; // the reader has its own
		}
		if (cls.includes("bitextual-paragraph-break")) {
			out += PARAGRAPH_BREAK;
			continue;
		}
		if (tag === "img" || tag === "image") {
			out += ctx?.inline?.get(element) ?? "";
			continue;
		}
		if (tag === "math") {
			out += mathHtml(element);
			continue;
		}
		if (tag === "svg" || tag === "script" || tag === "style") {
			continue;
		}
		const inner = inlineHtml(element, skip, ctx);
		// a button that leads nowhere here, hidden in the book
		if (
			/\bghost\b/.test(cls) &&
			(/\bnav-btn\b/.test(cls) ||
				element.getAttribute("aria-hidden") === "true")
		) {
			continue;
		}
		if (tag === "a") {
			out += linkHtml(element, inner, ctx);
			continue;
		}
		// what the reader keeps of a span: its language and direction, a
		// line number, an indented line of verse, the book's formatting
		let attributes = "";
		const lang = langAttribute(element);
		if (lang && /^[A-Za-z0-9-]{1,24}$/.test(lang)) {
			attributes += ` lang="${lang}"`;
		}
		const dir = dirAttribute(element) || (tag === "bdo" ? "ltr" : "");
		if (dir) {
			attributes += ` dir="${dir}"`;
		}
		const classes: string[] = [];
		if (cls && /\b(lnum|linenum|line-?num(ber)?|linenumber)\b/i.test(cls)) {
			classes.push("lnum");
		} else if (cls && ctx?.styles) {
			classes.push(...inlineStyles(element, ctx.styles));
			if (ctx.verse) {
				const indent = verseIndent(element, ctx.styles);
				if (indent > 0) {
					classes.push(`vi${indent}`);
				}
			}
		}
		if (classes.length > 0) {
			attributes += ` class="${classes.join(" ")}"`;
		}
		if (KEEP_INLINE.has(tag)) {
			out += `<${tag}${attributes}>${inner}</${tag}>`;
		} else if (attributes) {
			out += `<span${attributes}>${inner}</span>`;
		} else {
			out += inner;
		}
	}
	return out
		.replace(/\s+/g, " ")
		.replace(/\s*<br>\s*/g, "<br>")
		.trim();
}

/** A link that is only an arrow or another symbol, such as a comment's ↑ → ⏮ ⏭. */
const SYMBOL_LINK = /^[^\p{L}\p{N}\p{P}\s]{1,3}$/u;

/** A paragraph break within one passage's translation. */
const PARAGRAPH_BREAK = '<span class="pb"> <span>/</span> </span>';

const LINK_START = "\uE000";
const LINK_END = "\uE001";

/**
 * A link inside the book becomes a marker, swapped for the reader's own
 * anchor once every block has one; web links are kept as they are.
 */
function linkHtml(element: Element, inner: string, ctx?: LinkContext): string {
	const href = (element.getAttribute("href") ?? "").trim();
	if (!ctx || !href || !inner) {
		return inner;
	}
	if (/^https?:\/\//i.test(href)) {
		return `<a href="${escapeAttr(href)}" rel="noopener noreferrer">${inner}</a>`;
	}
	if (/^[a-z][a-z0-9+.-]*:/i.test(href)) {
		return inner;
	}
	const [file = "", fragment = ""] = href.split("#");
	let path = ctx.base;
	try {
		path = file ? resolve(ctx.base, file) : ctx.base;
	} catch {
		return inner;
	}
	ctx.keys.push(fragment ? `${path}#${fragment}` : path);
	return `<a href="${LINK_START}${ctx.keys.length - 1}${LINK_END}">${inner}</a>`;
}

/** A picture kept in a paragraph's text, until it's embedded. */
const IMAGE_START = "\uE002";
const IMAGE_END = "\uE003";

/** A placeholder "zip:<path>" for the image, embedded later. */
function imageRef(element: Element, base: string): string | undefined {
	const href =
		element.getAttribute("src") ??
		element.getAttribute("xlink:href") ??
		element.getAttribute("href") ??
		"";
	if (!href || href.startsWith("data:")) {
		return href || undefined;
	}
	return `zip:${resolve(base, href)}`;
}

const IMAGE_TYPES: Record<string, string> = {
	jpg: "image/jpeg",
	jpeg: "image/jpeg",
	png: "image/png",
	gif: "image/gif",
	svg: "image/svg+xml",
	webp: "image/webp",
};

/**
 * Replaces "zip:" image placeholders, of figures and of pictures in the
 * text, with data: addresses: large pictures made smaller where a resizer is
 * given; missing ones, and ones still too large, left out.
 */
async function embedImages(
	sections: Section[],
	zip: JSZip,
	pictures: Map<
		string,
		{ bytes?: Uint8Array; width?: number; height?: number }
	>,
	resizeImage?: ResizeImage,
): Promise<void> {
	const cache = new Map<string, string | undefined>();
	const dataUrl = async (path: string) => {
		if (!cache.has(path)) {
			const known = pictures.get(path);
			let bytes = known?.bytes ?? (await zip.file(path)?.async("uint8array"));
			let type = IMAGE_TYPES[path.split(".").pop()?.toLowerCase() ?? ""];
			const long = Math.max(known?.width ?? 0, known?.height ?? 0);
			if (
				bytes &&
				type &&
				resizeImage &&
				type !== "image/svg+xml" &&
				type !== "image/gif" &&
				(long > RESIZE_SIDE || bytes.length > RESIZE_BYTES)
			) {
				try {
					const smaller = await resizeImage(bytes, type, RESIZE_SIDE);
					if (smaller && smaller.bytes.length < bytes.length) {
						bytes = smaller.bytes;
						type = smaller.type;
					}
				} catch {
					// kept as it is
				}
			}
			cache.set(
				path,
				bytes && type && bytes.length <= MAX_IMAGE_BYTES
					? `data:${type};base64,${toBase64(bytes)}`
					: undefined,
			);
		}
		return cache.get(path);
	};
	const inText = new RegExp(
		`<img class="ii[^"]*" src="${IMAGE_START}zip:([^${IMAGE_END}]*)${IMAGE_END}"[^>]*>`,
		"g",
	);
	const embedText = async (html: string) => {
		if (!html.includes(IMAGE_START)) {
			return html;
		}
		const paths = [...html.matchAll(inText)].map((m) => m[1] ?? "");
		for (const path of paths) {
			await dataUrl(unescapeAttr(path));
		}
		return html
			.replace(inText, (tag, path: string) => {
				const src = cache.get(unescapeAttr(path));
				return src
					? tag.replace(`${IMAGE_START}zip:${path}${IMAGE_END}`, src)
					: "";
			})
			.replace(
				new RegExp(`${IMAGE_START}([^${IMAGE_END}]*)${IMAGE_END}`, "g"),
				"$1",
			);
	};
	for (const section of sections) {
		const kept: Block[] = [];
		for (const block of section.blocks) {
			if (block.kind === "pair") {
				kept.push({ ...block, source: await embedText(block.source) });
				continue;
			}
			if (block.kind === "text") {
				kept.push({ ...block, html: await embedText(block.html) });
				continue;
			}
			if (block.kind !== "image") {
				kept.push(block);
				continue;
			}
			const withCaption = block.captionHtml
				? { ...block, captionHtml: await embedText(block.captionHtml) }
				: block;
			if (!block.src.startsWith("zip:")) {
				kept.push(withCaption);
				continue;
			}
			const src = await dataUrl(block.src.slice(4));
			if (src) {
				kept.push({ ...withCaption, src });
			}
		}
		section.blocks = kept;
	}
}

function unescapeAttr(text: string): string {
	return text
		.replaceAll("&quot;", '"')
		.replaceAll("&lt;", "<")
		.replaceAll("&gt;", ">")
		.replaceAll("&amp;", "&");
}

/** Bytes as base64, in the browser and in Node alike. */
function toBase64(bytes: Uint8Array): string {
	const node = (
		globalThis as {
			Buffer?: { from(b: Uint8Array): { toString(e: string): string } };
		}
	).Buffer;
	if (node) {
		return node.from(bytes).toString("base64");
	}
	let binary = "";
	for (let i = 0; i < bytes.length; i += 0x8000) {
		binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
	}
	return btoa(binary);
}

function plain(html: string): string {
	return html
		.replace(/<[^>]+>/g, "")
		.replace(/&[a-z#0-9]+;/gi, " ")
		.replace(/\s+/g, " ")
		.trim();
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

// A path inside the EPUB, from a link written as a URL ("Capitulo%201.xhtml").
function resolve(base: string, href: string): string {
	const parts = base.split("/").slice(0, -1);
	let decoded = href;
	try {
		decoded = decodeURIComponent(href);
	} catch {
		// a stray "%": use it as written
	}
	for (const part of decoded.split("/")) {
		if (part === "..") {
			parts.pop();
		} else if (part && part !== ".") {
			parts.push(part);
		}
	}
	return parts.join("/");
}

const LANGUAGE_NAMES: Record<string, string> = {
	en: "English",
	eng: "English",
	fr: "French",
	fra: "French",
	es: "Spanish",
	spa: "Spanish",
	de: "German",
	deu: "German",
	it: "Italian",
	ita: "Italian",
	pt: "Portuguese",
	por: "Portuguese",
	nl: "Dutch",
	nld: "Dutch",
	ru: "Russian",
	rus: "Russian",
	ja: "Japanese",
	jpn: "Japanese",
	zh: "Chinese",
	cmn: "Chinese",
	tr: "Turkish",
	tur: "Turkish",
	pl: "Polish",
	pol: "Polish",
	sv: "Swedish",
	swe: "Swedish",
	ar: "Arabic",
	ara: "Arabic",
	he: "Hebrew",
	heb: "Hebrew",
	fa: "Persian",
	fas: "Persian",
	ur: "Urdu",
	ko: "Korean",
	kor: "Korean",
	el: "Greek",
	ell: "Greek",
	hi: "Hindi",
	uk: "Ukrainian",
	cs: "Czech",
};

function languageName(code: string): string {
	const key = code.toLowerCase().split("-")[0] ?? "";
	return LANGUAGE_NAMES[key] ?? code;
}

/** A list item's text: its marker (the list's own numbering) kept. */
function listHtml(block: Block, html: string): string {
	if (!block.list) {
		return html;
	}
	const mark = block.list.mark;
	if (!mark || mark.type === "none") {
		// a list's further paragraph, or a list without markers
		return `<div class="lst">${html}</div>`;
	}
	if (mark.ordered) {
		const type = /^[aAiI1]$/.test(mark.type) ? ` type="${mark.type}"` : "";
		return `<ol class="lst" start="${mark.n}"${type}><li>${html}</li></ol>`;
	}
	return `<ul class="lst"><li>${html}</li></ul>`;
}

function renderHtml(book: {
	plain?: boolean;
	title: string;
	author: string;
	sourceLang: string;
	targetLang: string;
	machine: boolean;
	sections: Section[];
	links?: string[];
	banner?: { text: string; href: string };
	fixed?: boolean;
	pagesRtl?: boolean;
	targetTitle?: string | undefined;
}): string {
	const htmlOf = (block: Block) =>
		block.kind === "pair"
			? block.source
			: block.kind === "text" || block.kind === "table"
				? block.html
				: "";
	// Every block's id, then where each in-book link lands.
	const blockIds = new Map<Block, string>();
	const anchorIds = new Map<string, string>();
	let counter = 0;
	for (const section of book.sections) {
		for (const block of section.blocks) {
			const id =
				block.kind === "pair"
					? `p${++counter}`
					: `${block.kind === "image" ? "f" : block.kind === "table" ? "t" : "s"}${blockIds.size + 1}`;
			blockIds.set(block, id);
			for (const anchor of block.anchors ?? []) {
				if (!anchorIds.has(anchor)) {
					anchorIds.set(anchor, id);
				}
			}
		}
	}
	// Plain-text markers ("[1]" in the running text, a note starting "[1]"
	// soon after) become links to the note.
	const plainRefs = new Map<Block, Map<string, string>>();
	for (const section of book.sections) {
		section.blocks.forEach((block, index) => {
			if (!block.footnote || !htmlOf(block)) {
				return;
			}
			const marker = plain(htmlOf(block)).match(NOTE_MARKER)?.[1];
			if (!marker) {
				return;
			}
			for (let back = index - 1; back >= 0 && back >= index - 30; back--) {
				const before = section.blocks[back];
				if (!before || before.footnote || !htmlOf(before)) {
					continue;
				}
				const html = htmlOf(before);
				if (html.includes(escapeHtml(marker))) {
					const refs = plainRefs.get(before) ?? new Map<string, string>();
					if (!refs.has(marker)) {
						refs.set(marker, blockIds.get(block) ?? "");
						plainRefs.set(before, refs);
					}
					return;
				}
			}
		});
	}
	const footnoteIds = new Set(
		book.sections.flatMap((section) =>
			section.blocks
				.filter((block) => block.footnote)
				.map((block) => blockIds.get(block) ?? ""),
		),
	);
	// The first reference to each note, for its way back.
	const backRefs = new Map<string, string>();
	let refCounter = 0;
	const refLink = (noteId: string, inner: string) => {
		const refId = `r${++refCounter}`;
		if (!backRefs.has(noteId)) {
			backRefs.set(noteId, refId);
		}
		return `<a class="fnref" id="${refId}" href="#${noteId}">${inner}</a>`;
	};
	const withPlainRefs = (block: Block, html: string) => {
		let out = html;
		for (const [marker, noteId] of plainRefs.get(block) ?? []) {
			const escaped = escapeHtml(marker);
			const at = out.indexOf(escaped);
			if (at >= 0) {
				out = `${out.slice(0, at)}${refLink(noteId, escaped)}${out.slice(at + escaped.length)}`;
			}
		}
		return out;
	};
	const links = book.links ?? [];
	const markers = new RegExp(
		`<a href="${LINK_START}(\\d+)${LINK_END}">(.*?)</a>`,
		"gs",
	);
	const fixLinks = (html: string) =>
		html.replace(markers, (_, n: string, inner: string) => {
			const id = anchorIds.get(links[Number(n)] ?? "");
			if (!id) {
				return inner;
			}
			// a marker, not a sentence such as "see page 172"
			return footnoteIds.has(id) &&
				/^[[(]?[\p{L}\p{N}*†‡✻]{1,4}[\])]?\.?$/u.test(plain(inner).trim())
				? refLink(id, inner)
				: `<a class="inlink${SYMBOL_LINK.test(plain(inner).trim()) ? " sym" : ""}" href="#${id}">${inner}</a>`;
		});
	// Bodies first, so every reference is known before its note is written.
	const bodies = new Map<Block, string>();
	for (const section of book.sections) {
		for (const block of section.blocks) {
			const html = htmlOf(block);
			if (html) {
				bodies.set(block, fixLinks(withPlainRefs(block, html)));
			}
		}
	}
	const backLink = (id: string) => {
		const ref = backRefs.get(id);
		return ref
			? ` <a class="fnback" href="#${ref}" aria-label="Back to the text">↩︎</a>`
			: "";
	};
	// A published translation with some notes machine-translated: say which.
	const allPairs = book.sections.flatMap((section) =>
		section.blocks.filter((block) => block.kind === "pair" && block.target),
	) as Array<Extract<Block, { kind: "pair" }>>;
	const machinePairs = allPairs.filter((block) => block.machine).length;
	const mixed = machinePairs > 0 && machinePairs < allPairs.length;
	let pairIndex = 0;
	const rtl = isRtl(book.sourceLang);
	const targetDir = isRtl(book.targetLang)
		? ' dir="rtl"'
		: rtl
			? ' dir="ltr"'
			: "";
	const sectionsHtml = book.sections
		.map((section, index) => {
			const items = section.blocks.map((block) => {
				const id = blockIds.get(block) ?? "";
				// what a block keeps of the book: classes, language, direction
				const cls = (block.cls ?? [])
					.filter((c) => !c.startsWith("spread-"))
					.map((c) => ` ${c}`)
					.join("");
				const langDir = `${block.lang ? ` lang="${escapeAttr(block.lang)}"` : ""}${block.dir ? ` dir="${block.dir}"` : ""}`;
				if (block.kind === "image") {
					const size =
						block.width && block.height
							? ` width="${block.width}" height="${block.height}"`
							: "";
					const kind = `${block.svg ? " svg" : ""}${block.page ? " fxp" : ""}`;
					const caption = block.captionHtml
						? `<figcaption class="solo">${block.captionHtml}</figcaption>`
						: "";
					return `<figure class="img${kind}" id="${id}"><img src="${escapeAttr(block.src)}" alt="${escapeAttr(block.alt)}"${size} loading="lazy">${caption}</figure>`;
				}
				if (block.kind === "rule") {
					return `<hr class="brk" id="${id}">`;
				}
				if (block.kind === "table") {
					return `<div class="solo tbl${block.footnote ? " fn" : ""}${cls}" id="${id}"${langDir}>${bodies.get(block) ?? ""}</div>`;
				}
				const listed = (html: string) => listHtml(block, html);
				const listCls = block.list
					? ` li ld${Math.min(4, block.list.depth)}`
					: "";
				if (block.kind === "text") {
					if (block.footnote) {
						return `<aside class="fn solo${cls}" id="${id}"${langDir}>${listed(bodies.get(block) ?? "")}${backLink(id)}</aside>`;
					}
					// a list may not be inside a <p>: browsers would close it first
					const tag = block.list ? "div" : block.tag;
					return `<${tag} class="solo${cls}${listCls}" id="${id}"${langDir}>${listed(bodies.get(block) ?? "")}</${tag}>`;
				}
				pairIndex += 1;
				const heading = block.footnote
					? " fn"
					: block.tag !== "p"
						? ` heading ${block.tag}`
						: "";
				const target = block.target
					? `<div class="tgt${mixed && block.machine ? " mt" : ""}" lang="${escapeAttr(book.targetLang)}"${targetDir}>${listed(block.target)}</div>`
					: `<div class="tgt none"></div>`;
				return `<div class="pair${heading}${cls}${listCls}" id="p${pairIndex}"><div class="src" lang="${escapeAttr(block.lang ?? book.sourceLang)}"${block.dir ? ` dir="${block.dir}"` : ""}>${listed(bodies.get(block) ?? "")}${block.footnote ? backLink(`p${pairIndex}`) : ""}</div>${target}</div>`;
			});
			return `<section class="chapter" id="c${index + 1}" data-title="${escapeAttr(section.title || `Part ${index + 1}`)}">\n${inBlocks(items)}\n</section>`;
		})
		.join("\n");
	const tocHtml = book.sections
		.map(
			(section, index) =>
				`<li class="d${section.depth}"><a href="#c${index + 1}">${escapeHtml(section.title || `Part ${index + 1}`)}</a></li>`,
		)
		.join("");
	const languages = [book.sourceLang, book.targetLang]
		.filter(Boolean)
		.map(languageName)
		.join(" → ");
	return `<!DOCTYPE html>
<html lang="${escapeAttr(book.sourceLang || "en")}" data-theme="auto" data-source-code="${escapeAttr(book.sourceLang)}" data-source-language="${escapeAttr(languageName(book.sourceLang))}" data-target-language="${escapeAttr(languageName(book.targetLang))}" data-target-code="${escapeAttr(book.targetLang)}"${book.targetTitle ? ` data-target-title="${escapeAttr(book.targetTitle)}"` : ""}${book.plain ? " data-plain" : ""}${rtl ? ' dir="rtl"' : ""}${book.fixed ? ` data-fxl${book.pagesRtl ? " data-fxl-rtl" : ""}` : ""} data-ps>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="color-scheme" content="dark light">
<meta name="generator" content="bitextual-epub">
<title>${escapeHtml(book.title)}</title>
<style>${READER_CSS}</style>
</head>
<body class="layout-side">
<div id="progress"><div></div></div>
<header class="bar" dir="ltr">
<button id="toc-toggle" title="Contents (T)" aria-label="Contents">☰</button>
<div class="bar-title">${escapeHtml(book.title)}</div>
<input id="search" type="search" placeholder="Search" aria-label="Search both languages">
<span id="search-count"></span>
<div class="seg" role="group" aria-label="Layout">
<button data-layout="side" title="Side by side">Side</button><button data-layout="alt" title="Alternating">Alternate</button><button data-layout="reveal" title="Tap a paragraph to reveal its translation (R)">Reveal</button><button data-layout="facing" title="Facing pages: original left, translation right">Facing</button>
</div>
<button id="breaks" title="Paragraph breaks in translations (P)" aria-label="Paragraph breaks in translations">¶</button>
<button id="define" title="Definitions: off (D)" aria-label="Definitions" aria-pressed="false"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12.87 15.07l-2.54-2.51.03-.03c1.74-1.94 2.98-4.17 3.71-6.53H17V4h-7V2H8v2H1v1.99h11.17C11.5 7.92 10.44 9.75 9 11.35 8.07 10.32 7.3 9.19 6.69 8h-2c.73 1.63 1.73 3.17 2.98 4.56l-5.09 5.02L4 19l5-5 3.11 3.11.76-2.04zM18.5 10h-2L12 22h2l1.12-3h4.75L21 22h2l-4.5-12zm-2.62 7l1.62-4.33L19.12 17h-3.24z"/></svg></button><button id="lookup-settings" title="Definitions and translations: settings" aria-label="Definitions and translations: settings">⚙︎</button>
<button id="text-settings" title="Text: size, font, spacing, theme" aria-label="Text settings" aria-expanded="false">Aa</button>
</header>
<nav id="toc" aria-label="Contents"${rtl ? ' dir="rtl"' : ""}><div class="toc-head">Contents</div><ol>${tocHtml}</ol></nav>
<main>
<div class="titlepage">
${book.banner ? `<a class="banner" href="${escapeAttr(book.banner.href)}">${escapeHtml(book.banner.text)}</a>` : ""}
<h1>${escapeHtml(book.title)}</h1>
${book.author ? `<p class="author">${escapeHtml(book.author)}</p>` : ""}
${languages ? `<p class="langs">${escapeHtml(languages)}</p>` : ""}
${
	mixed
		? `<p class="mt-note">Published translation; passages it lacks are machine-translated<span class="mt-marked"> and marked <span class="mt-tag">MT</span></span>.</p>`
		: book.machine
			? `<p class="mt-note">The translation is machine-made: a reading aid, not a published translation.</p>`
			: ""
}
<p class="made-with">Made with <a href="${SITE}">bitextual-epub</a></p>
</div>
${sectionsHtml}
<div class="chapter-nav"><button id="prev-ch">← Previous chapter</button><button id="next-ch">Next chapter →</button></div>
<footer>Made with <a href="https://github.com/anaxonda/bitextual-epub">bitextual-epub</a></footer>
</main>
<script>${READER_SCRIPT}</script>
</body>
</html>
`;
}
