import type { EpubSectionContent } from "./epub.ts";
import { Hunalign } from "./hunalign.ts";
import { render } from "./render.ts";

export type {
	AlignmentConfig,
	AlignedParagraphPair,
	AlignmentReport,
	AlignmentSectionReport,
	AlignmentStrategy,
	SectionMatchMethod,
	TranslationOnly,
};
export {
	alignParas,
	alignTexts,
	alignTextParagraphs,
	alignTextSections,
	alignTextSectionsWithReport,
	mergeTargetChapterRangesForSource,
	paragraphs,
	splitSectionsAtChapterHeadings,
	withoutGutenbergLicense,
};

type AlignedParagraphPair = [string[], string[]];

type AlignmentConfig = {
	sourceLang: string;
	targetLang: string;
	hunalignDictData: Uint8Array;
	meta?: Map<string, string>;
};

type AlignmentStrategy = "section-matched" | "spine-order" | "global-fallback";
type SectionMatchMethod = "chapter-key" | "title" | "spine-order" | "unmatched";

type AlignmentSectionReport = {
	source_index: number;
	source_id: string;
	source_title: string;
	source_paragraphs: number;
	target_index?: number;
	target_id?: string;
	target_title?: string;
	target_paragraphs?: number;
	method: SectionMatchMethod;
	confidence: number;
	aligned_pairs: number;
	empty_source_pairs: number;
	empty_target_pairs: number;
	multi_source_pairs: number;
	multi_target_pairs: number;
	target_source_paragraph_ratio?: number;
	warnings: string[];
};

type AlignmentReport = {
	strategy: AlignmentStrategy;
	source_sections: number;
	target_sections: number;
	matched_sections: number;
	unmatched_source_sections: number;
	unmatched_target_sections: number;
	aligned_pairs: number;
	empty_target_pairs: number;
	multi_source_pairs: number;
	multi_target_pairs: number;
	/** Paragraphs of the translation that match nothing in the original, such
	 * as its own introduction, and so aren't in the book. */
	left_out: LeftOut[];
	sections: AlignmentSectionReport[];
	warnings: string[];
};

/** Neighbouring paragraphs left out, by the start of the first. */
type LeftOut = {
	paragraphs: number;
	characters: number;
	starts: string;
	/** Text of the book, not a copyright page, a contents list or an advert. */
	worthKeeping: boolean;
};

/** Text only the translation has, and where it stands in the original. */
type TranslationOnly = {
	/** How many of the original's paragraphs come before it. */
	at: number;
	texts: string[];
};

type SectionMatch = {
	sourceIndex: number;
	targetIndex?: number;
	method: SectionMatchMethod;
	confidence: number;
	warnings: string[];
};

async function alignTexts(
	title: string,
	sourceText: string,
	targetText: string,
	conf: AlignmentConfig,
): Promise<string> {
	const paras = await alignTextParagraphs(sourceText, targetText, conf);
	return render(title, conf.sourceLang, conf.targetLang, paras, conf.meta);
}

async function alignTextParagraphs(
	sourceText: string,
	targetText: string,
	conf: AlignmentConfig,
): Promise<AlignedParagraphPair[]> {
	// consider each line of text a paragraph
	const sourceParagraphs: string[] = paragraphs(sourceText);
	const targetParagraphs: string[] = paragraphs(targetText);

	return alignParas(sourceParagraphs, targetParagraphs, conf);
}

async function alignTextSections(
	sourceText: string,
	targetText: string,
	sourceSections: EpubSectionContent[],
	targetSections: EpubSectionContent[],
	conf: AlignmentConfig,
): Promise<AlignedParagraphPair[]> {
	const result = await alignTextSectionsWithReport(
		sourceText,
		targetText,
		sourceSections,
		targetSections,
		conf,
	);
	return result.alignedParagraphs;
}

async function alignTextSectionsWithReport(
	sourceText: string,
	targetText: string,
	sourceSections: EpubSectionContent[],
	targetSections: EpubSectionContent[],
	conf: AlignmentConfig,
): Promise<{
	alignedParagraphs: AlignedParagraphPair[];
	report: AlignmentReport;
	translationOnly: TranslationOnly[];
}> {
	const plan = planSectionAlignment(sourceSections, targetSections);
	if (plan.strategy === "global-fallback") {
		const alignedParagraphs = await alignTextParagraphs(
			sourceText,
			targetText,
			conf,
		);
		return {
			alignedParagraphs,
			report: globalFallbackReport(
				sourceSections,
				targetSections,
				alignedParagraphs,
				plan.warnings,
			),
			translationOnly: translationOnlyOf(alignedParagraphs),
		};
	}

	const aligned: AlignedParagraphPair[] = [];
	const sectionReports: AlignmentSectionReport[] = [];
	const usedTargetIndexes = new Set<number>();
	// where each of the translation's sections ends in the original
	const endsAt = new Map<number, number>();
	let sourceCount = 0;
	for (const match of plan.matches) {
		const sourceSection = sourceSections[match.sourceIndex];
		if (sourceSection == null) {
			continue;
		}
		const sourceParagraphs = paragraphs(sourceSection.text);
		const targetSection =
			match.targetIndex == null ? undefined : targetSections[match.targetIndex];
		const targetParagraphs =
			targetSection == null ? [] : paragraphs(targetSection.text);
		const sectionPairs =
			targetSection == null
				? sourceParagraphs.map(
						(sourceParagraph): AlignedParagraphPair => [[sourceParagraph], []],
					)
				: await alignParas(sourceParagraphs, targetParagraphs, conf);
		aligned.push(...sectionPairs);
		sourceCount += sourceParagraphs.length;
		if (match.targetIndex != null) {
			usedTargetIndexes.add(match.targetIndex);
			endsAt.set(match.targetIndex, sourceCount);
		}
		sectionReports.push(
			sectionReport(
				match,
				sourceSection,
				sourceParagraphs.length,
				targetSection,
				targetParagraphs.length,
				sectionPairs,
			),
		);
	}

	const report = buildReport(
		plan.strategy,
		sourceSections,
		targetSections,
		sectionReports,
		usedTargetIndexes,
		aligned,
		plan.warnings,
	);
	// a section with no counterpart stands after the one before it
	const whole: TranslationOnly[] = [];
	let at = 0;
	for (const [index, section] of targetSections.entries()) {
		at = endsAt.get(index) ?? at;
		const texts = paragraphs(section.text);
		if (!usedTargetIndexes.has(index) && worthKeeping(texts)) {
			whole.push({ at, texts });
		}
	}
	return {
		alignedParagraphs: aligned,
		report,
		translationOnly: [...translationOnlyOf(aligned), ...whole].sort(
			(a, b) => a.at - b.at,
		),
	};
}

