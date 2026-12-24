import { strict as assert } from "node:assert";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { fixturePath } from "@bitextual/test/util.ts";
import JSZip from "jszip";
import { createBilingualEpub, createTranslatedEpub } from "./bilingual-epub.ts";
import { readBookForTranslation } from "./book.ts";
import {
	describeEpub,
	footnotesToInline,
	footnotesToPlain,
	inlineToFootnotes,
} from "./convert.ts";
import { createReaderHtml } from "./reader.ts";
import {
	footnotesToTranslation,
	readTranslationTitle,
	selectChapters,
	withTranslationTitle,
} from "./take-apart.ts";

// Bovary with a stand-in translation: every third paragraph left without
// one, every seventh two paragraphs long.
async function made(mode: "footnotes" | "inline" = "footnotes") {
	const book = await readBookForTranslation(
		await readFile(fixturePath("bovary.french.epub")),
	);
	const translations = book.units.map((_, i) =>
		i % 3 === 0 ? "" : i % 7 === 0 ? `First ${i}.\u2029Second ${i}.` : `T${i}.`,
	);
	const epub = await createTranslatedEpub(
		book.bytes.slice(0),
		book.spine,
		book.units,
		translations,
		"en",
		mode,
	);
	return { book, translations, epub };
}

async function opf(bytes: Uint8Array): Promise<string> {
	const zip = await JSZip.loadAsync(bytes);
	const name = Object.keys(zip.files).find((n) => n.endsWith(".opf")) ?? "";
	return (await zip.file(name)?.async("text")) ?? "";
}

async function allText(bytes: Uint8Array): Promise<string> {
	const zip = await JSZip.loadAsync(bytes);
	let out = "";
	for (const name of Object.keys(zip.files).sort()) {
		if (/\.x?html?$/u.test(name)) {
			out += (await zip.file(name)?.async("text")) ?? "";
		}
	}
	return out;
}

test("the translation alone: its paragraphs in place of the original's, in its language", async () => {
	const { translations, epub } = await made();
	const out = await footnotesToTranslation(epub);
	const book = await readBookForTranslation(out);
	const expected = translations
		.filter(Boolean)
		.flatMap((t) => t.split("\u2029"));
	// (split where the element is a paragraph; a list item keeps its line break)
	assert.deepEqual(
		book.units.flatMap((u) => u.text.split("\n")),
		expected,
	);
	assert.ok(book.units.length > translations.filter(Boolean).length);
	const pkg = await opf(out);
	assert.match(pkg, /<dc:language[^>]*>en<\/dc:language>/);
	assert.match(pkg, /<dc:title[^>]*>[^<]+\(English\)<\/dc:title>/);
	assert.doesNotMatch(pkg, /bitextual-notes/);
	const text = await allText(out);
	assert.doesNotMatch(text, /bitextual-note-ref|bitextual-translation-note/);
	assert.equal((await describeEpub(out)).layout, undefined);
	// the original's identifier is not the translation's
	const id = (s: string) => s.match(/<dc:identifier[^>]*>([^<]*)</)?.[1];
	assert.notEqual(id(pkg), id(await opf(epub)));
});

test("the translation alone, keeping untranslated paragraphs in the original language", async () => {
	const { book, translations, epub } = await made();
	const out = await footnotesToTranslation(epub, {
		keepUntranslated: true,
		splitParagraphs: false,
	});
	const units = (await readBookForTranslation(out)).units.map((u) => u.text);
	assert.equal(units.length, book.units.length);
	assert.equal(units[0], book.units[0]?.text);
	assert.equal(units[1], translations[1]);
	assert.match(await allText(out), /lang="fr"/);
});

test("an inline book taken apart, and the translation's own title kept", async () => {
	const { translations, epub } = await made("inline");
	const titled = await withTranslationTitle(
		await inlineToFootnotes(epub),
		"Madame Bovary (Marx Aveling)",
	);
	assert.equal(
		await readTranslationTitle(titled),
		"Madame Bovary (Marx Aveling)",
	);
	const out = await footnotesToTranslation(titled);
	assert.match(
		await opf(out),
		/<dc:title[^>]*>Madame Bovary \(Marx Aveling\)<\/dc:title>/,
	);
	assert.equal(
		(await readBookForTranslation(out)).units.flatMap((u) => u.text.split("\n"))
			.length,
		translations.filter(Boolean).flatMap((t) => t.split("\u2029")).length,
	);
});

