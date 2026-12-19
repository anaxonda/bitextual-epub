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