async function alignParas(
	sourceParas: string[],
	targetParas: string[],
	conf: AlignmentConfig,
): Promise<AlignedParagraphPair[]> {
	const hunalign = await Hunalign.create();
	const pairs = hunalign.align(conf.hunalignDictData, sourceParas, targetParas);
	// hunalign refuses pairs whose paragraph counts differ a lot ("Sizes
	// differing too much"), e.g. an edition that runs a dialogue together in
	// one paragraph against one that gives each speech its own.
	const refused =
		sourceParas.length > 0 &&
		targetParas.length > 0 &&
		pairs.every(([, target]) => target.length === 0);
	if (!refused) {
		return pairs.some(lopsided) ? realign(pairs) : pairs;
	}
	return (
		alignBySentences(hunalign, conf, sourceParas, targetParas) ??
		alignByLength(sourceParas, targetParas)
	);
}

/** A translation of nothing, or one far too long for its paragraph. */
function lopsided([source, target]: AlignedParagraphPair): boolean {
	const size = (texts: string[]) =>
		texts.reduce((sum, text) => sum + text.length, 0);
	return (
		target.length > 0 &&
		(source.length === 0 || size(target) > size(source) * 3 + 400)
	);
}

/** Beginnings of a paragraph's longer words, and its numbers: names, dates
 * and look-alike words (cultiver, cultivate) are the same in both languages. */
function stemsOf(text: string): Set<string> {
	const words =
		text
			.toLowerCase()
			.normalize("NFD")
			.replace(/\p{M}/gu, "")
			.match(/\p{L}{4,}|\d+/gu) ?? [];
	return new Set(words.map((word) => word.slice(0, 5)));
}

/** At most this many paragraphs of one edition for a paragraph of the other. */
const MOST_TARGETS = 150;
const MOST_SOURCES = 4;

/**
 * Pairs a section again when hunalign matched some of the translation's
 * paragraphs with nothing: they would be missing from the book. All of the
 * section is weighed at once, by length, by the words both sides share, and
 * by what hunalign did match. A paragraph is left out only where it fits
 * nowhere (a publisher's list, a translator's foreword).
 */
