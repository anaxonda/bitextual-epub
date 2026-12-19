import { strict as assert } from "node:assert";
import { test } from "node:test";
import {
	type AlignmentConfig,
	alignTextSectionsWithReport,
	mergeTargetChapterRangesForSource,
	splitSectionsAtChapterHeadings,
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
