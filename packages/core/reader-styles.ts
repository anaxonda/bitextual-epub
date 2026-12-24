// The book's own formatting, kept as a few of the reader's own classes
// ("publisher styles"): the book's style sheets are read for the classes its
// pages use, and a class that centres, indents, sets small capitals and so on
// becomes the matching reader class (.ps-center, .ps-sc, ...). No style from
// the book reaches the page, so nothing in it can break the reader or its
// security policy, and the reader can turn them all off at once.

import type { Element } from "@xmldom/xmldom";

export {
	blockStyles,
	inlineStyles,
	parseStyleSheets,
	type StyleMap,
	sceneGaps,
	verseIndent,
};

/** What a class (or an inline style) does that the reader keeps. */
type Look = {
	italic?: boolean;
	bold?: boolean;
	smallCaps?: boolean;
	upper?: boolean;
	align?: "center" | "right";
	indent?: boolean;
	/** a margin on the left, in em */
	left?: number;
	/** space above and below, in em: how some books set a scene apart */
	above?: number;
	below?: number;
	size?: "small" | "large";
	/** a drop cap: the class's ::first-letter, or a big floated letter */
	dropCap?: boolean;
	floatLetter?: boolean;
};

type StyleMap = Map<string, Look>;

/** More space than this (in em) between two paragraphs: a new scene. */
const SCENE_GAP = 1.4;

