import { strict as assert } from "node:assert";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { fixturePath } from "@bitextual/test/util.ts";
import { createTranslatedEpub } from "./bilingual-epub.ts";
import { readBookForTranslation } from "./book.ts";
import { parseChapterSelection } from "./chapters.ts";
import { createReaderHtml } from "./reader.ts";
import { estimateTranslation } from "./translate.ts";

test("chapters of a Gutenberg book come from its table of contents", async () => {
	const book = await readBookForTranslation(
		await readFile(fixturePath("bovary.french.epub")),
	);
	assert.ok(book.chapters.length >= 30, `${book.chapters.length} chapters`);
	// chapters tile the book without gaps or overlaps
	let next = 0;
	for (const chapter of book.chapters) {
		assert.equal(chapter.start, next);
		assert.ok(chapter.end > chapter.start);
		next = chapter.end;
	}
	assert.equal(next, book.units.length);
	// the Gutenberg licence is not part of the book
	assert.ok(!book.units.some((unit) => /PROJECT GUTENBERG/i.test(unit.text)));
});

test("chapter selections", () => {
	assert.deepEqual(parseChapterSelection("1-3,7", 10), [1, 2, 3, 7]);
	assert.deepEqual(parseChapterSelection("3,1-2", 10), [1, 2, 3]);
	assert.throws(() => parseChapterSelection("0", 10));
	assert.throws(() => parseChapterSelection("4-2", 10));
	assert.throws(() => parseChapterSelection("11", 10));
	assert.throws(() => parseChapterSelection("x", 10));
});

test("estimate follows the chosen chapters and the price", () => {
	const passages = Array.from({ length: 100 }, (_, i) =>
		`Passage ${i} `.repeat(40),
	);
	const all = estimateTranslation(passages, {}, { input: 1e-7, output: 5e-7 });
	const some = estimateTranslation(
		passages,
		{ only: new Set([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]) },
		{ input: 1e-7, output: 5e-7 },
	);
	assert.equal(all.paragraphs, 100);
	assert.equal(some.paragraphs, 10);
	assert.ok((some.cost ?? 0) < (all.cost ?? 0) / 5);
	assert.equal(estimateTranslation(passages, {}).cost, undefined);
	// breaks at chapter starts can only add requests
	const broken = estimateTranslation(passages, {
		batchBreaks: new Set([5, 50, 95]),
	});
	assert.ok(broken.requests >= all.requests);
});

test("the reader pairs each paragraph with its translation", async () => {
	const book = await readBookForTranslation(
		await readFile(fixturePath("bovary.french.epub")),
	);
	const count = 20;
	const translations = book.units.map((_, i) =>
		i < count ? `English <${i}> & more` : "",
	);
	const epub = await createTranslatedEpub(
		book.bytes,
		book.spine,
		book.units,
		translations,
		"en",
		"footnotes",
		{ machineTranslation: true },
	);
	const html = await createReaderHtml(epub);
	const pairs = html.match(/<div class="pair[ "]/g) ?? [];
	assert.ok(pairs.length > 0 && pairs.length <= count, `${pairs.length} pairs`);
	// translation text is escaped, not parsed
	assert.match(html, /English &lt;\d+&gt; &amp; more/);
	assert.match(html, /class="mt-note"/);
	assert.match(html, /<nav id="toc"/);
	assert.doesNotMatch(html, /<script[^>]+src=|src="https?:/);
	// four layouts: facing pages only show in pages mode, which the script adds
	assert.deepEqual(
		[...html.matchAll(/data-layout="(\w+)"/g)].map((m) => m[1]),
		["side", "alt", "reveal", "facing"],
	);
	assert.match(html, /<body class="layout-side">/);
});