function realign(found: AlignedParagraphPair[]): AlignedParagraphPair[] {
	const source: string[] = [];
	const target: string[] = [];
	const said: [number, number, number, number][] = [];
	for (const [from, to] of found) {
		if (from.length > 0 && to.length > 0) {
			said.push([
				source.length,
				source.length + from.length,
				target.length,
				target.length + to.length,
			]);
		}
		source.push(...from);
		target.push(...to);
	}
	const agreed = target.map(() => [-1, -1]);
	for (const [a, b, c, d] of said) {
		for (let t = c; t < d; t++) {
			agreed[t] = [a, b];
		}
	}
	const n = source.length;
	const m = target.length;
	const sums = (texts: string[]) => {
		const out = [0];
		for (const text of texts) {
			out.push((out.at(-1) as number) + text.length);
		}
		return out;
	};
	const sourceTo = sums(source);
	const targetTo = sums(target);
	// the usual length of the translation, from the pairs that were found
	const usual = said
		.map(
			([a, b, c, d]) =>
				((targetTo[d] as number) - (targetTo[c] as number)) /
				Math.max(1, (sourceTo[b] as number) - (sourceTo[a] as number)),
		)
		.sort((x, y) => x - y);
	const ratio = Math.max(
		0.5,
		Math.min(2, usual[Math.floor(usual.length / 2)] ?? 1),
	);
	const sourceStems = source.map(stemsOf);
	const targetStems = target.map(stemsOf);
	const count = new Map<string, number>();
	for (const stems of [...sourceStems, ...targetStems]) {
		for (const stem of stems) {
			count.set(stem, (count.get(stem) ?? 0) + 1);
		}
	}
	const worth = (stem: string) =>
		2 * Math.log((n + m) / (count.get(stem) as number));
	const shared = (i: number, j: number) => {
		let sum = 0;
		const [small, large] = [
			sourceStems[i] as Set<string>,
			targetStems[j] as Set<string>,
		];
		for (const stem of small) {
			if (large.has(stem)) {
				sum += worth(stem);
			}
		}
		const [a, b] = agreed[j] as [number, number];
		return sum + (i >= a && i < b ? 4 : 0);
	};
	const same = source.map((_text, i) =>
		target.map((_other, j) => shared(i, j)),
	);
	const lengths = (a: number, b: number, c: number, d: number) => {
		const expected =
			((sourceTo[b] as number) - (sourceTo[a] as number)) * ratio;
		const actual = (targetTo[d] as number) - (targetTo[c] as number);
		return Math.min(
			400,
			(actual - expected) ** 2 / (6.8 * Math.max(20, actual + expected)),
		);
	};
	const width = m + 1;
	const best = new Float64Array((n + 1) * width).fill(Number.POSITIVE_INFINITY);
	const from = new Int32Array((n + 1) * width);
	best[0] = 0;
	const reach = (to: number, cost: number, at: number) => {
		if (cost < (best[to] as number)) {
			best[to] = cost;
			from[to] = at;
		}
	};
	for (let i = 0; i <= n; i++) {
		for (let j = 0; j <= m; j++) {
			const at = i * width + j;
			const cost = best[at] as number;
			if (cost === Number.POSITIVE_INFINITY) {
				continue;
			}
			// leaving out is dear to begin and cheap to go on with: for a list or a
			// foreword, not for a line in the middle
			let left = 30;
			for (let y = 1; y <= m - j; y++) {
				left += 1 + 0.002 * (target[j + y - 1] as string).length;
				reach(at + y, cost + left, at);
			}
			if (i < n) {
				reach(
					at + width,
					cost + 5 + 0.02 * ratio * (source[i] as string).length,
					at,
				);
				let gain = 0;
				for (let y = 1; y <= MOST_TARGETS && j + y <= m; y++) {
					gain += same[i]?.[j + y - 1] as number;
					reach(
						at + width + y,
						cost + lengths(i, i + 1, j, j + y) - gain + (y - 1) * 0.2,
						at,
					);
				}
			}
			if (j < m) {
				let gain = i < n ? (same[i]?.[j] as number) : 0;
				for (let x = 2; x <= MOST_SOURCES && i + x <= n; x++) {
					gain += same[i + x - 1]?.[j] as number;
					reach(
						at + x * width + 1,
						cost + lengths(i, i + x, j, j + 1) - gain + (x - 1) * 1.6,
						at,
					);
				}
			}
		}
	}
	const out: AlignedParagraphPair[] = [];
	for (let at = n * width + m; at > 0; at = from[at] as number) {
		const before = from[at] as number;
		out.unshift([
			source.slice(Math.floor(before / width), Math.floor(at / width)),
			target.slice(before % width, at % width),
		]);
	}
	return out;
}

const SENTENCE_END = /(?<=[.!?…])["»”’)\]]*\s+(?=[«"“¿¡—–\-\p{Lu}\p{N}])/u;

function sentencesOf(paragraph: string): string[] {
	return paragraph
		.split(SENTENCE_END)
		.map((sentence) => sentence.trim())
		.filter((sentence) => sentence.length > 0);
}

/**
 * Aligns sentences with hunalign, then gives each target paragraph to the
 * source paragraph its sentences were matched with (keeping the order).
 * Undefined when hunalign refuses the sentences too.
 */
function alignBySentences(
	hunalign: Hunalign,
	conf: AlignmentConfig,
	sourceParas: string[],
	targetParas: string[],
): AlignedParagraphPair[] | undefined {
	const source = sourceParas.flatMap((paragraph, index) =>
		sentencesOf(paragraph).map((text) => ({ text, paragraph: index })),
	);
	const target = targetParas.flatMap((paragraph, index) =>
		sentencesOf(paragraph).map((text) => ({ text, paragraph: index })),
	);
	const pairs = hunalign.align(
		conf.hunalignDictData,
		source.map((sentence) => sentence.text),
		target.map((sentence) => sentence.text),
	);
	if (pairs.every(([, t]) => t.length === 0)) {
		return undefined;
	}
	// The pairs cover the sentences in order: walk them to recover indexes.
	const votes = targetParas.map(() => new Map<number, number>());
	let sourceAt = 0;
	let targetAt = 0;
	for (const [sourceGroup, targetGroup] of pairs) {
		const sourceParagraphs = source
			.slice(sourceAt, sourceAt + sourceGroup.length)
			.map((sentence) => sentence.paragraph);
		for (const sentence of target.slice(
			targetAt,
			targetAt + targetGroup.length,
		)) {
			for (const paragraph of sourceParagraphs) {
				const tally = votes[sentence.paragraph] as Map<number, number>;
				tally.set(
					paragraph,
					(tally.get(paragraph) ?? 0) + sentence.text.length,
				);
			}
		}
		sourceAt += sourceGroup.length;
		targetAt += targetGroup.length;
	}
	const owner: number[] = [];
	let last = 0;
	for (const tally of votes) {
		let best: number | undefined;
		for (const [paragraph, weight] of tally) {
			if (
				paragraph >= last &&
				(best == null || weight > (tally.get(best) ?? 0))
			) {
				best = paragraph;
			}
		}
		last = best ?? last;
		owner.push(last);
	}
	return sourceParas.map((paragraph, index) => [
		[paragraph],
		targetParas.filter((_target, targetIndex) => owner[targetIndex] === index),
	]);
}

/**
 * Gale–Church-style alignment by length: each source paragraph gets a
 * consecutive run of target paragraphs (or, when the target has fewer, a
 * run of source paragraphs shares one), choosing the split where lengths
 * best match the section's overall ratio.
 */
