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
			`<p><a href="b.xhtml#two">Chapitre deux</a></p><p><a href="b.xhtml">Début de b</a></p><p><a href="https://example.org/">Site</a> <a href="javascript:alert(1)">Piège</a> <a href="missing.xhtml#x">Perdu</a></p>`,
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
	assert.match(html, /<html[^>]* data-plain>/);
	const sources = [
		...html.matchAll(
			/<div class="pair" id="p\d+"><div class="src"[^>]*>(.*?)<\/div><div class="tgt none"><\/div><\/div>/g,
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