test("a limit counts the chosen passages, not the book's first ones", async () => {
	const { translatePassages } = await import("./translate.ts");
	const passages = Array.from(
		{ length: 80 },
		(_, i) => `Paragraph number ${i} of the book.`,
	);
	const seen: string[] = [];
	const pairs = await translatePassages(passages, {
		targetLanguage: "English",
		only: new Set(Array.from({ length: 20 }, (_, i) => 50 + i)),
		limit: 5,
		translator: async (request) => {
			seen.push(...request.items.map((item) => item.text));
			return {
				translations: request.items.map(({ id }) => ({ id, text: `T${id}` })),
				storySoFar: "",
				newTerms: [],
			};
		},
	});
	assert.equal(seen.length, 5);
	assert.match(seen[0] ?? "", /number 50 /);
	assert.equal(pairs.filter(([, target]) => target.length > 0).length, 5);
});

test("links inside the book point at the reader's own anchors", async () => {
	const { default: JSZip } = await import("jszip");
	const zip = new JSZip();
	zip.file("mimetype", "application/epub+zip");
	zip.file(
		"META-INF/container.xml",
		`<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`,
	);
	zip.file(
		"OEBPS/book.opf",
		`<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>Links</dc:title><dc:language>fr</dc:language></metadata><manifest><item id="a" href="text/a.xhtml" media-type="application/xhtml+xml"/><item id="b" href="text/b.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="a"/><itemref idref="b"/></spine></package>`,
	);
	const page = (body: string) =>
		`<?xml version="1.0"?><html xmlns="http://www.w3.org/1999/xhtml"><head><title>x</title></head><body>${body}</body></html>`;
	zip.file(
		"OEBPS/text/a.xhtml",
		page(
			`<p><a href="b.xhtml#two">Chapitre deux</a></p><p><a href="b.xhtml">Début de b</a></p><p><a href="https://example.org/">Site</a> <a href="javascript:alert(1)">Piège</a> <a href="missing.xhtml#x">Perdu</a></p><p>Auteur<span class="nav-bar"><span class="nav-btn ghost" aria-hidden="true">↑</span><span class="nav-btn ghost">⏮</span><a href="b.xhtml#two" title="Next">→</a></span></p>`,
		),
	);
	zip.file(
		"OEBPS/text/b.xhtml",
		page(
			`<p>Premier paragraphe de b.</p><h2 id="two">Chapitre deux</h2><p>Texte du chapitre deux.</p>`,
		),
	);
	const html = await createReaderHtml(
		await zip.generateAsync({ type: "uint8array" }),
	);
	const idOf = (text: string) =>
		html.match(
			// a book without translations: paragraphs are pairs without one
			new RegExp(`id="([a-z]\\d+)">(?:<div class="src"[^>]*>)?${text}`),
		)?.[1] ?? "none";
	const linkTo = (id: string, label: string) =>
		`<a class="inlink" href="#${id}">${label}</a>`;
	assert.ok(html.includes(linkTo(idOf("Chapitre deux</h2>"), "Chapitre deux")));
	assert.ok(html.includes(linkTo(idOf("Premier paragraphe"), "Début de b")));
	assert.match(
		html,
		/<a href="https:\/\/example\.org\/" rel="noopener noreferrer">Site<\/a>/,
	);
	assert.doesNotMatch(html, /javascript:/);
	assert.match(html, /Piège/);
	assert.match(html, /Piège Perdu</);
	// arrows get room to tap; one the book hides is left out
	assert.match(html, /Auteur<a class="inlink sym" href="#[a-z]\d+">→<\/a>/);
	assert.doesNotMatch(html, /[\uE000\uE001]/);
});

