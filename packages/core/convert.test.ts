import { strict as assert } from "node:assert";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { fixturePath } from "@bitextual/test/util.ts";
import JSZip from "jszip";
import { createTranslatedEpub } from "./bilingual-epub.ts";
import { readBookForTranslation } from "./book.ts";
import {
	DRM_MESSAGE,
	describeEpub,
	drmProtection,
	footnotesToInline,
	footnotesToPlain,
	isReaderHtml,
	upgradeReaderHtml,
	withParagraphBreaks,
} from "./convert.ts";
import { READER_SCRIPT } from "./reader-assets.ts";

// A footnote EPUB and an inline EPUB of the same book and translations,
// some of them several paragraphs long, some machine-made.
async function both() {
	const book = await readBookForTranslation(
		await readFile(fixturePath("bovary.french.epub")),
	);
	const translations = book.units.map((_, i) =>
		i % 3 === 0 ? "" : i % 7 === 0 ? `First ${i}.\u2029Second ${i}.` : `T${i}.`,
	);
	const make = (mode: "footnotes" | "inline") =>
		createTranslatedEpub(
			book.bytes.slice(0),
			book.spine,
			book.units,
			translations,
			"en",
			mode,
			{ machineTranslation: true },
		);
	return { footnotes: await make("footnotes"), inline: await make("inline") };
}

async function inlineTexts(bytes: Uint8Array): Promise<string[]> {
	const zip = await JSZip.loadAsync(bytes);
	const out: string[] = [];
	for (const name of Object.keys(zip.files).sort()) {
		if (!/\.x?html?$/u.test(name)) {
			continue;
		}
		const html = (await zip.file(name)?.async("text")) ?? "";
		for (const match of html.matchAll(
			/<span class="bitextual-inline-content">([\s\S]*?)<\/span><\/(?:p|li|dd)>/gu,
		)) {
			out.push(
				(match[1] ?? "")
					.replace(/<br\s*\/>/gu, "|")
					.replace(/<[^>]+>/gu, "")
					.trim(),
			);
		}
	}
	return out;
}

test("a footnote EPUB turned inline matches one written inline", async () => {
	const { footnotes, inline } = await both();
	const converted = await footnotesToInline(footnotes);
	const expected = await inlineTexts(inline);
	assert.ok(expected.length > 100, `${expected.length} translations`);
	assert.deepEqual(await inlineTexts(converted), expected);

	const zip = await JSZip.loadAsync(converted);
	const names = Object.keys(zip.files);
	assert.ok(!names.some((name) => name.includes(".bitextual-notes.")));
	const all = (
		await Promise.all(
			names
				.filter((name) => /\.(x?html?|opf)$/u.test(name))
				.map((name) => zip.file(name)?.async("text")),
		)
	).join("");
	assert.ok(!all.includes("bitextual-note-ref"));
	assert.ok(!all.includes("bitextual-notes"));
	assert.ok(all.includes("bitextual-machine-translation"));
	assert.equal(names[0], "mimetype");
	assert.deepEqual(await describeEpub(converted), {
		...(await describeEpub(inline)),
	});
});

test("paragraph breaks can be changed after the book is made", async () => {
	const { footnotes } = await both();
	const count = (text: string, part: string) => text.split(part).length - 1;
	const notes = async (bytes: Uint8Array) => {
		const zip = await JSZip.loadAsync(bytes);
		return (
			await Promise.all(
				Object.keys(zip.files)
					.filter((name) => name.includes(".bitextual-notes."))
					.map((name) => zip.file(name)?.async("text")),
			)
		).join("");
	};
	const lines = await notes(footnotes);
	const breaks = count(lines, 'class="bitextual-paragraph-break"');
	assert.ok(breaks > 10);
	const slash = await notes(await withParagraphBreaks(footnotes, "slash"));
	assert.equal(
		count(slash, '<span class="bitextual-paragraph-break"> / </span>'),
		breaks,
	);
	const back = await notes(
		await withParagraphBreaks(
			await withParagraphBreaks(footnotes, "none"),
			"lines",
		),
	);
	assert.equal(
		count(back, '<span class="bitextual-paragraph-break"><br/></span>'),
		breaks,
	);
});

test("telling a bilingual EPUB from another", async () => {
	const { footnotes } = await both();
	const description = await describeEpub(footnotes);
	assert.equal(description.layout, "footnotes");
	assert.equal(description.machine, true);
	assert.equal(description.sourceLang, "fr");
	assert.equal(description.targetLang, "en");
	assert.match(description.title, /Bovary/u);
	const plain = await describeEpub(
		new Uint8Array(await readFile(fixturePath("bovary.french.epub"))),
	);
	assert.equal(plain.layout, undefined);
});

