import { strict as assert } from "node:assert";
import { test } from "node:test";
import JSZip from "jszip";
import { createTranslatedEpub } from "./bilingual-epub.ts";
import { readBookForTranslation } from "./book.ts";
import { footnotesToInline, inlineToFootnotes } from "./convert.ts";
import { createReaderHtml } from "./reader.ts";

async function book(body: string): Promise<Uint8Array> {
	const zip = new JSZip();
	zip.file(
		"META-INF/container.xml",
		'<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="book.opf"/></rootfiles></container>',
	);
	zip.file(
		"book.opf",
		'<package xmlns="http://www.idpf.org/2007/opf" version="3.0"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>Thread</dc:title><dc:language>en</dc:language></metadata><manifest><item id="c" href="c.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="c"/></spine></package>',
	);
	zip.file(
		"c.xhtml",
		`<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>Thread</title></head><body>${body}</body></html>`,
	);
	return zip.generateAsync({ type: "uint8array" });
}

/** The passages found, and the readers of the book with each one translated as "T:…". */
async function translated(body: string) {
	const read = await readBookForTranslation(await book(body));
	const texts = read.units.map((unit) => unit.text);
	const epub = await createTranslatedEpub(
		read.bytes,
		read.spine,
		read.units,
		texts.map((text) => `T:${text}`),
		"es",
		"footnotes",
		{ machineTranslation: true },
	);
	return {
		texts,
		html: await createReaderHtml(epub),
		inline: await createReaderHtml(
			await inlineToFootnotes(await footnotesToInline(epub)),
		),
	};
}

const pairs = (html: string) =>
	html
		.split('<div class="src"')
		.slice(1)
		.map((part) =>
			(part.split(/\n|<\/section>/)[0] ?? "")
				.split('<div class="tgt"')
				.map((side) => side.replace(/^[^>]*>/, "").replace(/<[^>]+>/g, "")),
		);

const comment = (id: string, body: string, replies = "") =>
	`<li id="${id}"><div class="comment"><div class="comment-header"><strong>${id}</strong><span class="nav-bar"><a class="nav-btn" href="#a">↑</a></span></div><div class="comment-body">${body}</div></div>${replies ? `<ol>${replies}</ol>` : ""}</li>`;

test("a discussion: loose first lines count, names and arrows don't, replies stay apart", async () => {
	const { texts, html, inline } = await translated(
		`<section class="hn-comments comments"><ol>${comment("a", "First <i>line</i><p>Then a paragraph</p>", comment("b", "A reply"))}</ol></section>`,
	);
	const wanted = ["First line", "Then a paragraph", "A reply"];
	assert.deepEqual(texts, wanted);
	for (const reader of [html, inline]) {
		assert.deepEqual(
			pairs(reader),
			wanted.map((text) => [text, `T:${text}`]),
		);
		assert.doesNotMatch(reader, /<ol class="lst"/);
	}
});

test("a list item is no list inside a <p>, which browsers would split", async () => {
	const read = await readBookForTranslation(
		await book("<p>Translated.</p><ul><li>One</li><li>Two</li></ul>"),
	);
	const html = await createReaderHtml(
		await createTranslatedEpub(
			read.bytes,
			read.spine,
			read.units,
			["Traducido."],
			"es",
		),
	);
	assert.doesNotMatch(html, /<p class="solo[^>]*><[uo]l/);
	assert.match(html, /<div class="solo li[^>]*><ul class="lst"><li>One/);
});

test("a <pre> keeps its lines, and code is not translated", async () => {
	const { texts, html } = await translated(
		"<p>Run this:</p><pre><code>for i in 1 2\n  do echo &lt;$i&gt;\ndone</code></pre><pre>Rough winds do shake\n  the darling buds</pre>",
	);
	assert.deepEqual(texts, ["Run this:"]);
	assert.ok(
		html.includes(
			'<code class="pre">for i in 1 2\n  do echo &lt;$i&gt;\ndone</code>',
		),
	);
	assert.ok(
		html.includes(
			'<span class="pre">Rough winds do shake\n  the darling buds</span>',
		),
	);
});

test("a link around several paragraphs shows all their translations, and no marks", async () => {
	const { html } = await translated(
		'<p>Before.</p><a href="https://example.org/"><div>One part</div><div>Other part</div></a>',
	);
	const main = html.slice(html.indexOf("<main"), html.indexOf("</main"));
	assert.match(main, /T:One part/);
	assert.match(main, /T:Other part/);
	assert.ok(!main.includes("↔"));
});