test("the book's own notes: styled apart, markers open them", async () => {
	const { default: JSZip } = await import("jszip");
	const zip = new JSZip();
	zip.file("mimetype", "application/epub+zip");
	zip.file(
		"META-INF/container.xml",
		`<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`,
	);
	zip.file(
		"book.opf",
		`<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>Notes</dc:title><dc:language>fr</dc:language></metadata><manifest><item id="a" href="a.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="a"/></spine></package>`,
	);
	zip.file(
		"a.xhtml",
		`<?xml version="1.0"?><html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>x</title></head><body>
<p>Le précepteur Pangloss [1] était l'oracle de la maison.</p>
<p class="footnote">[1] Note de l'éditeur.</p>
<p>Voir la note<a epub:type="noteref" href="#n2">2</a> et la page<a href="#n2">voir page 3</a>.</p>
<aside epub:type="footnote" id="n2"><p>2. Une note liée.</p></aside>
<p>Prix [3] sans note.</p>
</body></html>`,
	);
	const html = await createReaderHtml(
		await zip.generateAsync({ type: "uint8array" }),
	);
	const noteId = (start: string) =>
		html.match(
			new RegExp(`<aside class="fn solo" id="([a-z]\\d+)">${start}`),
		)?.[1] ?? "none";
	assert.match(
		html,
		new RegExp(
			`Pangloss <a class="fnref" id="r\\d+" href="#${noteId("\\[1\\]")}">\\[1\\]</a>`,
		),
	);
	assert.match(
		html,
		new RegExp(`<a class="fnref" id="r\\d+" href="#${noteId("2\\.")}">2</a>`),
	);
	// a sentence pointing at a note stays an ordinary link
	assert.match(html, /<a class="inlink" href="#[a-z]\d+">voir page 3<\/a>/);
	// a marker with no note after it stays text
	assert.match(html, /Prix \[3\] sans note/);
	assert.equal((html.match(/class="fnback"/g) ?? []).length, 2);
});

test("Project Gutenberg's header and licence are left out", async () => {
	const { default: JSZip } = await import("jszip");
	const zip = new JSZip();
	zip.file("mimetype", "application/epub+zip");
	zip.file(
		"META-INF/container.xml",
		`<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`,
	);
	zip.file(
		"book.opf",
		`<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>PG</dc:title></metadata><manifest><item id="a" href="a.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="a"/></spine></package>`,
	);
	zip.file(
		"a.xhtml",
		`<?xml version="1.0"?><html xmlns="http://www.w3.org/1999/xhtml"><head><title>x</title></head><body>
<p>The Project Gutenberg eBook of Old Book</p>
<p>*** START OF THE PROJECT GUTENBERG EBOOK OLD BOOK ***</p>
<p>Chapter text.</p>
<p>*** END OF THE PROJECT GUTENBERG EBOOK OLD BOOK ***</p>
<p>Licence paragraph.</p>
<footer class="pg-boilerplate"><h2>THE FULL PROJECT GUTENBERG LICENSE</h2><p>More licence.</p></footer>
</body></html>`,
	);
	const html = await createReaderHtml(
		await zip.generateAsync({ type: "uint8array" }),
	);
	assert.match(html, /Chapter text\./);
	assert.doesNotMatch(html, /Gutenberg|GUTENBERG|icence/);
});

test("the reader's script parses, with lookups off until asked for", async () => {
	const { READER_SCRIPT } = await import("./reader-assets.ts");
	assert.doesNotThrow(() => new Function(READER_SCRIPT));
	// nothing is fetched until definitions are on or a passage is selected
	assert.match(READER_SCRIPT, /cfg=\{define:sget\(P\+"define"\)==="1"/);
	assert.match(
		READER_SCRIPT,
		/en\.wiktionary\.org\/api\/rest_v1\/page\/definition\//,
	);
});

test("file names with spaces, and long chapters in blocks", async () => {
	const { default: JSZip } = await import("jszip");
	const book = await readBookForTranslation(
		await readFile(fixturePath("bovary.french.epub")),
	);
	const translations = book.units.map((_, i) => `English ${i}`);
	const epub = await createTranslatedEpub(
		book.bytes,
		book.spine,
		book.units,
		translations,
		"en",
		"footnotes",
		{ machineTranslation: true },
	);
	const plain = await createReaderHtml(epub);
	// rename every text file to have a space, written %20 in the OPF and links
	const zip = await JSZip.loadAsync(epub);
	const renames = new Map<string, string>();
	for (const name of Object.keys(zip.files)) {
		if (/\.x?html?$/u.test(name) && !name.includes("nav")) {
			renames.set(name, name.replace(/([^/]+)$/u, "my $1"));
		}
	}
	for (const [from, to] of renames) {
		const file = zip.file(from);
		if (file) {
			zip.file(to, await file.async("uint8array"));
			zip.remove(from);
		}
	}
	for (const name of Object.keys(zip.files)) {
		if (!/\.(opf|x?html?|ncx)$/u.test(name)) {
			continue;
		}
		let text = (await zip.file(name)?.async("text")) ?? "";
		for (const [from] of renames) {
			const base = from.split("/").pop() ?? "";
			text = text.replaceAll(`"${base}`, `"my%20${base}`);
			text = text.replaceAll(`/${base}`, `/my%20${base}`);
		}
		zip.file(name, text);
	}
	const spaced = await createReaderHtml(
		await zip.generateAsync({ type: "uint8array" }),
	);
	const count = (html: string) =>
		(html.match(/<div class="pair[ "]/g) ?? []).length;
	assert.ok(count(plain) > 1000, `${count(plain)} pairs`);
	assert.equal(count(spaced), count(plain));
	// long chapters come in blocks with a height estimate, no inline styles
	assert.match(plain, /<div class="blk" data-h="\d+">/);
	assert.doesNotMatch(plain, /<div class="blk" style=/);
});