test("an older web reader gets the current script", () => {
	const old =
		'<!DOCTYPE html><html><head><meta name="generator" content="bitextual-epub"><style>old{}</style></head><body><div class="pair" id="p1"></div><nav id="toc"></nav><script>old()</script></body></html>';
	assert.ok(isReaderHtml(old));
	assert.ok(!isReaderHtml("<html><body>hello</body></html>"));
	const upgraded = upgradeReaderHtml(old);
	assert.ok(upgraded.includes(READER_SCRIPT));
	assert.ok(!upgraded.includes("old()"));
	assert.ok(!upgraded.includes("old{}"));
});

test("an inline EPUB turned into footnotes and back keeps every translation", async () => {
	const { inline } = await both();
	const { inlineToFootnotes } = await import("./convert.ts");
	const footnotes = await inlineToFootnotes(inline);
	assert.equal((await describeEpub(footnotes)).layout, "footnotes");
	assert.deepEqual(
		await inlineTexts(await footnotesToInline(footnotes)),
		await inlineTexts(inline),
	);
	const { createReaderHtml } = await import("./reader.ts");
	const html = await createReaderHtml(footnotes);
	const pairs = (html.match(/class="tgt[^"]*"[^>]*>[^<]/gu) ?? []).length;
	assert.ok(pairs > 100, `${pairs} translations in the reader`);
});

test("DRM: encrypted content is refused, obfuscated fonts are not", async () => {
	const french = await readFile(fixturePath("bovary.french.epub"));
	const withEncryption = async (algorithms: string[], extra?: string) => {
		const zip = await JSZip.loadAsync(french);
		if (algorithms.length) {
			zip.file(
				"META-INF/encryption.xml",
				`<?xml version="1.0"?><encryption xmlns="urn:oasis:names:tc:opendocument:xmlns:container" xmlns:enc="http://www.w3.org/2001/04/xmlenc#">${algorithms
					.map(
						(algorithm, i) =>
							`<enc:EncryptedData><enc:EncryptionMethod Algorithm="${algorithm}"/><enc:CipherData><enc:CipherReference URI="file${i}"/></enc:CipherData></enc:EncryptedData>`,
					)
					.join("")}</encryption>`,
			);
		}
		if (extra) {
			zip.file(extra, "x");
		}
		return zip;
	};
	assert.equal(await drmProtection(await withEncryption([])), false);
	assert.equal(
		await drmProtection(
			await withEncryption([
				"http://www.idpf.org/2008/embedding",
				"http://ns.adobe.com/pdf/enc#RC",
			]),
		),
		false,
	);
	assert.equal(
		await drmProtection(
			await withEncryption([
				"http://www.idpf.org/2008/embedding",
				"http://www.w3.org/2001/04/xmlenc#aes128-cbc",
			]),
		),
		true,
	);
	assert.equal(
		await drmProtection(await withEncryption([], "META-INF/license.lcpl")),
		true,
	);
	// Kobo: pages that are not HTML
	const kobo = await withEncryption([]);
	for (const name of Object.keys(kobo.files)) {
		if (/\.x?html?$/.test(name)) {
			kobo.file(name, new Uint8Array([0x93, 0x11, 0xfe, 0x02, 0x7a, 0x00]));
		}
	}
	assert.equal(await drmProtection(kobo), true);
	assert.match(DRM_MESSAGE, /DRM-protected and can't be opened/);
});

test("a footnote EPUB without its translations is the plain book", async () => {
	const { footnotes } = await both();
	const plain = await footnotesToPlain(footnotes);
	assert.equal((await describeEpub(plain)).layout, undefined);
	const zip = await JSZip.loadAsync(plain);
	const names = Object.keys(zip.files);
	assert.ok(!names.some((name) => name.includes(".bitextual-notes.")));
	for (const name of names) {
		const text = (await zip.file(name)?.async("text")) ?? "";
		assert.ok(!/bitextual-(note-ref|translation-note)/u.test(text), name);
	}
	const original = await readBookForTranslation(
		await readFile(fixturePath("bovary.french.epub")),
	);
	const again = await readBookForTranslation(plain);
	assert.deepEqual(
		again.units.map((unit) => unit.text),
		original.units.map((unit) => unit.text),
	);
});
