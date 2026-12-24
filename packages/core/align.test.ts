import { strict as assert } from "node:assert";
import { test } from "node:test";
import {
	type AlignmentConfig,
	alignTextSectionsWithReport,
	mergeTargetChapterRangesForSource,
	splitSectionsAtChapterHeadings,
	withoutGutenbergLicense,
} from "./align.ts";
import type { EpubSectionContent } from "./epub.ts";

const conf: AlignmentConfig = {
	sourceLang: "spa",
	targetLang: "eng",
	hunalignDictData: new Uint8Array(),
};

test("section alignment report uses chapter anchors", async () => {
	const sourceSections: EpubSectionContent[] = [
		section("src-1", "I", "I\nEl primer párrafo."),
		section("src-2", "II", "II\nEl segundo párrafo."),
	];
	const targetSections: EpubSectionContent[] = [
		section("tgt-1", "1", "1\nThe first paragraph."),
		section("tgt-2", "2", "2\nThe second paragraph."),
	];

	const { report } = await alignTextSectionsWithReport(
		sourceSections.map((item) => item.text).join("\n"),
		targetSections.map((item) => item.text).join("\n"),
		sourceSections,
		targetSections,
		conf,
	);

	assert.strictEqual(report.strategy, "section-matched");
	assert.strictEqual(report.matched_sections, 2);
	assert.strictEqual(report.unmatched_source_sections, 0);
	assert.deepEqual(
		report.sections.map((item) => item.method),
		["chapter-key", "chapter-key"],
	);
	assert.deepEqual(
		report.sections.map((item) => item.target_index),
		[0, 1],
	);
});

test("section alignment report surfaces paragraph count drift", async () => {
	const sourceSections: EpubSectionContent[] = [
		section("src-1", "I", "I\nUno.\nDos."),
		section("src-2", "II", "II\nTres."),
	];
	const targetSections: EpubSectionContent[] = [
		section("tgt-1", "1", "1\nOne.\nTwo.\nExtra split paragraph."),
		section("tgt-2", "2", "2\nThree."),
	];

	const { report } = await alignTextSectionsWithReport(
		sourceSections.map((item) => item.text).join("\n"),
		targetSections.map((item) => item.text).join("\n"),
		sourceSections,
		targetSections,
		conf,
	);

	assert.strictEqual(report.strategy, "section-matched");
	assert.ok((report.sections[0]?.target_source_paragraph_ratio ?? 0) > 1);
	assert.ok(report.multi_target_pairs >= 0);
});

test("section alignment consumes repeated chapter anchors in order", async () => {
	const sourceSections: EpubSectionContent[] = [
		section("src-1", "I", "I\nParte primera."),
		section("src-2", "II", "II\nParte primera segundo."),
		section("src-3", "I", "I\nParte segunda."),
	];
	const targetSections: EpubSectionContent[] = [
		section("tgt-1", "1", "1\nPart one."),
		section("tgt-2", "2", "2\nPart one second."),
		section("tgt-3", "1", "1\nPart two."),
	];

	const { report } = await alignTextSectionsWithReport(
		sourceSections.map((item) => item.text).join("\n"),
		targetSections.map((item) => item.text).join("\n"),
		sourceSections,
		targetSections,
		conf,
	);

	assert.strictEqual(report.strategy, "section-matched");
	assert.deepEqual(
		report.sections.map((item) => item.target_index),
		[0, 1, 2],
	);
});

test("section alignment report warns on global fallback", async () => {
	const sourceSections: EpubSectionContent[] = [
		section("src-a", "Opening", "Opening\nSource text."),
	];
	const targetSections: EpubSectionContent[] = [
		section("tgt-a", "Intro", "Intro\nTarget text."),
		section("tgt-b", "Extra", "Extra\nMore target text."),
	];

	const { report } = await alignTextSectionsWithReport(
		sourceSections.map((item) => item.text).join("\n"),
		targetSections.map((item) => item.text).join("\n"),
		sourceSections,
		targetSections,
		conf,
	);

	assert.strictEqual(report.strategy, "global-fallback");
	assert.strictEqual(report.matched_sections, 0);
	assert.match(
		report.warnings.join("\n"),
		/falling back to full-book global alignment/,
	);
});

test("merges target chapters when source chapter headings have gaps", () => {
	const source = splitSectionsAtChapterHeadings([
		section("source", "book", "XIV\nsource fourteen\nXVII\nsource seventeen"),
	]);
	const target = [14, 15, 16, 17].map((chapter) =>
		section(`target-${chapter}`, "book", `${chapter}\ntarget ${chapter}`),
	);

	const merged = mergeTargetChapterRangesForSource(source, target);

	assert.deepEqual(
		merged.map(({ id }) => id),
		["target-14..target-16", "target-17"],
	);
	assert.match(merged[0]?.text ?? "", /target 14[\s\S]*target 16/);
});

function section(id: string, title: string, text: string): EpubSectionContent {
	return { id, title, text };
}

test("chapter headings in other languages, with the title on the same line", async () => {
	const sourceSections: EpubSectionContent[] = [
		section(
			"s1",
			"",
			"CHAPITRE PREMIER. Comment tout commença.\nLe premier paragraphe.",
		),
		section("s2", "", "CHAPITRE II\nCe qui suivit.\nLe deuxième paragraphe."),
		section("s3", "", "Kapitel 3: Die Reise\nDer dritte Absatz."),
	];
	const targetSections: EpubSectionContent[] = [
		section("t1", "", "I\nThe first paragraph."),
		section("t2", "", "II. What followed\nThe second paragraph."),
		section("t3", "", "Chapter 3\nThe third paragraph."),
	];
	const { report } = await alignTextSectionsWithReport(
		"",
		"",
		sourceSections,
		targetSections,
		conf,
	);
	assert.deepEqual(
		report.sections.map((item) => [item.method, item.target_index]),
		[
			["chapter-key", 0],
			["chapter-key", 1],
			["chapter-key", 2],
		],
	);
});