test("a book without translations: text outside <p>, one column, its place kept", async () => {
	const { default: JSZip } = await import("jszip");
	const zip = new JSZip();
	zip.file("mimetype", "application/epub+zip");
	zip.file(
		"META-INF/container.xml",
		`<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`,
	);
	zip.file(
		"book.opf",
		`<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>Plain</dc:title><dc:language>es</dc:language></metadata><manifest><item id="a" href="a.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="a"/></spine></package>`,
	);
	// as some converters write it: spans in a <div>, parted by <br/><br/>,
	// and paragraphs run together in one <p>
	zip.file(
		"a.xhtml",
		`<?xml version="1.0"?><html xmlns="http://www.w3.org/1999/xhtml"><head><title>x</title></head><body><h2>Uno</h2><div><span>Primer párrafo suelto.</span><p class="x"><br/></p><span>Segundo <i>párrafo</i>.</span></div><p><br/><span>Tercero.</span><br/><br/><span>Cuarto, con una</span><br/><span>línea partida.</span></p><blockquote>Una cita.</blockquote></body></html>`,
	);
	const html = await createReaderHtml(
		await zip.generateAsync({ type: "uint8array" }),
	);
	assert.match(html, /<html[^>]* data-plain[ >]/);
	const sources = [
		...html.matchAll(
			/<div class="pair[^"]*" id="p\d+"><div class="src"[^>]*>(.*?)<\/div><div class="tgt none"><\/div><\/div>/g,
		),
	].map((match) => match[1]);
	assert.deepEqual(sources, [
		"Primer párrafo suelto.",
		"Segundo <i>párrafo</i>.",
		"Tercero.",
		"Cuarto, con una<br>línea partida.",
		"Una cita.",
	]);
	assert.match(html, /<h2 class="solo" id="s\d+">Uno<\/h2>/);
});

// ---- The book's own layout: a small EPUB made in the test for each part.

/** A PNG header with the given size: enough for the reader to size it. */
function png(width: number, height: number, extra = 0): Uint8Array {
	const bytes = new Uint8Array(33 + extra);
	bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
	bytes.set([0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52], 8);
	const view = new DataView(bytes.buffer);
	view.setUint32(16, width);
	view.setUint32(20, height);
	return bytes;
}

