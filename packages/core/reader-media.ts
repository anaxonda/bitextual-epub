// Pictures, drawings and formulas for the HTML reader (see reader.ts): an
// image's size read from its first bytes, SVG drawings made safe to show,
// and MathML kept to the elements and attributes that only draw formulas.

import type { Element, Node } from "@xmldom/xmldom";

export { imageSize, mathHtml, svgDataUrl, svgSize };

/** Width and height in pixels from a PNG, GIF, JPEG or WebP header. */
function imageSize(
	bytes: Uint8Array,
): { width: number; height: number } | undefined {
	const at = (i: number) => bytes[i] ?? 0;
	const be16 = (i: number) => (at(i) << 8) | at(i + 1);
	const le16 = (i: number) => at(i) | (at(i + 1) << 8);
	const be32 = (i: number) => be16(i) * 65536 + be16(i + 2);
	const size = (width: number, height: number) =>
		width > 0 && height > 0 ? { width, height } : undefined;
	// PNG: the IHDR chunk comes first
	if (at(0) === 0x89 && at(1) === 0x50 && at(2) === 0x4e && at(3) === 0x47) {
		return size(be32(16), be32(20));
	}
	// GIF
	if (at(0) === 0x47 && at(1) === 0x49 && at(2) === 0x46) {
		return size(le16(6), le16(8));
	}
	// JPEG: the first start-of-frame marker
	if (at(0) === 0xff && at(1) === 0xd8) {
		let i = 2;
		while (i + 9 < bytes.length) {
			if (at(i) !== 0xff) {
				i += 1;
				continue;
			}
			const marker = at(i + 1);
			if (marker === 0xff) {
				i += 1;
				continue;
			}
			if (
				marker === 0xd8 ||
				marker === 0x01 ||
				(marker >= 0xd0 && marker <= 0xd7)
			) {
				i += 2;
				continue;
			}
			if (
				marker >= 0xc0 &&
				marker <= 0xcf &&
				marker !== 0xc4 &&
				marker !== 0xc8 &&
				marker !== 0xcc
			) {
				return size(be16(i + 7), be16(i + 5));
			}
			i += 2 + be16(i + 2);
		}
		return undefined;
	}
	// WebP
	if (
		at(0) === 0x52 &&
		at(1) === 0x49 &&
		at(8) === 0x57 &&
		at(9) === 0x45 &&
		at(10) === 0x42
	) {
		const kind = String.fromCharCode(at(12), at(13), at(14), at(15));
		if (kind === "VP8X") {
			return size(
				1 + (at(24) | (at(25) << 8) | (at(26) << 16)),
				1 + (at(27) | (at(28) << 8) | (at(29) << 16)),
			);
		}
		if (kind === "VP8L") {
			const bits = at(21) | (at(22) << 8) | (at(23) << 16) | (at(24) << 24);
			return size(1 + (bits & 0x3fff), 1 + ((bits >> 14) & 0x3fff));
		}
		if (kind === "VP8 ") {
			return size(le16(26) & 0x3fff, le16(28) & 0x3fff);
		}
	}
	return undefined;
}

/** An SVG's size in pixels, from its width and height or its viewBox. */
function svgSize(svg: Element): { width: number; height: number } | undefined {
	const px = (value: string | null) => {
		const match = (value ?? "").trim().match(/^([\d.]+)(px)?$/);
		return match ? Number(match[1]) : 0;
	};
	let width = px(svg.getAttribute("width"));
	let height = px(svg.getAttribute("height"));
	const box = (svg.getAttribute("viewBox") ?? "")
		.trim()
		.split(/[\s,]+/)
		.map(Number);
	if ((!width || !height) && box.length === 4 && box[2] && box[3]) {
		const ratio = (box[3] ?? 1) / (box[2] ?? 1);
		if (width) {
			height = width * ratio;
		} else if (height) {
			width = height / ratio;
		} else {
			width = box[2] ?? 0;
			height = box[3] ?? 0;
		}
	}
	return width > 0 && height > 0
		? { width: Math.round(width), height: Math.round(height) }
		: undefined;
}

// Drawing elements kept in an SVG; anything else (scripts, foreign HTML,
// animation, links out) is left out with what it holds.
const SVG_ELEMENTS = new Set(
	[
		"svg",
		"g",
		"defs",
		"symbol",
		"use",
		"title",
		"desc",
		"path",
		"rect",
		"circle",
		"ellipse",
		"line",
		"polyline",
		"polygon",
		"text",
		"tspan",
		"textPath",
		"lineargradient",
		"radialgradient",
		"stop",
		"pattern",
		"clippath",
		"mask",
		"marker",
		"filter",
		"fegaussianblur",
		"feoffset",
		"feblend",
		"fecolormatrix",
		"fecomposite",
		"feflood",
		"femerge",
		"femergenode",
		"style",
		"switch",
		"metadata",
	].map((name) => name.toLowerCase()),
);

/**
 * A drawing as a data: address for an <img>: shown as a picture, so nothing
 * in it can run, and without scripts, event handlers, foreign HTML or any
 * address outside the drawing itself.
 */