function alignByLength(
	source: string[],
	target: string[],
): AlignedParagraphPair[] {
	if (target.length < source.length) {
		return alignByLength(target, source).map(([t, s]) => [s, t]);
	}
	const ratio =
		target.reduce((sum, p) => sum + p.length, 0) /
		Math.max(
			1,
			source.reduce((sum, p) => sum + p.length, 0),
		);
	const prefix = [0];
	for (const paragraph of target) {
		prefix.push((prefix.at(-1) ?? 0) + paragraph.length);
	}
	const S = source.length;
	const T = target.length;
	// cost[i][j]: best cost of giving source[0..i) the targets [0..j)
	const cost: number[][] = Array.from({ length: S + 1 }, () =>
		new Array<number>(T + 1).fill(Number.POSITIVE_INFINITY),
	);
	const back: number[][] = Array.from({ length: S + 1 }, () =>
		new Array<number>(T + 1).fill(0),
	);
	(cost[0] as number[])[0] = 0;
	for (let i = 1; i <= S; i++) {
		const expected = Math.max(1, (source[i - 1]?.length ?? 0) * ratio);
		// every later source paragraph needs at least one target
		for (let j = i; j <= T - (S - i); j++) {
			for (let k = i - 1; k < j; k++) {
				const before = cost[i - 1]?.[k] ?? Number.POSITIVE_INFINITY;
				if (before === Number.POSITIVE_INFINITY) {
					continue;
				}
				const actual = Math.max(1, (prefix[j] ?? 0) - (prefix[k] ?? 0));
				const deviation = Math.log(actual / expected);
				const total = before + expected * deviation * deviation;
				if (total < (cost[i]?.[j] ?? Number.POSITIVE_INFINITY)) {
					(cost[i] as number[])[j] = total;
					(back[i] as number[])[j] = k;
				}
			}
		}
	}
	const pairs: AlignedParagraphPair[] = [];
	let j = T;
	for (let i = S; i > 0; i--) {
		const k = back[i]?.[j] ?? 0;
		pairs.unshift([[source[i - 1] as string], target.slice(k, j)]);
		j = k;
	}
	return pairs;
}

/** Drops a Project Gutenberg licence: text from its END marker onwards. */
function withoutGutenbergLicense(
	sections: EpubSectionContent[],
): EpubSectionContent[] {
	const marker = /\*\*\*\s*END OF (?:THE|THIS) PROJECT GUTENBERG/iu;
	const out: EpubSectionContent[] = [];
	for (const section of sections) {
		const lines = section.text.split("\n");
		const end = lines.findIndex((line) => marker.test(line));
		if (end < 0) {
			out.push(section);
			continue;
		}
		if (end > 0) {
			out.push({ ...section, text: lines.slice(0, end).join("\n") });
		}
		break;
	}
	return out;
}

function paragraphs(plaintext: string): string[] {
	return plaintext
		.trim()
		.split("\n")
		.filter((p) => p.trim().length > 0);
}

function splitSectionsAtChapterHeadings(
	sections: EpubSectionContent[],
): EpubSectionContent[] {
	const entries = sections.flatMap((section) =>
		paragraphs(section.text).map((paragraph) => ({ section, paragraph })),
	);
	const boundaries = entries
		.map((entry, index) => ({
			...entry,
			index,
			key: chapterHeadingKey(entry.paragraph),
		}))
		.filter((boundary) => boundary.key != null);
	if (boundaries.length === 0) {
		return sections;
	}

	const split: EpubSectionContent[] = [];
	const firstBoundary = boundaries[0];
	const firstEntry = entries[0];
	if (firstBoundary != null && firstBoundary.index > 0 && firstEntry != null) {
		split.push({
			...firstEntry.section,
			id: `${firstEntry.section.id}#frontmatter`,
			text: entries
				.slice(0, firstBoundary.index)
				.map(({ paragraph }) => paragraph)
				.join("\n"),
		});
	}
	for (const [boundaryIndex, boundary] of boundaries.entries()) {
		const next = boundaries[boundaryIndex + 1];
		const end = next?.index ?? entries.length;
		const key = boundary.key;
		if (key == null || end <= boundary.index) {
			continue;
		}
		split.push({
			...boundary.section,
			id: `${boundary.section.id}#${key}`,
			title: key,
			text: entries
				.slice(boundary.index, end)
				.map(({ paragraph }) => paragraph)
				.join("\n"),
		});
	}
	return split;
}

function chapterHeadingKey(line: string): string | undefined {
	const normalized = line
		.normalize("NFKC")
		.replace(/[.\u003a\-–—]+$/u, "")
		.trim();
	if (
		!/^(?:chapter|chap\.?|cap[ií]tulo)?\s*[ivxlcdm]{1,12}$/iu.test(normalized)
	) {
		return undefined;
	}
	const key = chapterKeyFromLine(normalized);
	// A large numeral on a line of its own is a year ("MDCCCXXIX"), not a
	// chapter; taking it for one would merge everything after it.
	return key != null && Number(key.split(":")[1]) <= MAX_CHAPTER
		? key
		: undefined;
}

const MAX_CHAPTER = 200;