async function bookOf(options: {
	body?: string;
	pages?: string[];
	lang?: string;
	css?: string;
	files?: Record<string, string | Uint8Array>;
	fixed?: boolean;
	spineProps?: string[];
	ppd?: string;
	notes?: string;
}): Promise<string> {
	const { default: JSZip } = await import("jszip");
	const zip = new JSZip();
	zip.file("mimetype", "application/epub+zip");
	zip.file(
		"META-INF/container.xml",
		`<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`,
	);
	const pages = options.pages ?? [options.body ?? ""];
	const files = options.files ?? {};
	const items = [
		...pages.map(
			(_, i) =>
				`<item id="p${i}" href="p${i}.xhtml" media-type="application/xhtml+xml"/>`,
		),
		...Object.keys(files).map(
			(name, i) =>
				`<item id="f${i}" href="${name}" media-type="${name.endsWith(".png") ? "image/png" : "text/css"}"/>`,
		),
		...(options.css
			? [`<item id="css" href="style.css" media-type="text/css"/>`]
			: []),
		...(options.notes
			? [
					`<item id="notes" href="p0.bitextual-notes.xhtml" media-type="application/xhtml+xml"/>`,
				]
			: []),
	].join("");
	const spine = pages
		.map(
			(_, i) =>
				`<itemref idref="p${i}"${options.spineProps?.[i] ? ` properties="${options.spineProps[i]}"` : ""}/>`,
		)
		.join("");
	zip.file(
		"OEBPS/book.opf",
		`<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>Test</dc:title><dc:language>${options.lang ?? "en"}</dc:language>${options.fixed ? `<meta property="rendition:layout">pre-paginated</meta>` : ""}</metadata><manifest>${items}</manifest><spine${options.ppd ? ` page-progression-direction="${options.ppd}"` : ""}>${spine}</spine></package>`,
	);
	for (const [i, body] of pages.entries()) {
		zip.file(
			`OEBPS/p${i}.xhtml`,
			`<?xml version="1.0"?><html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>x</title></head><body>${body}</body></html>`,
		);
	}
	for (const [name, content] of Object.entries(files)) {
		zip.file(`OEBPS/${name}`, content);
	}
	if (options.css) {
		zip.file("OEBPS/style.css", options.css);
	}
	if (options.notes) {
		zip.file(
			"OEBPS/p0.bitextual-notes.xhtml",
			`<?xml version="1.0"?><html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>Notes</title></head><body>${options.notes}</body></html>`,
		);
	}
	return createReaderHtml(await zip.generateAsync({ type: "uint8array" }));
}

/** A note of a footnote EPUB, and its reference in the text. */
const note = (id: string, text: string, lang = "en") => ({
	ref: `<a class="bitextual-note-ref" href="p0.bitextual-notes.xhtml#${id}" epub:type="noteref">*</a>`,
	aside: `<aside id="${id}" class="bitextual-note bitextual-machine-translation" epub:type="footnote"><p lang="${lang}">${text}</p></aside>`,
});

test("a small picture in a paragraph stays in its text; a large one is a figure", async () => {
	const html = await bookOf({
		body: `<p>A star <img src="star.png" alt="*"/> in the text.</p><p><img src="t.png" class="dropcap" alt="T"/>he drop cap starts this.</p><p>Before a plate <img src="plate.png" alt="A plate"/> and after.</p>`,
		files: {
			"star.png": png(16, 16),
			"t.png": png(80, 80),
			"plate.png": png(1200, 800),
		},
	});
	assert.match(
		html,
		/<div class="src"[^>]*>A star <img class="ii" src="data:image\/png;base64,[^"]+" alt="\*" width="16" height="16" data-em="1"> in the text\.<\/div>/,
	);
	assert.match(
		html,
		/<div class="src"[^>]*><img class="ii dc" src="data:image\/png;base64,[^"]+" alt="T" width="80" height="80" data-em="5">he drop cap/,
	);
	// the plate: a figure of its own, at its own size, before its paragraph
	assert.match(
		html,
		/<figure class="img" id="f\d+"><img src="data:image\/png;base64,[^"]+" alt="A plate" width="1200" height="800" loading="lazy"><\/figure>\n<div class="pair" id="p\d+"><div class="src"[^>]*>Before a plate and after\./,
	);
	assert.equal((html.split("<script>")[0]?.match(/<figure/g) ?? []).length, 1);
});

test("a picture keeps its caption: figcaption, a caption paragraph, a title", async () => {
	const html = await bookOf({
		body: `<figure><img src="a.png" alt="First"/><figcaption>The first <i>plate</i>.</figcaption></figure><div class="figcenter"><img src="b.png" alt="Second"/><p class="caption">The second plate.</p></div><p>Text between.</p><p><img src="c.png" alt="Third" title="The third plate."/></p>`,
		files: {
			"a.png": png(600, 400),
			"b.png": png(600, 400),
			"c.png": png(600, 400),
		},
	});
	assert.match(
		html,
		/<figure class="img" id="f\d+"><img [^>]*alt="First"[^>]*><figcaption class="solo">The first <i>plate<\/i>\.<\/figcaption><\/figure>/,
	);
	assert.match(
		html,
		/<img [^>]*alt="Second"[^>]*><figcaption class="solo">The second plate\.<\/figcaption><\/figure>/,
	);
	assert.match(
		html,
		/<img [^>]*alt="Third"[^>]*><figcaption class="solo">The third plate\.<\/figcaption>/,
	);
	// the captions are not paragraphs of their own as well
	assert.doesNotMatch(html, /class="src"[^>]*>The (first|second)/);
});

