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