function mergeTargetChapterRangesForSource(
	sourceSections: EpubSectionContent[],
	targetSections: EpubSectionContent[],
): EpubSectionContent[] {
	const sourceChapters = sourceSections
		.map(chapterNumber)
		.filter((chapter): chapter is number => chapter != null);
	const rangeEnds = new Map<number, number>();
	for (const [index, chapter] of sourceChapters.entries()) {
		const nextChapter = sourceChapters[index + 1];
		if (nextChapter != null && nextChapter > chapter + 1) {
			rangeEnds.set(chapter, nextChapter - 1);
		}
	}

	const merged: EpubSectionContent[] = [];
	for (let index = 0; index < targetSections.length; index += 1) {
		const section = targetSections[index];
		if (section == null) {
			continue;
		}
		const chapter = chapterNumber(section);
		const rangeEnd = chapter == null ? undefined : rangeEnds.get(chapter);
		if (chapter == null || rangeEnd == null) {
			merged.push(section);
			continue;
		}

		const range = [section];
		while (
			chapterNumber(targetSections[index + 1]) ===
			chapter + range.length
		) {
			const next = targetSections[index + 1];
			if (next == null || chapter + range.length > rangeEnd) {
				break;
			}
			range.push(next);
			index += 1;
		}
		const last = range.at(-1);
		if (last == null || chapterNumber(last) !== rangeEnd) {
			merged.push(...range);
			continue;
		}
		merged.push({
			...section,
			id: `${section.id}..${last.id}`,
			title: `chapter:${chapter}-${rangeEnd}`,
			text: range.map(({ text }) => text).join("\n"),
		});
	}
	return merged;
}

function chapterNumber(
	section: EpubSectionContent | undefined,
): number | undefined {
	if (section == null) {
		return undefined;
	}
	const key = chapterKey(section);
	if (key == null) {
		return undefined;
	}
	const number = Number(key.slice("chapter:".length));
	return Number.isInteger(number) && number > 0 ? number : undefined;
}

function planSectionAlignment(
	sourceSections: EpubSectionContent[],
	targetSections: EpubSectionContent[],
): {
	strategy: AlignmentStrategy;
	matches: SectionMatch[];
	warnings: string[];
} {
	const warnings: string[] = [];
	const anchoredMatches = anchoredSectionMatches(
		sourceSections,
		targetSections,
	);
	const strongMatchMinimum = Math.max(
		2,
		Math.ceil(Math.min(sourceSections.length, targetSections.length) * 0.25),
	);
	if (anchoredMatches.length >= strongMatchMinimum) {
		const matches = sourceSections.map((_, sourceIndex) => {
			const anchored = anchoredMatches.find(
				(match) => match.sourceIndex === sourceIndex,
			);
			if (anchored != null) {
				return anchored;
			}
			return {
				sourceIndex,
				method: "unmatched" as const,
				confidence: 0,
				warnings: ["No confident target section match; translations skipped."],
			};
		});
		return {
			strategy: "section-matched",
			matches,
			warnings,
		};
	}

	const spineOrderMatches = spineOrderSectionMatches(
		sourceSections,
		targetSections,
	);
	if (spineOrderMatches != null) {
		warnings.push(
			"No durable chapter/title anchors found; using cautious spine-order section matching.",
		);
		return {
			strategy: "spine-order",
			matches: spineOrderMatches,
			warnings,
		};
	}

	warnings.push(
		"No reliable section plan found; falling back to full-book global alignment.",
	);
	warnings.push(
		"Global fallback can drift on books with missing, extra, or reordered chapters.",
	);
	return {
		strategy: "global-fallback",
		matches: [],
		warnings,
	};
}

function anchoredSectionMatches(
	sourceSections: EpubSectionContent[],
	targetSections: EpubSectionContent[],
): SectionMatch[] {
	const targetByChapterKey = new Map<string, number[]>();
	const targetByTitle = new Map<string, number[]>();
	for (const [targetIndex, targetSection] of targetSections.entries()) {
		const key = chapterKey(targetSection);
		if (key != null) {
			targetByChapterKey.set(key, [
				...(targetByChapterKey.get(key) ?? []),
				targetIndex,
			]);
		}
		const title = normalizedTitleKey(targetSection.title);
		if (title != null) {
			targetByTitle.set(title, [
				...(targetByTitle.get(title) ?? []),
				targetIndex,
			]);
		}
	}

	const usedTargetIndexes = new Set<number>();
	const matches: SectionMatch[] = [];
	for (const [sourceIndex, sourceSection] of sourceSections.entries()) {
		const chapter = chapterKey(sourceSection);
		if (chapter != null) {
			const targetIndex = nextPlausibleTargetIndex(
				sourceSection,
				targetSections,
				targetByChapterKey.get(chapter) ?? [],
				usedTargetIndexes,
			);
			const targetSection =
				targetIndex == null ? undefined : targetSections[targetIndex];
			if (
				targetIndex != null &&
				targetSection != null &&
				!usedTargetIndexes.has(targetIndex)
			) {
				usedTargetIndexes.add(targetIndex);
				matches.push({
					sourceIndex,
					targetIndex,
					method: "chapter-key",
					confidence: 0.95,
					warnings: sectionMatchWarnings(sourceSection, targetSection),
				});
				continue;
			}
		}
		const title = normalizedTitleKey(sourceSection.title);
		if (title != null) {
			const targetIndex = nextPlausibleTargetIndex(
				sourceSection,
				targetSections,
				targetByTitle.get(title) ?? [],
				usedTargetIndexes,
			);
			const targetSection =
				targetIndex == null ? undefined : targetSections[targetIndex];
			if (
				targetIndex != null &&
				targetSection != null &&
				!usedTargetIndexes.has(targetIndex)
			) {
				usedTargetIndexes.add(targetIndex);
				matches.push({
					sourceIndex,
					targetIndex,
					method: "title",
					confidence: 0.75,
					warnings: sectionMatchWarnings(sourceSection, targetSection),
				});
			}
		}
	}
	return matches;
}

