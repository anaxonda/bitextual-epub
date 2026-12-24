import { strict as assert } from "node:assert";
import { test } from "node:test";
import JSZip from "jszip";
import type { AlignedParagraphPair } from "./align.ts";
import { createBilingualEpub, repairSourceEpub } from "./bilingual-epub.ts";
import type { EpubSpineDocument } from "./epub.ts";

test("repairs missing chapter headings and EPUB2 navigation", async () => {
	const html = `<?xml version="1.0"?><html xmlns="http://www.w3.org/1999/xhtml"><head><title>Book</title></head><body><h2>XIV</h2><p>Fuente catorce.</p><p>Fuente quince.</p><p>Fuente dieciseis.</p><p>Fuente diecisiete.</p><h2>XVIII</h2></body></html>`;
	const spine: EpubSpineDocument[] = [
		{
			id: "chapter",
			title: "Book",
			text: "XIV\nFuente catorce.\nFuente quince.\nFuente dieciseis.\nFuente diecisiete.\nXVIII",
			path: "chapter.xhtml",
			html,
		},
	];
	const pairs: AlignedParagraphPair[] = [
		[["XIV"], ["14"]],
		[["Fuente catorce."], ["Target fourteen."]],
		[["Fuente quince."], ["15", "Target fifteen."]],
		[[], ["16"]],
		[["Fuente dieciseis."], ["Target sixteen."]],
		[[], ["17"]],
		[["Fuente diecisiete."], ["Target seventeen."]],
		[["XVIII"], ["18"]],
	];
	const source = await sourceEpub(html);

	const repaired = await repairSourceEpub(source, pairs, spine);
	const zip = await JSZip.loadAsync(repaired.epub);
	const repairedHtml = await zip.file("chapter.xhtml")?.async("text");
	const repairedNcx = await zip.file("toc.ncx")?.async("text");

	assert.deepEqual(
		repaired.recovered.map(({ chapter }) => chapter),
		[15, 16, 17],
	);
	for (const chapter of [15, 16, 17]) {
		assert.match(
			repairedHtml ?? "",
			new RegExp(`id="bitextual-recovered-chapter-${chapter}"`),
		);
		assert.match(
			repairedNcx ?? "",
			new RegExp(`chapter.xhtml#bitextual-recovered-chapter-${chapter}`),
		);
	}
	assert.match(repairedNcx ?? "", /<text>XVIII<\/text>/);
});