test("a translated caption stays a pair, right under its picture", async () => {
	const caption = note("n1", "La première planche.", "fr");
	const body = note("n2", "Du texte.", "fr");
	const html = await bookOf({
		body: `<figure><img src="a.png" alt="First"/><figcaption>The first plate.${caption.ref}</figcaption></figure><p>Some text.${body.ref}</p>`,
		files: { "a.png": png(600, 400) },
		notes: caption.aside + body.aside,
	});
	assert.match(
		html,
		/<figure class="img" id="f\d+"><img [^>]*alt="First"[^>]*><\/figure>\n<div class="pair cap" id="p1"><div class="src"[^>]*>The first plate\.<\/div><div class="tgt"[^>]*>La première planche\.<\/div><\/div>/,
	);
});

test("tables are kept, cleaned, with translations under their cells", async () => {
	const cell = note("n1", "Nom", "fr");
	const html = await bookOf({
		body: `<table class="x" style="color:red" onclick="alert(1)"><caption>Prices</caption><thead><tr><th>Name${cell.ref}</th><th colspan="2">Price</th></tr></thead><tbody><tr><td><p>Bread</p><p>(white)</p></td><td align="right"><b>2</b></td><td>€</td></tr></tbody></table>`,
		notes: cell.aside,
	});
	assert.match(
		html,
		/<div class="solo tbl" id="t\d+"><table><caption>Prices<\/caption><tr><th>Name<div class="ctgt" lang="fr">Nom<\/div><\/th><th colspan="2">Price<\/th><\/tr><tr><td>Bread<br>\(white\)<\/td><td class="right"><b>2<\/b><\/td><td>€<\/td><\/tr><\/table><\/div>/,
	);
	assert.doesNotMatch(html, /alert\(1\)|color:red/);
});

test("lists keep their markers and numbering, a pair per item", async () => {
	const one = note("n1", "Un", "fr");
	const html = await bookOf({
		body: `<ol start="3"><li>Three${one.ref}</li><li>Four</li></ol><ul><li>Bullet<ul><li>Inner</li></ul></li></ul><ol type="i"><li value="7">Seven</li></ol>`,
		notes: one.aside,
	});
	assert.match(
		html,
		/<div class="pair li ld1" id="p1"><div class="src"[^>]*><ol class="lst" start="3"><li>Three<\/li><\/ol><\/div><div class="tgt"[^>]*><ol class="lst" start="3"><li>Un<\/li><\/ol><\/div><\/div>/,
	);
	assert.match(html, /<ol class="lst" start="4"><li>Four<\/li><\/ol>/);
	assert.match(html, /<ul class="lst"><li>Bullet<\/li><\/ul>/);
	assert.match(
		html,
		/class="[^"]* li ld2"[^>]*>(<div class="src"[^>]*>)?<ul class="lst"><li>Inner/,
	);
	assert.match(html, /<ol class="lst" start="7" type="i"><li>Seven/);
});