test("a year on a line of its own is not a chapter heading", () => {
	const sections = splitSectionsAtChapterHeadings([
		section("title", "", "OEUVRES\nMDCCCXXIX\nCANDIDE"),
		section("c1", "", "CHAPITRE I.\nTexte."),
		section("c2", "", "CHAPITRE II.\nTexte."),
	]);
	assert.deepEqual(
		sections.map((item) => item.id),
		["title", "c1", "c2"],
	);
});

test("editions that paragraph differently still pair up", async () => {
	// Two long French paragraphs against one English paragraph per sentence:
	// hunalign refuses such pairs ("Sizes differing too much"), and the
	// fallback must still give each paragraph its own sentences.
	const lengths = Array.from({ length: 40 }, (_, i) => 3 + ((i * 7) % 11));
	const sentence = (word: string, n: number) =>
		`${word}${" mot".repeat(n)}.`.replace(/^./, (c) => c.toUpperCase());
	const fr = lengths.map((n, i) => sentence(`phrase${i}`, n));
	const en = lengths.map((n, i) =>
		sentence(`sentence${i}`, n).replaceAll("mot", "word"),
	);
	const french = [
		"CHAPITRE I",
		fr.slice(0, 20).join(" "),
		fr.slice(20).join(" "),
	].join("\n");
	const english = ["I", ...en].join("\n");
	const { alignedParagraphs } = await alignTextSectionsWithReport(
		french,
		english,
		[section("s", "", french)],
		[section("t", "", english)],
		conf,
	);
	const forParagraph = (start: string) =>
		alignedParagraphs.find(([source]) => source[0]?.startsWith(start))?.[1] ??
		[];
	const first = forParagraph("Phrase0 ");
	const second = forParagraph("Phrase20 ");
	assert.ok(
		first.length >= 17 && first.length <= 23,
		`first got ${first.length}`,
	);
	assert.ok(
		second.length >= 17 && second.length <= 23,
		`second got ${second.length}`,
	);
	assert.equal(first.length + second.length, 40);
	assert.ok(first[0]?.startsWith("Sentence0 "));
	assert.ok(second.at(-1)?.startsWith("Sentence39 "));
});

test("the Project Gutenberg licence is dropped before aligning", () => {
	const sections = withoutGutenbergLicense([
		section("a", "", "Chapter text."),
		section(
			"b",
			"",
			"Last chapter.\n*** END OF THE PROJECT GUTENBERG EBOOK X ***\nLicence.",
		),
		section("c", "", "More licence."),
	]);
	assert.deepEqual(
		sections.map((item) => item.text),
		["Chapter text.", "Last chapter."],
	);
});

test("a translation in more paragraphs than the original loses none of them", async () => {
	// one long speech against a line each, between two ordinary paragraphs, in
	// chapters long enough for hunalign to try
	const line = (n: number, word: string) =>
		`Name${n}x ${`${word} `.repeat(6 + (n % 5))}${n}.`;
	const many = Array.from({ length: 14 }, (_, n) => n + 20);
	const plain = (from: number) =>
		Array.from({ length: 12 }, (_, n) => n + from);
	const french = [
		"CHAPITRE I",
		...plain(100).map((n) => line(n, "mot")),
		many.map((n) => line(n, "mot")).join(" "),
		...plain(200).map((n) => line(n, "mot")),
	].join("\n");
	const english = [
		"I",
		...plain(100).map((n) => line(n, "word")),
		...many.map((n) => line(n, "word")),
		...plain(200).map((n) => line(n, "word")),
	];
	const { alignedParagraphs } = await alignTextSectionsWithReport(
		french,
		english.join("\n"),
		[section("s", "", french)],
		[section("t", "", english.join("\n"))],
		conf,
	);
	const kept = alignedParagraphs.filter(([source]) => source.length > 0);
	assert.deepEqual(
		kept.flatMap(([, target]) => target),
		english,
	);
	const long = kept.find(([source]) => source[0]?.startsWith("Name20x"));
	assert.deepEqual(
		long?.[1],
		many.map((n) => line(n, "word")),
	);
});

test("what only the translation has is kept with its place; publisher's pages aren't", async () => {
	const sourceSections: EpubSectionContent[] = [
		section("src-1", "I", "I\nEl primer párrafo."),
		section("src-2", "II", "II\nEl segundo párrafo."),
	];
	const foreword = "A foreword.\nIt says a good deal about the book.";
	const targetSections: EpubSectionContent[] = [
		section("front", "Copyright", "Copyright 1999. All rights reserved."),
		section("fore", "Foreword", foreword),
		section("tgt-1", "1", "1\nThe first paragraph."),
		section("tgt-2", "2", "2\nThe second paragraph."),
		section("praise", "Praise", "Praise for the book\nIt is very good."),
		section("after", "Afterword", "The translator explains it all."),
	];
	const { report, translationOnly } = await alignTextSectionsWithReport(
		sourceSections.map((item) => item.text).join("\n"),
		targetSections.map((item) => item.text).join("\n"),
		sourceSections,
		targetSections,
		conf,
	);
	assert.equal(report.strategy, "section-matched");
	assert.deepEqual(translationOnly, [
		{ at: 0, texts: foreword.split("\n") },
		{ at: 4, texts: ["The translator explains it all."] },
	]);
	assert.deepEqual(
		report.left_out.map((item) => item.worthKeeping),
		[false, true, false, true],
	);
});