function nextPlausibleTargetIndex(
	sourceSection: EpubSectionContent,
	targetSections: EpubSectionContent[],
	candidateIndexes: number[],
	usedTargetIndexes: Set<number>,
): number | undefined {
	return candidateIndexes.find((targetIndex) => {
		if (usedTargetIndexes.has(targetIndex)) {
			return false;
		}
		const targetSection = targetSections[targetIndex];
		return (
			targetSection != null &&
			isPlausibleSectionPair(sourceSection, targetSection)
		);
	});
}

function isPlausibleSectionPair(
	sourceSection: EpubSectionContent,
	targetSection: EpubSectionContent,
): boolean {
	// Editions split dialogue very differently (one paragraph per speech, or
	// a whole exchange in one), so the amount of text is the better guard;
	// a translation stays within a small factor of the original's length.
	return (
		paragraphRatio(
			paragraphs(sourceSection.text).length,
			paragraphs(targetSection.text).length,
		) <= 8 ||
		paragraphRatio(sourceSection.text.length, targetSection.text.length) <= 3
	);
}

function spineOrderSectionMatches(
	sourceSections: EpubSectionContent[],
	targetSections: EpubSectionContent[],
): SectionMatch[] | undefined {
	if (
		sourceSections.length === 0 ||
		sourceSections.length !== targetSections.length
	) {
		return undefined;
	}
	const matches: SectionMatch[] = [];
	for (const [sourceIndex, sourceSection] of sourceSections.entries()) {
		const targetSection = targetSections[sourceIndex];
		if (targetSection == null) {
			return undefined;
		}
		const sourceCount = paragraphs(sourceSection.text).length;
		const targetCount = paragraphs(targetSection.text).length;
		const ratio = paragraphRatio(sourceCount, targetCount);
		const warnings = sectionMatchWarnings(sourceSection, targetSection);
		if (ratio > 4) {
			warnings.push(
				`Paragraph count ratio is ${ratio.toFixed(2)}; spine-order match is weak.`,
			);
		}
		matches.push({
			sourceIndex,
			targetIndex: sourceIndex,
			method: "spine-order",
			confidence: ratio > 4 ? 0.35 : 0.55,
			warnings,
		});
	}
	return matches;
}

function sectionReport(
	match: SectionMatch,
	sourceSection: EpubSectionContent,
	sourceParagraphCount: number,
	targetSection: EpubSectionContent | undefined,
	targetParagraphCount: number,
	pairs: AlignedParagraphPair[],
): AlignmentSectionReport {
	const stats = alignmentStats(pairs);
	const warnings = [...match.warnings];
	const ratio =
		targetSection == null
			? undefined
			: paragraphRatio(sourceParagraphCount, targetParagraphCount);
	if (stats.emptyTargetPairs > Math.max(3, pairs.length * 0.2)) {
		warnings.push(
			`High empty-target alignment count: ${stats.emptyTargetPairs}/${pairs.length}.`,
		);
	}
	if (ratio != null && ratio > 3) {
		warnings.push(
			`Large source/target paragraph count ratio: ${ratio.toFixed(2)}.`,
		);
	}
	const report: AlignmentSectionReport = {
		source_index: match.sourceIndex,
		source_id: sourceSection.id,
		source_title: sourceSection.title,
		source_paragraphs: sourceParagraphCount,
		method: match.method,
		confidence: match.confidence,
		aligned_pairs: pairs.length,
		empty_source_pairs: stats.emptySourcePairs,
		empty_target_pairs: stats.emptyTargetPairs,
		multi_source_pairs: stats.multiSourcePairs,
		multi_target_pairs: stats.multiTargetPairs,
		warnings,
	};
	if (targetSection != null && match.targetIndex != null) {
		report.target_index = match.targetIndex;
		report.target_id = targetSection.id;
		report.target_title = targetSection.title;
		report.target_paragraphs = targetParagraphCount;
	}
	if (ratio != null) {
		report.target_source_paragraph_ratio = ratio;
	}
	return report;
}

function buildReport(
	strategy: AlignmentStrategy,
	sourceSections: EpubSectionContent[],
	targetSections: EpubSectionContent[],
	sections: AlignmentSectionReport[],
	usedTargetIndexes: Set<number>,
	alignedPairs: AlignedParagraphPair[],
	warnings: string[],
): AlignmentReport {
	const totals = sections.reduce(
		(acc, section) => ({
			alignedPairs: acc.alignedPairs + section.aligned_pairs,
			emptyTargetPairs: acc.emptyTargetPairs + section.empty_target_pairs,
			multiSourcePairs: acc.multiSourcePairs + section.multi_source_pairs,
			multiTargetPairs: acc.multiTargetPairs + section.multi_target_pairs,
		}),
		{
			alignedPairs: 0,
			emptyTargetPairs: 0,
			multiSourcePairs: 0,
			multiTargetPairs: 0,
		},
	);
	const matchedSections = sections.filter(
		(section) => section.target_index != null,
	).length;
	return {
		strategy,
		source_sections: sourceSections.length,
		target_sections: targetSections.length,
		matched_sections: matchedSections,
		unmatched_source_sections: sourceSections.length - matchedSections,
		unmatched_target_sections: targetSections.length - usedTargetIndexes.size,
		aligned_pairs: totals.alignedPairs,
		empty_target_pairs: totals.emptyTargetPairs,
		multi_source_pairs: totals.multiSourcePairs,
		multi_target_pairs: totals.multiTargetPairs,
		sections,
		left_out: [
			...leftOutOf(alignedPairs),
			...targetSections.flatMap((section, index) =>
				usedTargetIndexes.has(index)
					? []
					: leftOutOf([[[], paragraphs(section.text)]]),
			),
		],
		warnings,
	};
}