test("ruby and formulas (MathML) are kept, cleaned", async () => {
	const html = await bookOf({
		lang: "ja",
		body: `<p><ruby>漢<rp>(</rp><rt>かん</rt><rp>)</rp></ruby>字の本。</p><p>So <m:math xmlns:m="http://www.w3.org/1998/Math/MathML" display="inline" onclick="alert(1)"><m:mi mathvariant="bold" href="javascript:alert(1)" style="color:red">x</m:mi><m:mo>=</m:mo><m:mfenced open="{" close="}"><m:mn>1</m:mn><m:mn>2</m:mn></m:mfenced></m:math> here.</p><div><math xmlns="http://www.w3.org/1998/Math/MathML" display="block"><mi>y</mi></math></div>`,
	});
	assert.match(
		html,
		/<ruby>漢<rp>\(<\/rp><rt>かん<\/rt><rp>\)<\/rp><\/ruby>字の本。/,
	);
	assert.match(
		html,
		/So <math display="inline"><mi mathvariant="bold">x<\/mi><mo>=<\/mo><mrow><mo>\{<\/mo><mn>1<\/mn><mo>,<\/mo><mn>2<\/mn><mo>\}<\/mo><\/mrow><\/math> here\./,
	);
	assert.match(html, /<math display="block"><mi>y<\/mi><\/math>/);
	assert.doesNotMatch(html, /alert\(1\)|color:red/);
});

test("right-to-left: the book's direction, and each paragraph's language", async () => {
	const translated = note("n1", "The first paragraph.", "en");
	const html = await bookOf({
		lang: "ar",
		body: `<p>الفقرة الأولى.${translated.ref}</p><p lang="en" dir="ltr">An English line.</p><p>نص <span lang="fr">en français</span>.</p>`,
		notes: translated.aside,
	});
	assert.match(html, /<html lang="ar"[^>]* dir="rtl"/);
	assert.match(
		html,
		/<div class="src" lang="ar">الفقرة الأولى\.<\/div><div class="tgt" lang="en" dir="ltr">The first paragraph\.<\/div>/,
	);
	// untranslated: a paragraph of its own, in its own language
	assert.match(
		html,
		/<p class="solo" id="s\d+" lang="en" dir="ltr">An English line\./,
	);
	assert.match(html, /نص <span lang="fr">en français<\/span>\./);
	// the toolbar stays left to right
	assert.match(html, /<header class="bar" dir="ltr">/);
});

test("a drawing (SVG) is kept as a picture, without scripts or links out", async () => {
	const html = await bookOf({
		body: `<p>Before.</p><svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="100%" height="100%" viewBox="0 0 200 100" onload="alert(1)"><script>alert(2)</script><title>A circle</title><defs><circle id="c" r="10"/></defs><circle cx="50" cy="50" r="40" fill="red" onclick="alert(3)"/><use xlink:href="#c"/><use xlink:href="https://evil.example/x.svg#a"/><foreignObject><div xmlns="http://www.w3.org/1999/xhtml">html</div></foreignObject><a href="https://evil.example/"><rect width="5" height="5"/></a><rect fill="url(https://evil.example/p.png)" width="1" height="1"/></svg><p>After.</p>`,
	});
	const src = html.match(
		/<figure class="img svg" id="f\d+"><img src="data:image\/svg\+xml;charset=utf-8,([^"]+)" alt="A circle" width="200" height="100"/,
	)?.[1];
	assert.ok(src, "the drawing is a picture");
	const svg = decodeURIComponent(src.replaceAll("&amp;", "&"));
	assert.match(svg, /<circle cx="50" cy="50" r="40" fill="red">/);
	assert.match(svg, /<use xlink:href="#c">/);
	assert.match(svg, /width="200" height="100"/);
	assert.doesNotMatch(
		svg,
		/script|onload|onclick|alert|foreignObject|evil\.example|<a[ >]/,
	);
});

test("a new scene is noted where the page leaves a gap, unless every paragraph has one", async () => {
	const scenes = (html: string) =>
		[
			...html.matchAll(
				/class="(?:solo|pair)[^"]* scn[^"]*"[^>]*>(?:<div[^>]*>)?(\w+)/g,
			),
		].map((m) => m[1]);
	const lines = [
		"One",
		"Two",
		"Three",
		"Four",
		"Five",
		"Six",
		"Seven",
		"Eight",
	];
	const body = (cls: string, at: number[], between = "") =>
		lines
			.map((x, n) =>
				at.includes(n)
					? `<p class="${cls}">${x}.</p>${between}`
					: `<p>${x}.</p>`,
			)
			.join("");
	const css =
		".below { padding-bottom: 2.5em } .above { margin: 32px 0 0 } .little { margin-top: .5em }";
	const cases: Array<[string, string[]]> = [
		[body("below", [2]), ["Four"]],
		[body("above", [2]), ["Three"]],
		[body("little", [2]), []],
		[body("", [2], "<p>\u00a0</p>"), ["Four"]],
		[body("below", [0, 1, 2, 3, 4, 5]), []],
	];
	for (const [text, starts] of cases) {
		assert.deepEqual(scenes(await bookOf({ css, body: text })), starts);
	}
});