/** Every simple ".class" or "tag.class" rule in the style sheets. */
function parseStyleSheets(sheets: string[]): StyleMap {
	const map: StyleMap = new Map();
	for (const sheet of sheets) {
		for (const [selectors, body] of rules(
			sheet.replace(/\/\*[\s\S]*?\*\//g, ""),
		)) {
			const look = lookOf(body);
			for (const selector of selectors.split(",")) {
				const match = selector
					.trim()
					.match(/^[a-z0-9]*\.([\w-]+)(::?first-letter)?$/i);
				if (!match?.[1]) {
					continue;
				}
				const name = match[1];
				const before = map.get(name) ?? {};
				if (match[2]) {
					if (/float\s*:\s*left/i.test(body) || (sizeOf(body) ?? 0) >= 1.6) {
						map.set(name, { ...before, dropCap: true });
					}
					continue;
				}
				map.set(name, { ...before, ...look });
			}
		}
	}
	return map;
}

/** The rules of a style sheet, with those inside @media and @supports. */
function rules(css: string): Array<[string, string]> {
	const out: Array<[string, string]> = [];
	let i = 0;
	while (i < css.length) {
		const open = css.indexOf("{", i);
		if (open < 0) {
			break;
		}
		let head = css.slice(i, open).trim();
		// statements such as @charset and @import end at a semicolon
		while (head.startsWith("@") && head.includes(";")) {
			head = head.slice(head.indexOf(";") + 1).trim();
		}
		let depth = 1;
		let j = open + 1;
		while (j < css.length && depth > 0) {
			if (css[j] === "{") {
				depth += 1;
			} else if (css[j] === "}") {
				depth -= 1;
			}
			j += 1;
		}
		const body = css.slice(open + 1, j - 1);
		if (/^@(media|supports)\b/i.test(head)) {
			out.push(...rules(body));
		} else if (!head.startsWith("@")) {
			out.push([head, body]);
		}
		i = j;
	}
	return out;
}

/** A length in em, from em, rem, %, px or pt (16 px to the em). */
function ems(value: string): number | undefined {
	const match = value.trim().match(/^(-?[\d.]+)(em|rem|%|px|pt|ex)?$/i);
	if (!match) {
		return undefined;
	}
	const n = Number(match[1]);
	switch ((match[2] ?? "").toLowerCase()) {
		case "em":
		case "rem":
			return n;
		case "ex":
			return n / 2;
		case "%":
			// of the line: a rough guess, the text being about 35em wide
			return (n / 100) * 35;
		case "px":
			return n / 16;
		case "pt":
			return n / 12;
		default:
			return n === 0 ? 0 : undefined;
	}
}

function sizeOf(body: string): number | undefined {
	const value = declarations(body).get("font-size");
	if (!value) {
		return undefined;
	}
	const named: Record<string, number> = {
		"xx-small": 0.6,
		"x-small": 0.7,
		small: 0.85,
		smaller: 0.85,
		medium: 1,
		large: 1.2,
		larger: 1.2,
		"x-large": 1.5,
		"xx-large": 2,
	};
	if (value in named) {
		return named[value];
	}
	const match = value.match(/^([\d.]+)(em|rem|%)$/);
	if (match) {
		return Number(match[1]) / (match[2] === "%" ? 100 : 1);
	}
	return undefined;
}

function declarations(body: string): Map<string, string> {
	const out = new Map<string, string>();
	for (const part of body.split(";")) {
		const colon = part.indexOf(":");
		if (colon > 0) {
			out.set(
				part.slice(0, colon).trim().toLowerCase(),
				part
					.slice(colon + 1)
					.replace(/!important/i, "")
					.trim()
					.toLowerCase(),
			);
		}
	}
	return out;
}

function lookOf(body: string): Look {
	const d = declarations(body);
	const look: Look = {};
	const style = d.get("font-style") ?? "";
	if (style === "italic" || style === "oblique") {
		look.italic = true;
	}
	const weight = d.get("font-weight") ?? "";
	if (/^(bold|bolder|[6-9]00)$/.test(weight)) {
		look.bold = true;
	}
	if (
		/small-caps/.test(d.get("font-variant") ?? "") ||
		/small-caps/.test(d.get("font-variant-caps") ?? "")
	) {
		look.smallCaps = true;
	}
	if (d.get("text-transform") === "uppercase") {
		look.upper = true;
	}
	const align = d.get("text-align");
	if (align === "center") {
		look.align = "center";
	} else if (align === "right" || align === "end") {
		look.align = "right";
	}
	const indent = ems(d.get("text-indent") ?? "");
	if (indent !== undefined && indent > 0.3) {
		look.indent = true;
	}
	const margin = d.get("margin") ? (d.get("margin") ?? "").split(/\s+/) : [];
	const leftValue =
		d.get("margin-left") ??
		d.get("padding-left") ??
		(margin.length === 4 ? margin[3] : margin.length >= 2 ? margin[1] : "") ??
		"";
	const left = ems(leftValue);
	if (left !== undefined && left >= 0.8) {
		look.left = left;
	}
	// margin and padding: one value for all sides, or the first and third
	const space = (side: "top" | "bottom") => {
		const of = (name: "margin" | "padding") => {
			const all = d.get(name) ? (d.get(name) ?? "").split(/\s+/) : [];
			const short = side === "top" ? all[0] : (all[2] ?? all[0]);
			return ems(d.get(`${name}-${side}`) ?? short ?? "") ?? 0;
		};
		return of("margin") + of("padding");
	};
	const above = space("top");
	const below = space("bottom");
	if (above >= SCENE_GAP) {
		look.above = above;
	}
	if (below >= SCENE_GAP) {
		look.below = below;
	}
	const size = sizeOf(body);
	if (size !== undefined && size < 0.92) {
		look.size = "small";
	} else if (size !== undefined && size > 1.15 && size < 1.6) {
		look.size = "large";
	}
	if (/left/.test(d.get("float") ?? "") && size !== undefined && size >= 1.6) {
		look.floatLetter = true;
	}
	return look;
}

/** The looks of an element: from its classes, then its style attribute. */
function looksOf(element: Element, styles: StyleMap): Look {
	let look: Look = {};
	for (const name of (element.getAttribute("class") ?? "").split(/\s+/)) {
		const found = name ? styles.get(name) : undefined;
		if (found) {
			look = { ...look, ...found };
		}
	}
	const inline = element.getAttribute("style");
	if (inline) {
		look = { ...look, ...lookOf(inline) };
	}
	return look;
}

/** Reader classes for a paragraph or a heading (and what holds it). */
function blockStyles(element: Element, styles: StyleMap): string[] {
	const look = looksOf(element, styles);
	const out: string[] = [];
	if (look.italic) out.push("ps-i");
	if (look.bold) out.push("ps-b");
	if (look.smallCaps) out.push("ps-sc");
	if (look.upper) out.push("ps-uc");
	if (look.align === "center") out.push("ps-center");
	if (look.align === "right") out.push("ps-right");
	if (look.indent) out.push("ps-ti");
	if (look.left)
		out.push(`ps-ml${Math.min(4, Math.max(1, Math.round(look.left)))}`);
	if (look.size === "small") out.push("ps-sm");
	if (look.size === "large") out.push("ps-lg");
	if (look.dropCap) out.push("ps-dc");
	return out;
}

/** Whether a paragraph stands well apart from the one before it, or the one after. */
function sceneGaps(
	element: Element,
	styles: StyleMap,
): { above: boolean; below: boolean } {
	const look = looksOf(element, styles);
	return { above: Boolean(look.above), below: Boolean(look.below) };
}

/** Reader classes for a span within a paragraph. */
function inlineStyles(element: Element, styles: StyleMap): string[] {
	const look = looksOf(element, styles);
	const out: string[] = [];
	if (look.italic) out.push("ps-i");
	if (look.bold) out.push("ps-b");
	if (look.smallCaps) out.push("ps-sc");
	if (look.upper) out.push("ps-uc");
	if (look.size === "small") out.push("ps-sm");
	if (look.size === "large") out.push("ps-lg");
	if (look.floatLetter) out.push("ps-dcs");
	return out;
}

/**
 * How far a line of verse is indented, in em (0: not): from classes named
 * as indents ("i2", "indent3", "ind1") or from the book's margins for them.
 */
function verseIndent(element: Element, styles: StyleMap): number {
	for (const name of (element.getAttribute("class") ?? "").split(/\s+/)) {
		const match = name.match(
			/^(?:i|in|ind|indent|ident|ml|verse-indent-?)(\d{1,2})$/i,
		);
		if (match) {
			return Math.min(8, Number(match[1]));
		}
	}
	const left = looksOf(element, styles).left;
	if (left) {
		return Math.min(8, Math.max(1, Math.round(left)));
	}
	return /\bindent\b/i.test(element.getAttribute("class") ?? "") ? 2 : 0;
}
