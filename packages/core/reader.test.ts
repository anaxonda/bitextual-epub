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