test("only some chapters: their paragraphs, files and notes", async () => {
	const { book, epub } = await made();
	const chapters = await readBookForTranslation(epub);
	assert.ok(chapters.chapters.length >= 3);
	const [, second, third] = chapters.chapters;
	assert.ok(second && third);
	const out = await selectChapters(epub, [second.number, third.number]);
	const kept = await readBookForTranslation(out);
	assert.deepEqual(
		kept.units.map((u) => u.text),
		chapters.units.slice(second.start, third.end).map((u) => u.text),
	);
	// every note left is referred to, and every reference has its note
	const zip = await JSZip.loadAsync(out);
	let notes = 0;
	let refs = 0;
	for (const name of Object.keys(zip.files)) {
		const text = (await zip.file(name)?.async("text")) ?? "";
		notes += (text.match(/class="bitextual-translation-note/g) ?? []).length;
		refs += (text.match(/class="bitextual-note-ref"/g) ?? []).length;
	}
	assert.ok(refs > 0);
	assert.equal(notes, refs);
	// a plain book too
	const plain = await selectChapters(new Uint8Array(book.bytes.slice(0)), [
		second.number,
	]);
	assert.equal(
		(await readBookForTranslation(plain)).units.length,
		second.end - second.start,
	);
	await assert.rejects(selectChapters(epub, [999]), /None of the chosen/);
});

test("a saved article's source, author and date stay in the translation alone", async () => {
	const zip = await JSZip.loadAsync((await made()).book.bytes.slice(0));
	const name = Object.keys(zip.files).find((n) => /\.x?html?$/u.test(n)) ?? "";
	const page = (await zip.file(name)?.async("text")) ?? "";
	zip.file(
		name,
		page.replace(
			/<body[^>]*>/u,
			(body) =>
				`${body}<div class="post-meta"><p><strong>Author:</strong> A. Writer</p></div>`,
		),
	);
	const book = await readBookForTranslation(
		await zip.generateAsync({ type: "uint8array" }),
	);
	const epub = await createTranslatedEpub(
		book.bytes.slice(0),
		book.spine,
		book.units,
		book.units.map((u, i) => (/A\. Writer/.test(u.text) ? "" : `T${i}.`)),
		"en",
		"footnotes",
	);
	assert.match(await allText(await footnotesToTranslation(epub)), /A\. Writer/);
});

test("what only the translation has: ✻ footnotes in every bilingual format, text in the translation alone", async () => {
	const book = await readBookForTranslation(
		await readFile(fixturePath("bovary.french.epub")),
	);
	const foreword = Array.from({ length: 40 }, (_, i) => `Foreword line ${i}.`);
	const epub = await createBilingualEpub(
		book.bytes.slice(0),
		"Bovary",
		"eng",
		book.units.map((unit, i) => [[unit.matchText], [`T${i}.`]]),
		book.spine,
		"footnotes",
		{
			translationOnly: [
				{ at: 0, texts: foreword },
				{ at: 30, texts: ["A note by the translator."] },
			],
		},
	);
	const marks = (text: string) =>
		(text.match(/class="only-in-translation-ref"/gu) ?? []).length;
	const inline = await footnotesToInline(epub);
	for (const bytes of [epub, inline, await inlineToFootnotes(inline)]) {
		const text = await allText(bytes);
		assert.equal(marks(text), 2);
		assert.match(text, /Foreword line 39\./);
		assert.match(await opf(bytes), /only-in-translation\.xhtml/);
	}
	// they are neither chapters nor passages to translate
	const again = await readBookForTranslation(epub);
	assert.equal(again.units.length, book.units.length);
	assert.equal(again.chapters.length, book.chapters.length);

	const html = await createReaderHtml(epub);
	assert.equal((html.match(/<a class="fnref"[^>]*>✻<\/a>/gu) ?? []).length, 2);
	assert.match(html, /<aside class="fn[^>]*lang="en"[^>]*><b/);

	const plain = await footnotesToPlain(epub);
	assert.doesNotMatch(await allText(plain), /Foreword line|only-in-tr/);
	assert.doesNotMatch(await opf(plain), /only-in-translation/);

	const alone = await readBookForTranslation(
		await footnotesToTranslation(epub),
	);
	const texts = alone.units.map((unit) => unit.text);
	assert.equal(texts.length, book.units.length + 41);
	assert.deepEqual(texts.slice(1, 41), foreword);
	assert.equal(texts[texts.indexOf("T29.") + 1], "A note by the translator.");

	// with other chapters chosen, their notes go too
	const last = book.chapters.at(-1)?.number ?? 0;
	const some = await allText(await selectChapters(epub, [last]));
	assert.doesNotMatch(some, /Foreword line/);
});