/** The parts of the translation matched with nothing, with their places. */
function translationOnlyOf(pairs: AlignedParagraphPair[]): TranslationOnly[] {
	const found: TranslationOnly[] = [];
	let at = 0;
	for (const [source, target] of pairs) {
		if (source.length > 0) {
			at += source.filter((text) => text.trim() !== "").length;
			continue;
		}
		const texts = target.filter((text) => text.trim() !== "");
		if (worthKeeping(texts)) {
			const last = found.at(-1);
			if (last?.at === at) {
				last.texts.push(...texts);
			} else {
				found.push({ at, texts });
			}
		}
	}
	return found;
}

const PUBLISHER =
	/\bISBN\b|all rights reserved|first published|library of congress|project gutenberg|tous droits réservés|todos los derechos|alle rechte vorbehalten|^\s*(copyright|©)|\bebook was (made|produced)|\bBISAC\b|\bindependent (book )?publisher\b|^\s*(advance )?praise for\b|\bcomplete list of (titles|books)|^\s*(also by|other (books|titles|works) by|typographical errors corrected|transcriber[’']s notes?)/imu;
const NUMBER_ONLY =
	/^\s*(chapter|chapitre|cap[ií]tulo|kapitel|part|partie|parte|teil)?\s*[\divxlcdm.]{1,12}\s*$/iu;

/**
 * A foreword, a translator's note, a passage: something with sentences in
 * it. Not a publisher's page, a list of titles or a page or chapter number.
 */
function worthKeeping(texts: string[]): boolean {
	const said = texts.filter((text) => !NUMBER_ONLY.test(text));
	const characters = said.reduce((sum, text) => sum + text.length, 0);
	if (characters === 0) {
		return false;
	}
	// a publisher's page is short; a foreword may name its first edition
	if (
		(characters < 4000 && said.some((text) => PUBLISHER.test(text))) ||
		/^\s*(advance )?praise for\b/iu.test(said[0] ?? "")
	) {
		return false;
	}
	const sentences = said.filter((text) => /[.!?…»”"’]\s*$/u.test(text.trim()));
	return (
		sentences.reduce((sum, text) => sum + text.length, 0) * 2 >= characters
	);
}

function leftOutOf(pairs: AlignedParagraphPair[]): LeftOut[] {
	return pairs.flatMap(([source, target]) => {
		const texts = target.filter((text) => text.trim() !== "");
		return source.length > 0 || texts.length === 0
			? []
			: [
					{
						paragraphs: texts.length,
						characters: texts.reduce((sum, text) => sum + text.length, 0),
						starts: (texts[0] ?? "").trim().slice(0, 80),
						worthKeeping: worthKeeping(texts),
					},
				];
	});
}

function globalFallbackReport(
	sourceSections: EpubSectionContent[],
	targetSections: EpubSectionContent[],
	pairs: AlignedParagraphPair[],
	warnings: string[],
): AlignmentReport {
	const stats = alignmentStats(pairs);
	return {
		strategy: "global-fallback",
		source_sections: sourceSections.length,
		target_sections: targetSections.length,
		matched_sections: 0,
		unmatched_source_sections: sourceSections.length,
		unmatched_target_sections: targetSections.length,
		aligned_pairs: pairs.length,
		empty_target_pairs: stats.emptyTargetPairs,
		multi_source_pairs: stats.multiSourcePairs,
		multi_target_pairs: stats.multiTargetPairs,
		sections: sourceSections.map((section, index) => ({
			source_index: index,
			source_id: section.id,
			source_title: section.title,
			source_paragraphs: paragraphs(section.text).length,
			method: "unmatched",
			confidence: 0,
			aligned_pairs: 0,
			empty_source_pairs: 0,
			empty_target_pairs: 0,
			multi_source_pairs: 0,
			multi_target_pairs: 0,
			warnings: [
				"Global fallback was used; section-local diagnostics unavailable.",
			],
		})),
		left_out: leftOutOf(pairs),
		warnings,
	};
}

function alignmentStats(pairs: AlignedParagraphPair[]): {
	emptySourcePairs: number;
	emptyTargetPairs: number;
	multiSourcePairs: number;
	multiTargetPairs: number;
} {
	return pairs.reduce(
		(acc, [sourceParas, targetParas]) => ({
			emptySourcePairs:
				acc.emptySourcePairs + (sourceParas.length === 0 ? 1 : 0),
			emptyTargetPairs:
				acc.emptyTargetPairs + (targetParas.length === 0 ? 1 : 0),
			multiSourcePairs: acc.multiSourcePairs + (sourceParas.length > 1 ? 1 : 0),
			multiTargetPairs: acc.multiTargetPairs + (targetParas.length > 1 ? 1 : 0),
		}),
		{
			emptySourcePairs: 0,
			emptyTargetPairs: 0,
			multiSourcePairs: 0,
			multiTargetPairs: 0,
		},
	);
}

function sectionMatchWarnings(
	sourceSection: EpubSectionContent,
	targetSection: EpubSectionContent | undefined,
): string[] {
	if (targetSection == null) {
		return ["No target section available."];
	}
	const sourceCount = paragraphs(sourceSection.text).length;
	const targetCount = paragraphs(targetSection.text).length;
	const ratio = paragraphRatio(sourceCount, targetCount);
	if (ratio > 3) {
		return [
			`Source/target paragraph count ratio is high: ${ratio.toFixed(2)}.`,
		];
	}
	return [];
}

function paragraphRatio(sourceCount: number, targetCount: number): number {
	if (sourceCount === 0 || targetCount === 0) {
		return Number.POSITIVE_INFINITY;
	}
	return (
		Math.max(sourceCount, targetCount) / Math.min(sourceCount, targetCount)
	);
}

function chapterKey(section: EpubSectionContent): string | undefined {
	for (const line of leadingLines(section)) {
		const key = chapterKeyFromLine(line);
		if (key != null) {
			return key;
		}
	}
	return undefined;
}

function leadingLines(section: EpubSectionContent): string[] {
	const lines = paragraphs(section.text)
		.slice(0, 3)
		.map((paragraph) => paragraph.trim())
		.filter((paragraph) => paragraph.length > 0);
	const firstLine = lines[0];
	const secondLine = lines[1];
	const title = section.title.trim();
	const candidates: string[] = [];
	if (firstLine != null) {
		candidates.push(firstLine);
	}
	if (firstLine != null && secondLine != null && isPartHeading(firstLine)) {
		candidates.push(secondLine);
	}
	if (title.length > 0) {
		candidates.push(title);
	}
	return candidates;
}

function isPartHeading(line: string): boolean {
	const normalized = line
		.normalize("NFKC")
		.replace(/[.:\-–—]+$/u, "")
		.trim();
	return /^(?:part|parte)\s+(?:\d{1,3}|[ivxlcdm]{1,12}|[a-z-]{3,20})$/iu.test(
		normalized,
	);
}

// "Chapter", in the languages books are most often aligned between.
const CHAPTER_WORD =
	"(?:chapter|chap\\.?|cap[ií]tulo|chapitre|kapitel|capitolo|hoofdstuk|kapitola|rozdzia[łl]|глава|luku)";
const CHAPTER_WITH_NUMBER = new RegExp(
	`^${CHAPTER_WORD}\\s+(\\d{1,3}|[ivxlcdm]{1,12}|premier|première|primero|primo|erstes|one)\\b`,
	"iu",
);
// A bare numeral followed by punctuation and a title: "XXIII. The visit…".
const NUMERAL_THEN_TITLE = /^(\d{1,3}|[ivxlcdm]{1,12})[.:\-–—]\s+\S/iu;

function chapterKeyFromLine(line: string): string | undefined {
	const normalized = line
		.normalize("NFKC")
		.replace(/[.:\-–—]+$/u, "")
		.trim();
	// "CHAPITRE VII. Comment une vieille…", "Kapitel 3: Die Reise"
	const titled =
		CHAPTER_WITH_NUMBER.exec(normalized)?.[1] ??
		NUMERAL_THEN_TITLE.exec(normalized)?.[1];
	if (titled != null) {
		const value = /^\d+$/u.test(titled)
			? Number(titled)
			: /^(premier|première|primero|primo|erstes|one)$/iu.test(titled)
				? 1
				: romanToInt(titled);
		if (value > 0) {
			return `chapter:${value}`;
		}
	}
	const arabic = normalized.match(
		/^(?:chapter|chap\.?|cap[ií]tulo)?\s*(\d{1,3})$/iu,
	);
	if (arabic?.[1] != null) {
		return `chapter:${Number(arabic[1])}`;
	}
	const roman = normalized.match(
		/^(?:chapter|chap\.?|cap[ií]tulo)?\s*([ivxlcdm]{1,12})$/iu,
	);
	if (roman?.[1] != null) {
		const value = romanToInt(roman[1]);
		if (value > 0) {
			return `chapter:${value}`;
		}
	}
	const word = normalized.match(/^chapter\s+([a-z-]{3,20})$/iu);
	if (word?.[1] != null) {
		const value = englishNumberToInt(word[1]);
		if (value > 0) {
			return `chapter:${value}`;
		}
	}
	return undefined;
}

function normalizedTitleKey(title: string): string | undefined {
	const normalized = title
		.normalize("NFKC")
		.toLowerCase()
		.replace(/[\s\p{P}]+/gu, " ")
		.trim();
	if (
		normalized.length < 4 ||
		/^section \d+$/u.test(normalized) ||
		/^chapter \d+$/u.test(normalized) ||
		/^chapter [a-z-]+$/u.test(normalized)
	) {
		return undefined;
	}
	return normalized;
}

function englishNumberToInt(input: string): number {
	const normalized = input.toLowerCase();
	const values = new Map([
		["one", 1],
		["two", 2],
		["three", 3],
		["four", 4],
		["five", 5],
		["six", 6],
		["seven", 7],
		["eight", 8],
		["nine", 9],
		["ten", 10],
		["eleven", 11],
		["twelve", 12],
		["thirteen", 13],
		["fourteen", 14],
		["fifteen", 15],
		["sixteen", 16],
		["seventeen", 17],
		["eighteen", 18],
		["nineteen", 19],
		["twenty", 20],
	]);
	if (values.has(normalized)) {
		return values.get(normalized) ?? 0;
	}
	if (normalized.startsWith("twenty-")) {
		const ones = values.get(normalized.slice("twenty-".length));
		if (ones != null && ones < 10) {
			return 20 + ones;
		}
	}
	return 0;
}

function romanToInt(roman: string): number {
	const values = new Map([
		["I", 1],
		["V", 5],
		["X", 10],
		["L", 50],
		["C", 100],
		["D", 500],
		["M", 1000],
	]);
	let total = 0;
	let previous = 0;
	for (const char of roman.toUpperCase().split("").reverse()) {
		const value = values.get(char);
		if (value == null) {
			return 0;
		}
		if (value < previous) {
			total -= value;
		} else {
			total += value;
			previous = value;
		}
	}
	return total;
}
