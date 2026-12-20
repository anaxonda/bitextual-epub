import { strict as assert } from "node:assert";
import { readdir, readFile } from "node:fs/promises";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { epubToText } from "./epub.ts";

const EPUB2_PATH_REL = "@bitextual/test/bovary.english.epub";
const EPUB2_PATH = fileURLToPath(import.meta.resolve(EPUB2_PATH_REL));
const EPUB_TEXT_REL = "@bitextual/test/bovary.english.epub.txt";
const EPUB_TEXT_PATH = fileURLToPath(import.meta.resolve(EPUB_TEXT_REL));

const EPUB3_PATH_REL = "@bitextual/test/bovary.english.images.epub";
const EPUB3_PATH = fileURLToPath(import.meta.resolve(EPUB3_PATH_REL));

test("epub", async (t) => {
	// t.runOnly(true);
	const expected = await readFile(EPUB_TEXT_PATH, "utf-8");
	await Promise.all([
		t.test("epubToText: epub2", epubToTextEpub2(expected)),
		t.test("epubToText: epub3", epubToTextEpub3(expected)),
	]);
});

const epubToTextEpub2 = (expected: string) => async () => {
	const bytes = await readFile(EPUB2_PATH);
	const arr = new Uint8Array(bytes).buffer;
	const text = await epubToText(arr);
	assert.strictEqual(text.text, expected);
};

const epubToTextEpub3 = (expected: string) => async () => {
	const bytes = await readFile(EPUB3_PATH);
	const arr = new Uint8Array(bytes).buffer;
	const text = await epubToText(arr);
	assert.strictEqual(text.text, expected);
};

test("every bundled dictionary is named <target>-<source> with real language codes", async () => {
	const dir = new URL("./dictionaries/", import.meta.url);
	// ISO 639-3 codes franc reports for the languages we ship dictionaries for
	const known = new Set(["eng", "spa", "fra", "deu", "ita", "tur"]);
	for (const name of await readdir(dir)) {
		const match = /^([a-z]{3})-([a-z]{3})\.dic$/.exec(name);
		assert.ok(match, `${name}: not <target>-<source>.dic`);
		assert.ok(
			known.has(match[1] as string),
			`${name}: unknown code ${match[1]}`,
		);
		assert.ok(
			known.has(match[2] as string),
			`${name}: unknown code ${match[2]}`,
		);
		const first = (await readFile(new URL(name, dir), "utf8"))
			.split("\n")
			.find((line) => /^[a-z]{3,} @ [a-z]{3,}$/.test(line));
		assert.ok(first, `${name}: no "word @ word" lines`);
	}
});

test("an empty <pre/> does not keep later line breaks", async () => {
	const { default: JSZip } = await import("jszip");
	const { epubSections } = await import("./epub.ts");
	const zip = new JSZip();
	zip.file("mimetype", "application/epub+zip");
	zip.file(
		"META-INF/container.xml",
		`<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`,
	);
	zip.file(
		"book.opf",
		`<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>T</dc:title></metadata><manifest><item id="a" href="a.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="a"/></spine></package>`,
	);
	zip.file(
		"a.xhtml",
		`<?xml version="1.0"?><html xmlns="http://www.w3.org/1999/xhtml"><head><title>T</title></head><body><pre/><h2>Chapter Two</h2><hr/><p>Candide walked\na long while<br/>without knowing where.</p></body></html>`,
	);
	const [section] = await epubSections(
		await zip.generateAsync({ type: "arraybuffer" }),
	);
	assert.equal(
		section?.text,
		"Chapter Two\nCandide walked a long while\nwithout knowing where.",
	);
});
