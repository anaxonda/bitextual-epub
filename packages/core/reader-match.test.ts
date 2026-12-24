import assert from "node:assert/strict";
import { test } from "node:test";
import { SPEECH_SCRIPT } from "./reader-speech.ts";

// the matcher alone, out of the reader's script
const from = SPEECH_SCRIPT.indexOf("function matchStems");
const to = SPEECH_SCRIPT.indexOf("if(window.bitextualReader)", from);
const spkSentences = (text: string) =>
	Array.from(
		new Intl.Segmenter("en", { granularity: "sentence" }).segment(text),
		(s) => [s.index, s.index + s.segment.length],
	);
const matchSpan = new Function(
	"spkSentences",
	`${SPEECH_SCRIPT.slice(from, to)};return matchSpan`,
)(spkSentences) as (
	s: string,
	sl: string,
	t: string,
	tl: string,
	a: number,
	b: number,
	src: boolean,
) => { start: number; end: number } | null;

const fr =
	"Candide arriva à Lisbonne en 1755. Le docteur Pangloss était sur le navire; la tempête fut terrible. Il mourut.";
const en =
	"Candide arrived in Lisbon in 1755. Doctor Pangloss was on the ship. The tempest was terrible. He died.";
const matched = (part: string) => {
	const at = fr.indexOf(part);
	const m = matchSpan(fr, "fr", en, "en", at, at + part.length, true);
	return m && en.slice(m.start, m.end).trim();
};

test("a sentence finds its translation, also where the translator split it", () => {
	assert.equal(matched("Candide arriva"), "Candide arrived in Lisbon in 1755.");
	assert.equal(matched("Le docteur"), "Doctor Pangloss was on the ship.");
	assert.equal(matched("la tempête"), "The tempest was terrible.");
	assert.equal(matched("Il mourut"), "He died.");
	assert.equal(
		matched("Le docteur Pangloss était sur le navire; la tempête fut"),
		"Doctor Pangloss was on the ship. The tempest was terrible.",
	);
});

test("and the other way round", () => {
	const at = en.indexOf("The tempest");
	const m = matchSpan(fr, "fr", en, "en", at, at + 10, false);
	assert.equal(
		m && fr.slice(m.start, m.end).trim(),
		"la tempête fut terrible.",
	);
});

test("nothing to match gives nothing", () => {
	assert.equal(matchSpan("", "fr", "", "en", 0, 1, true), null);
});