test("publisher styles: the book's classes as the reader's own, no book CSS", async () => {
	const html = await bookOf({
		css: `@charset "utf-8"; /* a comment */
.center { text-align: center; color: #123456 }
span.sc { font-variant: small-caps }
p.first::first-letter { float: left; font-size: 3em }
.indent { margin-left: 2em }
@media screen { .right { text-align: right } }
.toc .center { font-style: italic }`,
		body: `<p class="center">Centred.</p><p class="first">Drop cap paragraph.</p><p class="indent">An <span class="sc">indented</span> one.</p><div class="right"><p>Right.</p></div><p style="font-style: italic">Styled inline.</p><p>* * *</p><hr/><p>After the break.</p>`,
	});
	assert.match(html, /<html[^>]* data-ps>/);
	assert.match(
		html,
		/class="pair ps-center"[^>]*><div class="src"[^>]*>Centred\./,
	);
	assert.match(html, /class="pair ps-dc"[^>]*><div class="src"[^>]*>Drop cap/);
	assert.match(
		html,
		/class="pair ps-ml2"[^>]*><div class="src"[^>]*>An <span class="ps-sc">indented<\/span> one\./,
	);
	assert.match(
		html,
		/class="pair ps-right"[^>]*><div class="src"[^>]*>Right\./,
	);
	assert.match(
		html,
		/class="pair ps-i"[^>]*><div class="src"[^>]*>Styled inline\./,
	);
	assert.match(html, /class="pair orn"[^>]*><div class="src"[^>]*>\* \* \*/);
	assert.match(html, /<hr class="brk" id="s\d+">/);
	// nothing of the book's style sheet itself
	assert.doesNotMatch(html, /#123456/);
	// the switch: in the text settings, only for books that have such styles
	assert.match(html, /data-psv="1"/);
});

test("verse: lines, stanzas and indents", async () => {
	const html = await bookOf({
		body: `<div class="poem"><div class="stanza"><div>First line,</div><div class="indent">indented line.</div></div><div class="stanza"><div>Second stanza.</div></div></div><section epub:type="z3998:poem"><p><span>A line</span><br/><span class="i2">and an indented one.</span></p></section>`,
		css: ".indent { padding-left: 3em }",
	});
	assert.match(
		html,
		/class="pair vl vs"[^>]*><div class="src"[^>]*>First line,/,
	);
	assert.match(
		html,
		/class="pair vl vi3"[^>]*><div class="src"[^>]*>indented line\./,
	);
	assert.match(
		html,
		/class="pair vl vs"[^>]*><div class="src"[^>]*>Second stanza\./,
	);
	assert.match(
		html,
		/A line<br><span class="vi2">and an indented one\.<\/span>/,
	);
});

test("a fixed-layout book: its pages as pictures, facing pages together", async () => {
	const page = (n: number) => `<div><img src="${n}.png" alt=""/></div>`;
	const html = await bookOf({
		fixed: true,
		pages: [page(1), page(2), page(3), "<p>Only text here.</p>"],
		files: {
			"1.png": png(600, 900),
			"2.png": png(600, 900),
			"3.png": png(600, 900),
		},
		spineProps: ["page-spread-right", "page-spread-left", "page-spread-right"],
	});
	assert.match(html, /<html[^>]* data-fxl /);
	const chapters = [
		...html.matchAll(/<section class="chapter"[^>]*>([\s\S]*?)<\/section>/g),
	].map((m) => (m[1]?.match(/class="img fxp"/g) ?? []).length);
	// the first page alone, then two facing pages, then the text page
	assert.deepEqual(chapters, [1, 2, 0]);
	assert.match(html, /data-title="Pages 2–3"/);
	assert.match(html, /Only text here\./);
});