function svgDataUrl(svg: Element): string {
	const out = svgMarkup(svg, true);
	return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(out)}`;
}

function svgMarkup(node: Node, root = false): string {
	if (node.nodeType === 3 || node.nodeType === 4) {
		return escapeXml(node.nodeValue ?? "");
	}
	if (node.nodeType !== 1) {
		return "";
	}
	const element = node as Element;
	const name = element.localName ?? element.tagName;
	if (!SVG_ELEMENTS.has(name.toLowerCase())) {
		return "";
	}
	let attributes = root ? ' xmlns="http://www.w3.org/2000/svg"' : "";
	for (const attribute of Array.from(element.attributes)) {
		const key = attribute.name;
		const value = attribute.value;
		const lower = key.toLowerCase();
		if (root && (lower === "width" || lower === "height")) {
			// set from the drawing's size below: "100%" has no size in a picture
			continue;
		}
		if (
			lower.startsWith("on") ||
			lower === "xmlns" ||
			lower.startsWith("xmlns:") ||
			lower.includes("event")
		) {
			continue;
		}
		if (lower === "href" || lower === "xlink:href") {
			// only places inside the drawing
			if (!value.trim().startsWith("#")) {
				continue;
			}
		}
		if (/url\(\s*['"]?(?!#)/i.test(value) || /javascript:/i.test(value)) {
			continue;
		}
		attributes += ` ${key}="${escapeXml(value).replaceAll('"', "&quot;")}"`;
	}
	if (root) {
		attributes += ' xmlns:xlink="http://www.w3.org/1999/xlink"';
		const size = svgSize(element);
		if (size) {
			attributes += ` width="${size.width}" height="${size.height}"`;
		}
	}
	let inner = "";
	for (let child = element.firstChild; child; child = child.nextSibling) {
		inner +=
			name.toLowerCase() === "style"
				? // a style sheet inside the drawing, without addresses out
					escapeXml(
						(child.nodeValue ?? "")
							.replace(/@import[^;]*;?/gi, "")
							.replace(/url\(\s*['"]?(?!#)[^)]*\)/gi, "none"),
					)
				: svgMarkup(child);
	}
	return `<${name}${attributes}>${inner}</${name}>`;
}

const MATH_ELEMENTS = new Set([
	"math",
	"mi",
	"mn",
	"mo",
	"ms",
	"mtext",
	"mspace",
	"mrow",
	"mfrac",
	"msqrt",
	"mroot",
	"mstyle",
	"merror",
	"mpadded",
	"mphantom",
	"mfenced",
	"menclose",
	"msub",
	"msup",
	"msubsup",
	"munder",
	"mover",
	"munderover",
	"mmultiscripts",
	"mprescripts",
	"none",
	"mtable",
	"mtr",
	"mtd",
	"mlabeledtr",
	"semantics",
	"annotation",
]);
const MATH_ATTRIBUTES = new Set([
	"display",
	"mathvariant",
	"mathsize",
	"displaystyle",
	"scriptlevel",
	"fence",
	"separator",
	"stretchy",
	"symmetric",
	"largeop",
	"movablelimits",
	"accent",
	"accentunder",
	"lspace",
	"rspace",
	"linethickness",
	"notation",
	"columnalign",
	"rowalign",
	"columnspan",
	"rowspan",
	"columnlines",
	"rowlines",
	"frame",
	"open",
	"close",
	"separators",
	"width",
	"height",
	"depth",
	"voffset",
	"dir",
	"alttext",
	"form",
	"minsize",
	"maxsize",
	"bevelled",
	"numalign",
	"denomalign",
	"encoding",
]);

/**
 * A formula as MathML that only draws: known elements and attributes, no
 * links, styles or scripts. Elements it doesn't know keep their content
 * (maction shows its first choice).
 */
function mathHtml(node: Node): string {
	if (node.nodeType === 3 || node.nodeType === 4) {
		return escapeXml(node.nodeValue ?? "");
	}
	if (node.nodeType !== 1) {
		return "";
	}
	const element = node as Element;
	const name = (element.localName ?? element.tagName).toLowerCase();
	if (name === "annotation-xml") {
		return "";
	}
	if (name === "maction") {
		const first = Array.from(element.childNodes).find((c) => c.nodeType === 1);
		return first ? mathHtml(first) : "";
	}
	if (name === "mfenced") {
		// not drawn by browsers any more: brackets and separators as operators
		const open = element.getAttribute("open") ?? "(";
		const close = element.getAttribute("close") ?? ")";
		const separators = (element.getAttribute("separators") ?? ",").replace(
			/\s/g,
			"",
		);
		const parts = Array.from(element.childNodes).filter(
			(c) => c.nodeType === 1,
		);
		const mo = (text: string) => (text ? `<mo>${escapeXml(text)}</mo>` : "");
		const items = parts
			.map(
				(part, i) =>
					mathHtml(part) +
					(i < parts.length - 1
						? mo(separators[Math.min(i, separators.length - 1)] ?? "")
						: ""),
			)
			.join("");
		return `<mrow>${mo(open)}${items}${mo(close)}</mrow>`;
	}
	let inner = "";
	for (let child = element.firstChild; child; child = child.nextSibling) {
		inner += mathHtml(child);
	}
	if (!MATH_ELEMENTS.has(name)) {
		return inner;
	}
	if (name === "annotation") {
		// a formula's source (TeX): kept for copying, not shown
		return `<annotation>${inner}</annotation>`;
	}
	let attributes = "";
	for (const attribute of Array.from(element.attributes)) {
		const key = attribute.name.toLowerCase();
		if (
			MATH_ATTRIBUTES.has(key) &&
			!/[<>]|javascript:/i.test(attribute.value)
		) {
			attributes += ` ${key}="${escapeXml(attribute.value).replaceAll('"', "&quot;")}"`;
		}
	}
	return `<${name}${attributes}>${inner}</${name}>`;
}

function escapeXml(text: string): string {
	return text
		.replaceAll("&", "&amp;")
		.replaceAll("<", "&lt;")
		.replaceAll(">", "&gt;");
}