test("keeps footnote storage outside the linear spine document", async () => {
	const html = `<?xml version="1.0"?><html xmlns="http://www.w3.org/1999/xhtml"><head><title>Book</title></head><body><p>Fuente.</p><h2 id="chapter-18">XVIII</h2></body></html>`;
	const spine: EpubSpineDocument[] = [
		{
			id: "chapter",
			title: "Book",
			text: "Fuente.\nXVIII",
			path: "chapter.xhtml",
			html,
		},
	];
	const pairs: AlignedParagraphPair[] = [
		[["Fuente."], ["Target."]],
		[["XVIII"], ["18"]],
	];
	const output = await createBilingualEpub(
		await sourceEpub(html),
		"Book",
		"eng",
		pairs,
		spine,
	);
	const zip = await JSZip.loadAsync(output);
	const repairedHtml = (await zip.file("chapter.xhtml")?.async("text")) ?? "";
	const notesHtml =
		(await zip.file("chapter.bitextual-notes.xhtml")?.async("text")) ?? "";
	const packageHtml = (await zip.file("content.opf")?.async("text")) ?? "";

	assert.doesNotMatch(repairedHtml, /<section[^>]+bitextual-footnotes/);
	assert.match(
		repairedHtml,
		/chapter\.bitextual-notes\.xhtml#chapter-p1-note-1/,
	);
	assert.match(notesHtml, /bitextual-footnotes/);
	assert.match(notesHtml, /chapter\.xhtml#chapter-p1-note-1-ref/);
	assert.match(packageHtml, /chapter\.bitextual-notes\.xhtml/);
	assert.match(packageHtml, /<itemref idref="bitextual-notes-1" linear="no"/);
});

async function sourceEpub(html: string): Promise<ArrayBuffer> {
	const zip = new JSZip();
	zip.file("mimetype", "application/epub+zip");
	zip.file(
		"META-INF/container.xml",
		`<?xml version="1.0"?><container><rootfiles><rootfile full-path="content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`,
	);
	zip.file(
		"content.opf",
		`<?xml version="1.0"?><package><manifest><item id="chapter" href="chapter.xhtml" media-type="application/xhtml+xml"/><item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/></manifest><spine toc="ncx"><itemref idref="chapter"/></spine></package>`,
	);
	zip.file(
		"toc.ncx",
		`<?xml version="1.0"?><ncx><navMap><navPoint id="chapter-14" playOrder="1"><navLabel><text>XIV</text></navLabel><content src="chapter.xhtml"/></navPoint><navPoint id="chapter-18" playOrder="2"><navLabel><text>XVIII</text></navLabel><content src="chapter.xhtml#chapter-18"/></navPoint></navMap></ncx>`,
	);
	zip.file("chapter.xhtml", html);
	return Uint8Array.from(await zip.generateAsync({ type: "uint8array" }))
		.buffer;
}

test("every paragraph layout gets its translation note", async () => {
	const { createTranslatedEpub, translationUnits } = await import(
		"./bilingual-epub.ts"
	);
	const body = [
		"<p>Plain paragraph.</p>",
		'<div class="para">Paragraph as a div.</div>',
		'<div class="calibre1"><span class="calibre2">Div with its text in a span.</span></div>',
		"<p>First line<br/>second line<br/>third line</p>",
		'<p><span class="dropcap">E</span>n un lugar<br/>de la Mancha</p>',
		'<p>A <span class="i">styled</span> word<br/>next line</p>',
		"<p><span>Span paragraph one.</span><br/><br/><span>Span paragraph two.</span></p>",
		"<blockquote><p>A quotation.</p></blockquote>",
		"<figure><figcaption>A caption.</figcaption></figure>",
		"<table><tr><td>A table cell.</td></tr></table>",
		'<div class="stanza"><div>Verse one</div><div>Verse two</div></div>',
		"<section>Loose section text.</section>",
		"<ul><li>A list item.</li></ul>",
		"<h2>A Heading</h2>",
	].join("");
	const html = `<?xml version="1.0"?><html xmlns="http://www.w3.org/1999/xhtml"><head><title>t</title></head><body>${body}</body></html>`;
	const spine: EpubSpineDocument[] = [
		{ id: "chapter", title: "t", text: "", path: "chapter.xhtml", html },
	];
	const units = translationUnits(spine);
	assert.deepEqual(
		units.map((unit) => unit.text),
		[
			"Plain paragraph.",
			"Paragraph as a div.",
			"Div with its text in a span.",
			"First line\nsecond line\nthird line",
			"En un lugar\nde la Mancha",
			"A styled word\nnext line",
			"Span paragraph one.",
			"Span paragraph two.",
			"A quotation.",
			"A caption.",
			"A table cell.",
			"Verse one",
			"Verse two",
			"Loose section text.",
			"A list item.",
			"A Heading",
		],
	);
	const epub = await createTranslatedEpub(
		await sourceEpub(html),
		spine,
		units,
		units.map((_unit, index) => `T${index}\nline two`),
		"en",
		"footnotes",
		{ machineTranslation: true },
	);
	const zip = await JSZip.loadAsync(epub);
	const notes =
		(await zip.file("chapter.bitextual-notes.xhtml")?.async("text")) ?? "";
	const source = (await zip.file("chapter.xhtml")?.async("text")) ?? "";
	for (const index of units.keys()) {
		assert.match(notes, new RegExp(`T${index}<br/>line two`));
	}
	assert.equal(
		(source.match(/<a [^>]*class="bitextual-note-ref"/g) ?? []).length,
		units.length,
	);
	assert.match(notes, /bitextual-machine-translation/);
});

test("a translation whose line has no place of its own joins its neighbour", async () => {
	const { createBilingualEpub } = await import("./bilingual-epub.ts");
	const html = `<?xml version="1.0"?><html xmlns="http://www.w3.org/1999/xhtml"><head><title>t</title></head><body><h2>CHAPITRE XXX.<br/>Conclusion.</h2><p>Un premier paragraphe assez long pour compter.</p><p>Le dernier paragraphe du livre.</p></body></html>`;
	const lines = [
		"CHAPITRE XXX.",
		"Conclusion.",
		"Un premier paragraphe assez long pour compter.",
		"Le dernier paragraphe du livre.",
	];
	const spine: EpubSpineDocument[] = [
		{
			id: "chapter",
			title: "t",
			text: lines.join("\n"),
			path: "chapter.xhtml",
			html,
		},
	];
	for (const mode of ["footnotes", "inline"] as const) {
		const epub = await createBilingualEpub(
			await sourceEpub(html),
			"t",
			"en",
			[
				[["CHAPITRE XXX."], ["XXX"]],
				[["Conclusion."], ["THE CONCLUSION."]],
				[["Un premier paragraphe assez long pour compter."], ["A first."]],
				[["Quelque chose d'introuvable ici."], ["Lost line."]],
				[["Le dernier paragraphe du livre."], ["The last."]],
			],
			spine,
			mode,
		);
		const zip = await JSZip.loadAsync(epub);
		const all = (
			await Promise.all(
				Object.values(zip.files)
					.filter((file) => file.name.endsWith("html"))
					.map((file) => file.async("text")),
			)
		).join("");
		const at = ["THE CONCLUSION.", "A first.", "Lost line.", "The last."].map(
			(text) => all.indexOf(text),
		);
		assert.ok(at[0] !== undefined && at[0] >= 0, mode);
		assert.deepEqual(
			at,
			at.toSorted((a, b) => a - b),
		);
	}
});
