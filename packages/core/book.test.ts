import { strict as assert } from "node:assert";
import { test } from "node:test";
import type { TranslationUnit } from "./bilingual-epub.ts";
import { gapIndexes } from "./book.ts";

test("filling passages: prose stretches and their headings, not slips or contents", () => {
	const unit = (
		text: string,
		extra: Partial<TranslationUnit> = {},
	): TranslationUnit => ({
		documentIndex: 1,
		matchText: text,
		text,
		covered: false,
		footnote: false,
		contents: false,
		heading: false,
		skip: false,
		...extra,
	});
	const prose = (n: number) =>
		`This is paragraph number ${n} of a preface that the translation does not have.`;
	const units: TranslationUnit[] = [
		// a contents page: links, all untranslated
		unit("Chapter One: How it began and why it went on so long", {
			documentIndex: 0,
			contents: true,
		}),
		// a preface: heading and three prose paragraphs, nothing translated near
		unit("Editor's Preface", { heading: true }),
		unit(prose(1)),
		unit(prose(2)),
		unit(prose(3)),
		unit("BEUCHOT."),
		// the story: translated, with one lone slip
		unit("Translated paragraph one of the story.", {
			covered: true,
			documentIndex: 2,
		}),
		unit(prose(4), { documentIndex: 2 }),
		unit("Translated paragraph two of the story.", {
			covered: true,
			documentIndex: 2,
		}),
		unit("[1] A note of the editor's, about something.", {
			documentIndex: 2,
			footnote: true,
		}),
	];
	assert.deepEqual(
		[...gapIndexes(units, "passages")].sort((a, b) => a - b),
		[1, 2, 3, 4, 9],
	);
	assert.deepEqual([...gapIndexes(units, "notes")], [9]);
	assert.equal(gapIndexes(units, "all").size, 8);
});
