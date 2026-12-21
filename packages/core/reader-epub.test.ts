import { strict as assert } from "node:assert";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { fixturePath } from "@bitextual/test/util.ts";
import { createTranslatedEpub } from "./bilingual-epub.ts";
import { readBookForTranslation } from "./book.ts";
import { describeEpub, footnotesToInline } from "./convert.ts";
import { createReaderHtml } from "./reader.ts";
import {
	readerChapters,
	readerToEpub,
	readerWithChapters,
} from "./reader-epub.ts";
import { withReaderOptions } from "./reader-options.ts";
import { footnotesToTranslation, withTranslationTitle } from "./take-apart.ts";

async function bovaryReader() {
	const book = await readBookForTranslation(
		await readFile(fixturePath("bovary.french.epub")),
	);
	const translations = book.units.map((_, i) =>
		i % 4 === 0 ? "" : i % 9 === 0 ? `Un ${i}.\u2029Deux ${i}.` : `T${i}.`,
	);
	const epub = await withTranslationTitle(
		await createTranslatedEpub(
			book.bytes.slice(0),
			book.spine,
			book.units,
			translations,
			"en",
			"footnotes",
		),
		"Madame Bovary: Provincial Manners",
	);
	return { book, translations, epub, html: await createReaderHtml(epub) };
}

test("a web reader made into an EPUB again: the same paragraphs, translations and chapters", async () => {
	const { book, translations, html } = await bovaryReader();
	assert.match(html, /data-target-title="Madame Bovary: Provincial Manners"/);
	const epub = await readerToEpub(html);
	const described = await describeEpub(epub);
	assert.equal(described.layout, "footnotes");
	assert.equal(described.sourceLang, "fr");
	assert.equal(described.targetLang, "en");
	assert.match(described.title, /Bovary/);
	const again = await readBookForTranslation(epub);
	// every paragraph with a translation keeps it, in order
	assert.deepEqual(
		again.units.filter((u) => u.covered).length,
		translations.filter(Boolean).length,
	);
	assert.equal(again.units.length, book.units.length);
	// and the translation alone comes out of it, titled as the translation is
	const alone = await footnotesToTranslation(epub);
	const units = (await readBookForTranslation(alone)).units.map((u) => u.text);
	// a translation that was two paragraphs is two again (where it's a paragraph)
	assert.ok(units.some((u) => /^Un \d+\.$/.test(u)));
	assert.ok(units.some((u) => /^Deux \d+\.$/.test(u)));
	assert.equal(
		(await describeEpub(alone)).title,
		"Madame Bovary: Provincial Manners",
	);
	// an inline EPUB too
	assert.equal(
		(await describeEpub(await footnotesToInline(epub))).layout,
		"inline",
	);
});

test("a web reader's chapters, and only some of them", async () => {
	const { html } = await bovaryReader();
	const chapters = readerChapters(html);
	assert.ok(chapters.length > 5);
	assert.deepEqual(
		chapters.map((c) => c.number),
		chapters.map((_, i) => i + 1),
	);
	const three = chapters[2];
	const four = chapters[3];
	assert.ok(three && four);
	const epub = await readerToEpub(html, { chapters: [3, 4] });
	const book = await readBookForTranslation(epub);
	assert.ok(book.units.length > 0);
	const fewer = readerWithChapters(html, [3]);
	assert.deepEqual(
		readerChapters(fewer).map((c) => c.title),
		[three.title],
	);
	await assert.rejects(
		readerToEpub(html, { chapters: [999] }),
		/None of the chosen/,
	);
});

test("the reader's options: download menu for a plain book offers its EPUB", async () => {
	const plain = await createReaderHtml(
		await readFile(fixturePath("bovary.french.epub")),
	);
	const menu = withReaderOptions(plain, { download: true });
	const menuHtml = menu.match(/<div id="bt-dl-menu"[\s\S]*?<\/div>/)?.[0] ?? "";
	const items = [...menuHtml.matchAll(/data-format="([^"]+)">([^<]+)</g)].map(
		(m) => [m[1], m[2]],
	);
	assert.deepEqual(items, [
		["plain", "EPUB"],
		["reader-html", "Web page (.html)"],
		["pdf", "PDF"],
		["original", "Original file"],
	]);
	assert.match(menu, /<div id="bt-download" data-chapters>/);
	const { html } = await bovaryReader();
	const bilingual = withReaderOptions(html, {
		download: { formats: ["footnote", "translation", "pdf"], anki: true },
		autoHide: false,
		fullscreen: false,
	});
	assert.deepEqual(
		[
			...(
				bilingual.match(/<div id="bt-dl-menu"[\s\S]*?<\/div>/)?.[0] ?? ""
			).matchAll(/data-format="([^"]+)"/g),
		].map((m) => m[1]),
		["footnote", "translation", "pdf"],
	);
	assert.match(bilingual, /<div id="bt-download" data-anki>/);
	assert.match(bilingual, /<html data-fullscreen="0" data-autohide="0" /);
	// options again replace, never repeat
	const twice = withReaderOptions(bilingual, { autoHide: true });
	assert.doesNotMatch(twice, /<html[^>]*data-autohide/);
	assert.match(twice, /data-fullscreen="0"/);
});
